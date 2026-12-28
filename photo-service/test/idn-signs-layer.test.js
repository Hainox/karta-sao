import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import ExcelJS from 'exceljs';
import { createCanvas } from '@napi-rs/canvas';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIdnSignsLayerRouter, indexIdnSignsCatalog } from '../src/tpu-points/idn-signs-layer.js';
import { loadScopedReviewReasons, rankScopedReviewReasons, validReviewScope } from '../src/review-reasons.js';

function makePng() {
  const canvas = createCanvas(4, 4);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0c7a5a';
  ctx.fillRect(0, 0, 4, 4);
  return canvas.toBuffer('image/png');
}

const sampleCatalog = {
  version: 1,
  sourceDate: '2026-12-23',
  points: [
    {
      id: 'idn_982648551',
      kind: 'idn',
      asuId: '982648551',
      district: 'Войковский',
      sourceDistrict: 'Вне границ САО',
      nearestDistrict: 'Войковский',
      outsideBoundary: true,
      balanceHolder: 'Жилищник Войковский',
      holderGroup: 'ГБУ Жилищник',
      balanceMismatch: false,
      label: 'ИДН · Проезд от Ленинградского ш. до д. 23Б',
      subtype: 'ИДН (Резина)',
      material: 'Резина',
      color: '#EA580C',
      stroke: '#7F1D1D',
      coordinates: [37.4924853, 55.8246163],
      geometry: {
        type: 'Polygon',
        coordinates: [[[37.4924, 55.8246], [37.4925, 55.8246], [37.4925, 55.8247], [37.4924, 55.8246]]],
      },
      hasPair100m: false,
      pairStatus: 'ИДН без знака 1.17 (> 100 м)',
      geomCheck: 'Вне полигона САО (ближайший: Войковский)',
      asuUrl: 'https://reestr-ogh.mos.ru/ogh/98264855100009',
      slots: [{ id: 'idn-sign:idn_982648551' }],
    },
    {
      id: 'sign_1318901392',
      kind: 'sign_1_17',
      asuId: '1318901392',
      district: 'Хорошевский',
      sourceDistrict: 'Хорошевский',
      nearestDistrict: 'Хорошевский',
      outsideBoundary: false,
      balanceHolder: 'Жилищник Сокол',
      holderGroup: 'ГБУ Жилищник',
      balanceMismatch: true,
      label: 'Знак 1.17 · Чапаевский переулок',
      subtype: 'Знак 1.17 (обычный)',
      color: '#1D4ED8',
      stroke: '#1E3A8A',
      coordinates: [37.515, 55.799],
      geometry: null,
      hasPair100m: true,
      nearestPairId: '999',
      nearestPairM: 12.5,
      pairStatus: 'Знак 1.17 с ИДН (≤ 100 м)',
      geomCheck: 'ОК',
      asuUrl: 'https://reestr-ogh.mos.ru/ogh/131890139200010',
      slots: [{ id: 'idn-sign:sign_1318901392' }],
    },
  ],
};

function createFakePool() {
  const photos = [];
  const previews = new Map();
  const audits = [];

  async function query(sql, params = []) {
    const text = sql.replace(/\s+/g, ' ').trim();
    if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [], rowCount: 0 };
    if (text.startsWith('SELECT pg_advisory_xact_lock')) return { rows: [], rowCount: 0 };
    if (text.includes('INSERT INTO audit_log')) {
      audits.push({ action: params[1], key: params[2], metadata: JSON.parse(params[3]) });
      return { rows: [], rowCount: 1 };
    }
    if (text.includes('SELECT DISTINCT ON (frame_id)') && text.includes('FROM idn_sign_slot_photos')) {
      const grouped = new Map();
      const beats = (a, b) => {
        const aActive = a.status !== 'rejected' ? 1 : 0;
        const bActive = b.status !== 'rejected' ? 1 : 0;
        if (aActive !== bActive) return aActive > bActive;
        const aTime = a.uploaded_at.getTime();
        const bTime = b.uploaded_at.getTime();
        if (aTime !== bTime) return aTime > bTime;
        return String(a.id) > String(b.id);
      };
      for (const row of photos) {
        if (row.archived_at) continue;
        const prev = grouped.get(row.frame_id);
        if (!prev || beats(row, prev)) grouped.set(row.frame_id, row);
      }
      return { rows: [...grouped.values()], rowCount: grouped.size };
    }
    if (text.startsWith('INSERT INTO idn_sign_slot_photos')) {
      const [id, frame_id, photo_bytes, photo_mime_type, photo_filename, photo_size, uploaded_by] = params;
      if (photos.some((p) => p.frame_id === frame_id && !p.archived_at && ['pending', 'accepted'].includes(p.status))) {
        throw Object.assign(new Error('duplicate active photo'), { code: '23505' });
      }
      const row = {
        id,
        frame_id,
        status: 'pending',
        photo_bytes,
        photo_mime_type,
        photo_filename,
        photo_size,
        uploaded_by,
        uploaded_at: new Date(),
        review_comment: '',
        reviewed_by: null,
        reviewed_at: null,
        archived_at: null,
        archived_by: null,
        archive_reason: null,
      };
      photos.push(row);
      return { rows: [{ id: row.id, status: row.status, uploaded_at: row.uploaded_at }], rowCount: 1 };
    }
    if (text.startsWith('SELECT photo_bytes, photo_mime_type FROM idn_sign_slot_photos')) {
      const [frame_id, id] = params;
      const found = photos.find((p) => p.frame_id === frame_id && p.id === id && !p.archived_at);
      return { rows: found ? [{ photo_bytes: found.photo_bytes, photo_mime_type: found.photo_mime_type }] : [], rowCount: found ? 1 : 0 };
    }
    if (text.startsWith('SELECT photo_bytes FROM idn_sign_slot_photos') && text.includes("status = 'accepted'")) {
      const [id, frame_id] = params;
      const found = photos.find((p) => p.id === id && p.frame_id === frame_id && p.status === 'accepted' && !p.archived_at);
      return { rows: found ? [{ photo_bytes: found.photo_bytes }] : [], rowCount: found ? 1 : 0 };
    }
    if (text.startsWith('SELECT photo_bytes FROM idn_sign_slot_photos')) {
      const [frame_id, id] = params;
      const found = photos.find((p) => p.frame_id === frame_id && p.id === id && !p.archived_at);
      return { rows: found ? [{ photo_bytes: found.photo_bytes }] : [], rowCount: found ? 1 : 0 };
    }
    if (text.startsWith('SELECT p.photo_bytes, p.photo_mime_type FROM idn_sign_photo_previews')) {
      const [photo_id, frame_id] = params;
      const photo = photos.find((p) => p.id === photo_id && p.frame_id === frame_id && !p.archived_at);
      const prev = photo ? previews.get(photo_id) : null;
      return { rows: prev ? [prev] : [], rowCount: prev ? 1 : 0 };
    }
    if (text.startsWith('INSERT INTO idn_sign_photo_previews')) {
      const [photo_id, photo_bytes, photo_size, width, height] = params;
      if (!previews.has(photo_id)) {
        previews.set(photo_id, { photo_bytes, photo_mime_type: 'image/jpeg', photo_size, width, height });
      }
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('UPDATE idn_sign_slot_photos SET status = $3')) {
      const [frame_id, id, status, review_comment, reviewed_by] = params;
      const found = photos.find((p) => p.frame_id === frame_id && p.id === id && p.status === 'pending' && !p.archived_at);
      if (!found) return { rows: [], rowCount: 0 };
      Object.assign(found, { status, review_comment, reviewed_by, reviewed_at: new Date() });
      return { rows: [{ id: found.id, status: found.status, reviewed_at: found.reviewed_at }], rowCount: 1 };
    }
    if (text.startsWith('SELECT id, status FROM idn_sign_slot_photos')) {
      const [frame_id] = params;
      const active = photos.filter((p) => p.frame_id === frame_id && !p.archived_at)
        .sort((a, b) => (b.status !== 'rejected') - (a.status !== 'rejected') || b.uploaded_at - a.uploaded_at);
      return { rows: active[0] ? [{ id: active[0].id, status: active[0].status }] : [], rowCount: active[0] ? 1 : 0 };
    }
    if (text.startsWith('UPDATE idn_sign_slot_photos SET archived_at = now()')) {
      const [frame_id, archived_by, archive_reason] = params;
      const updated = [];
      for (const row of photos) {
        if (row.frame_id === frame_id && !row.archived_at) {
          Object.assign(row, { archived_at: new Date(), archived_by, archive_reason });
          updated.push({ id: row.id, status: row.status });
        }
      }
      return { rows: updated, rowCount: updated.length };
    }
    throw new Error('Unexpected SQL in test: ' + text);
  }

  return {
    photos,
    audits,
    query,
    async connect() {
      return { query, release() {} };
    },
  };
}

test('indexIdnSignsCatalog rejects malformed entries and azimuth slots', () => {
  assert.throws(() => indexIdnSignsCatalog({ version: 2, points: sampleCatalog.points }));
  assert.throws(() => indexIdnSignsCatalog({
    version: 1,
    points: [{ ...sampleCatalog.points[0], slots: [{ id: 'f1', azimuth: 90 }] }],
  }));
  assert.throws(() => indexIdnSignsCatalog({
    version: 1,
    points: [{ ...sampleCatalog.points[0], district: 'Несуществующий' }],
  }));
  assert.throws(() => indexIdnSignsCatalog({
    version: 1,
    points: [sampleCatalog.points[0], sampleCatalog.points[0]],
  }));
});

test('idn-signs router scopes field access by holder and supports full photo workflow', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'idn-signs-'));
  const catalogPath = join(dir, 'idn-signs-points.json');
  await writeFile(catalogPath, JSON.stringify(sampleCatalog), 'utf8');

  const pool = createFakePool();
  const app = express();
  app.use(express.json());
  app.use('/object-photo-points/idn-signs', createIdnSignsLayerRouter({
    catalogPath,
    pool,
    authenticate: (req, res, next) => {
      const role = req.get('x-role');
      if (!role) return res.status(401).json({ error: 'auth required' });
      req.user = { id: `user-${role}`, role, district: req.get('x-district') ? decodeURIComponent(req.get('x-district')) : 'Войковский' };
      next();
    },
    renderPreview: async (bytes) => ({ bytes, width: 4, height: 4 }),
  }));

  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const root = `http://127.0.0.1:${server.address().port}/object-photo-points/idn-signs`;
  const req = (path, { role, district, method = 'GET', body, headers = {} } = {}) => fetch(root + path, {
    method,
    headers: {
      ...(role ? { 'x-role': role } : {}),
      ...(district ? { 'x-district': encodeURIComponent(district) } : {}),
      ...headers,
    },
    body,
  });

  try {
    // 401 unauthenticated & 403 for non-field roles on every endpoint.
    const protectedEndpoints = [
      ['/?district=' + encodeURIComponent('Войковский'), 'GET'],
      ['/district/queue', 'GET'],
      ['/district/report.xlsx', 'GET'],
      ['/district/accepted.xlsx', 'GET'],
      ['/district/photos.zip/prepare', 'POST'],
      ['/district/frames/' + encodeURIComponent('idn-sign:idn_982648551') + '/photo', 'PUT'],
    ];
    for (const [path, method] of protectedEndpoints) {
      assert.equal((await req(path, { method })).status, 401, `${method} ${path} must reject unauth`);
      for (const [role, district] of [
        ['district_editor', 'Неизвестный'],
        ['dpsp_district_editor', 'Войковский'],
        ['district_editor', 'АвД САО'],
        ['reviewer', 'Войковский'],
      ]) {
        assert.equal((await req(path, { method, role, district })).status, 403, `${method} ${path} must reject ${role}/${district}`);
      }
    }

    assert.equal((await req('/?district=' + encodeURIComponent('Неизвестный'), { role: 'prefecture_admin' })).status, 400);

    const own = { role: 'district_editor', district: 'Войковский' };
    const other = { ...own, district: 'Сокол' };
    const list = (name, user) => req('/?district=' + encodeURIComponent(name), user);
    assert.equal((await list(own.district, other)).status, 403);
    assert.equal((await (await list(own.district, own)).json()).points.length, 1);
    const assigned = (await (await list(other.district, other)).json()).points;
    assert.equal(assigned.length, 1);
    assert.equal(assigned[0].sourceDistrict, 'Хорошевский');
    assert.equal(assigned[0].nearestPairId, null);
    assert.equal(assigned[0].nearestPairM, null);
    for (const [path, method] of protectedEndpoints.slice(1, -1)) {
      assert.equal((await req(path, { ...own, method })).status, 403);
    }

    // Prefecture reads Войковский including outsideBoundary IDN 982648551.
    const listRes = await req('/?district=' + encodeURIComponent('Войковский'), { role: 'prefecture_admin' });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get('cache-control'), 'private, no-store');
    assert.equal(listRes.headers.get('x-content-type-options'), 'nosniff');
    const listData = await listRes.json();
    assert.equal(listData.points.length, 1);
    assert.equal(listData.points[0].asuId, '982648551');
    assert.equal(listData.points[0].outsideBoundary, true);
    assert.equal(listData.points[0].slots[0].status, 'empty');

    const horRes = await req('/?district=' + encodeURIComponent('Сокол'), { role: 'prefecture_admin' });
    assert.equal((await horRes.json()).points[0].balanceMismatch, true);

    // Upload validation & lifecycle.
    const frameEnc = encodeURIComponent('idn-sign:idn_982648551');
    assert.equal((await req(`/district/frames/${encodeURIComponent('idn-sign:missing')}/photo`, {
      method: 'PUT', role: 'prefecture_admin', headers: { 'Content-Type': 'image/png' }, body: makePng(),
    })).status, 404);
    assert.equal((await req(`/district/frames/${frameEnc}/photo`, {
      method: 'PUT', role: 'prefecture_admin', headers: { 'Content-Type': 'image/png' }, body: Buffer.from('not-an-image'),
    })).status, 422);

    const png = makePng();
    const uploadRes = await req(`/district/frames/${frameEnc}/photo`, {
      method: 'PUT',
      ...own,
      headers: { 'Content-Type': 'image/png', 'X-Photo-Filename': encodeURIComponent('test.png') },
      body: png,
    });
    assert.equal(uploadRes.status, 201);
    const { photo: uploaded } = await uploadRes.json();
    assert.equal(uploaded.status, 'pending');

    const path = '/district/frames/' + frameEnc;
    const photoPath = path + '/photos/' + uploaded.id;
    for (const suffix of ['', '/preview']) {
      assert.equal((await req(photoPath + suffix, other)).status, 404);
      assert.equal((await req(photoPath + suffix, own)).status, 200);
    }
    assert.equal((await req(path + '/photo', { ...other, method: 'PUT' })).status, 404);
    for (const suffix of ['/archive', '/review']) {
      assert.equal((await req(photoPath + suffix, { ...own, method: 'POST' })).status, 403);
    }

    // Duplicate active upload is rejected with 409.
    assert.equal((await req(`/district/frames/${frameEnc}/photo`, {
      method: 'PUT', role: 'prefecture_admin', headers: { 'Content-Type': 'image/png' }, body: png,
    })).status, 409);

    // Fetch original and preview with no-store headers.
    const origRes = await req(`/district/frames/${frameEnc}/photos/${uploaded.id}`, { role: 'prefecture_admin' });
    assert.equal(origRes.status, 200);
    assert.equal(origRes.headers.get('cache-control'), 'private, no-store');
    const prevRes = await req(`/district/frames/${frameEnc}/photos/${uploaded.id}/preview`, { role: 'prefecture_admin' });
    assert.equal(prevRes.status, 200);
    assert.equal(prevRes.headers.get('cache-control'), 'private, no-store');

    // Empty archive check with no accepted photos yet.
    assert.equal((await req('/district/accepted.xlsx', { role: 'prefecture_admin' })).status, 204);

    // Review validation: reject without comment -> 422; reject with comment -> rework.
    assert.equal((await req(`/district/frames/${frameEnc}/photos/${uploaded.id}/review`, {
      method: 'POST', role: 'prefecture_admin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'rejected', comment: '' }),
    })).status, 422);

    const rejectRes = await req(`/district/frames/${frameEnc}/photos/${uploaded.id}/review`, {
      method: 'POST', role: 'prefecture_admin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'rejected', comment: 'Размыто' }),
    });
    assert.equal(rejectRes.status, 200);
    const queueAfterReject = await (await req('/district/queue', { role: 'prefecture_admin' })).json();
    assert.equal(queueAfterReject.counts.rework, 1);
    assert.equal(queueAfterReject.counts.empty, 1);
    assert.equal(queueAfterReject.rework[0].outside_boundary, true);
    assert.equal(queueAfterReject.rework[0].rejected_comment, 'Размыто');

    // Re-upload and accept -> accepted.xlsx & report.xlsx succeed.
    const upload2 = await (await req(`/district/frames/${frameEnc}/photo`, {
      method: 'PUT', role: 'prefecture_admin', headers: { 'Content-Type': 'image/png', 'X-Photo-Filename': 'fixed.png' }, body: png,
    })).json();
    const acceptRes = await req(`/district/frames/${frameEnc}/photos/${upload2.photo.id}/review`, {
      method: 'POST', role: 'prefecture_admin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'accepted', comment: '' }),
    });
    assert.equal(acceptRes.status, 200);
    const acceptedBody = await acceptRes.json();
    assert.equal(acceptedBody.photo.status, 'accepted');
    assert.ok(acceptedBody.photo.reviewed_at);

    const reportRes = await req('/district/report.xlsx', { role: 'prefecture_admin' });
    assert.equal(reportRes.status, 200);
    const reportBook = new ExcelJS.Workbook();
    await reportBook.xlsx.load(Buffer.from(await reportRes.arrayBuffer()));
    assert.ok(reportBook.worksheets.length >= 3);
    const overviewValues = reportBook.getWorksheet('Свод по районам').getSheetValues().flat().filter(Boolean);
    assert.ok(overviewValues.includes('Вид объекта'));
    assert.ok(overviewValues.includes('ИДН'));
    assert.ok(overviewValues.includes('Знак 1.17'));
    assert.equal(reportBook.getWorksheet('Точки').getCell('B1').value, 'Вид');

    const acceptedXlsx = await req('/district/accepted.xlsx?kind=idn', { role: 'prefecture_admin' });
    assert.equal(acceptedXlsx.status, 200);
    const accBook = new ExcelJS.Workbook();
    await accBook.xlsx.load(Buffer.from(await acceptedXlsx.arrayBuffer()));
    assert.equal(accBook.worksheets[0].rowCount, 2);
    assert.equal(accBook.worksheets[0].getCell('B2').value, 'ИДН');
    assert.equal((await req('/district/accepted.xlsx?kind=sign_1_17', { role: 'prefecture_admin' })).status, 204);
    assert.equal((await req('/district/accepted.xlsx?kind=dp', { role: 'prefecture_admin' })).status, 400);

    // Slot status includes uploadedAt and reviewedAt timestamps.
    const afterAccept = await (await req('/?district=' + encodeURIComponent('Войковский'), { role: 'prefecture_admin' })).json();
    assert.ok(afterAccept.points[0].slots[0].uploadedAt);
    assert.ok(afterAccept.points[0].slots[0].reviewedAt);

    // Archive requires reason and resets slot cleanly while recording audit log.
    assert.equal((await req(`/district/frames/${frameEnc}/photos/${upload2.photo.id}/archive`, {
      method: 'POST', role: 'prefecture_admin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: ' ' }),
    })).status, 422);
    assert.equal((await req(`/district/frames/${frameEnc}/photos/${upload2.photo.id}/archive`, {
      method: 'POST', role: 'prefecture_admin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Перепутано фото' }),
    })).status, 200);
    const queueFinal = await (await req('/district/queue', { role: 'prefecture_admin' })).json();
    assert.equal(queueFinal.counts.empty, 2);
    assert.equal((await req('/district/photos.zip/prepare', { method: 'POST', role: 'prefecture_admin' })).status, 409);
    assert.deepEqual(pool.audits.map((a) => a.action), [
      'idn_sign_photo_uploaded',
      'idn_sign_photo_reviewed',
      'idn_sign_photo_uploaded',
      'idn_sign_photo_reviewed',
      'idn_sign_photo_archived',
    ]);
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('review reasons scope idn-signs isolates table and filters azimuth presets', async () => {
  assert.equal(validReviewScope('idn-signs'), true);
  assert.deepEqual(
    rankScopedReviewReasons([
      { reason: 'Переснять по стрелке', n: 5 },
      { reason: 'Не видны парковочные карманы', n: 5 },
      { reason: 'Знак не в кадре', n: 3 },
    ], 'idn-signs'),
    [{ text: 'Знак не в кадре', count: 3 }],
  );
  const calls = [];
  const db = {
    query: async (sql) => {
      calls.push(sql);
      return { rows: calls.length === 1 ? [{ name: 'idn_sign_slot_photos' }] : [{ reason: 'Знак не в кадре', n: 2 }] };
    },
  };
  assert.deepEqual(await loadScopedReviewReasons(db, 'idn-signs'), [{ text: 'Знак не в кадре', count: 2 }]);
  assert.match(calls[1], /FROM idn_sign_slot_photos/);
});
