import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import express from 'express';
import { createPlitkaBridgeRouter, PLITKA_DISTRICT_MAP_DISTRICTS } from '../src/tpu-points/plitka-bridge.js';
import { createPhotoServicePointsAdapter } from '../src/tpu-points/photo-service-points-adapter.js';

function startApp(router) {
  const app = express();
  app.use('/object-photo-points/plitka', router);
  return new Promise(resolve => {
    const server = app.listen(0, '127.0.0.1', () => {
      resolve({ server, base: `http://127.0.0.1:${server.address().port}/object-photo-points/plitka` });
    });
  });
}

function makeAuth(req, res, next) {
  const role = req.get('x-test-role');
  if (!role) return res.status(401).json({ error: 'Войдите.' });
  req.user = {
    id: 'u1',
    role,
    district: decodeURIComponent(req.get('x-test-district') || ''),
    display_name: decodeURIComponent(req.get('x-test-actor') || ''),
  };
  next();
}

test('список районов слоя плитки покрывает все 16 районов САО', () => {
  assert.deepEqual([...PLITKA_DISTRICT_MAP_DISTRICTS], [
    'Аэропорт',
    'Беговой',
    'Бескудниковский',
    'Войковский',
    'Восточное Дегунино',
    'Головинский',
    'Дмитровский',
    'Западное Дегунино',
    'Коптево',
    'Левобережный',
    'Молжаниновский',
    'Савеловский',
    'Сокол',
    'Тимирязевский',
    'Ховрино',
    'Хорошевский',
  ]);
});

test('мост закрыт по умолчанию (503), если не задан PLITKA_BRIDGE_TOKEN', async () => {
  const { server, base } = await startApp(createPlitkaBridgeRouter({
    authenticate: makeAuth,
    baseUrl: 'http://127.0.0.1:9999',
    bridgeToken: '',
  }));
  try {
    const res = await fetch(`${base}/points?district=${encodeURIComponent('Бескудниковский')}`, {
      headers: { 'x-test-role': 'prefecture_admin' },
    });
    assert.equal(res.status, 503);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('разграничение прав, валидация границ, проксирование JPEG и обработка сбоев службы плитки', async () => {
  const calls = [];
  const upstream = express();
  upstream.use((req, res, next) => {
    if (req.get('x-plitka-bridge-token') !== 'secret-token-for-unit-test-123456') {
      return res.status(401).json({ message: 'bad token' });
    }
    next();
  });
  upstream.get('/bridge/districts/:district/points', (req, res) => {
    calls.push({
      path: req.path,
      role: req.get('x-plitka-role'),
      district: decodeURIComponent(req.get('x-plitka-district') || ''),
      actor: decodeURIComponent(req.get('x-plitka-actor') || ''),
    });
    res.json({ district: req.params.district, kinds: ['Просадки'], maxPhotos: 10, points: [{ id: 'PL-0042' }] });
  });
  upstream.post('/bridge/points/:id/submissions/:batchId/photo', express.raw({ type: 'image/jpeg', limit: '8mb' }), (req, res) => {
    calls.push({ path: req.path, len: req.body.length, role: req.get('x-plitka-role') });
    res.status(201).json({ id: 7, count: 1 });
  });
  upstream.get('/bridge/points/:id/photos/:photoId', (req, res) => {
    res.type('image/jpeg').send(Buffer.from([0xff, 0xd8, 0x01, 0x02, 0xff, 0xd9]));
  });
  upstream.post('/bridge/points/:id/review/photo', express.json(), (req, res) => {
    calls.push({ path: req.path, body: req.body, actor: decodeURIComponent(req.get('x-plitka-actor') || '') });
    res.json({ point: { id: req.params.id, state: req.body.status } });
  });
  upstream.get('/bridge/review/report.xlsx', (req, res) => {
    calls.push({ path: req.path, districtQuery: req.query.district || '', role: req.get('x-plitka-role') });
    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': 'attachment; filename="Svod_foto_plitka_karty_raionov_SAO_2026-12-24.xlsx"',
    }).send(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]));
  });
  upstream.get('/bridge/review/issues.pptx', (req, res) => {
    calls.push({
      path: req.path,
      districtQuery: req.query.district || '',
      onlyOpen: req.query.onlyOpen || '',
      role: req.get('x-plitka-role'),
    });
    if (req.query.district === 'Молжаниновский') {
      return res.status(404).json({ message: 'По выбранным фильтрам нарушений с карт районов пока нет.' });
    }
    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'Content-Disposition': 'attachment; filename="Narusheniya_plitka_karty_raionov_SAO_2026-12-25.pptx"',
    }).send(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]));
  });

  const upServer = await new Promise(resolve => {
    const s = upstream.listen(0, '127.0.0.1', () => resolve(s));
  });
  const upBase = `http://127.0.0.1:${upServer.address().port}`;

  const { server, base } = await startApp(createPlitkaBridgeRouter({
    authenticate: makeAuth,
    baseUrl: upBase,
    bridgeToken: 'secret-token-for-unit-test-123456',
  }));

  const req = (path, { role, district = '', actor = '', method = 'GET', body, contentType } = {}) => fetch(`${base}${path}`, {
    method,
    headers: {
      ...(role ? { 'x-test-role': role } : {}),
      ...(district ? { 'x-test-district': encodeURIComponent(district) } : {}),
      ...(actor ? { 'x-test-actor': encodeURIComponent(actor) } : {}),
      ...(contentType ? { 'Content-Type': contentType } : {}),
    },
    body,
  });

  try {
    // 401 без входа
    assert.equal((await req('/points')).status, 401);
    // 403 для нерайонных / неизвестных учёток и посторонних ролей
    assert.equal((await req('/points', { role: 'district_editor', district: 'АвД САО' })).status, 403);
    assert.equal((await req('/points', { role: 'district_editor', district: 'Несуществующий' })).status, 403);
    assert.equal((await req('/points', { role: 'dpsp_district_editor', district: 'Бескудниковский' })).status, 403);
    // 403 для префектуры, если передан нерайонный параметр
    assert.equal((await req(`/points?district=${encodeURIComponent('АвД САО')}`, { role: 'prefecture_admin' })).status, 403);
    assert.equal((await req('/points', { role: 'prefecture_admin' })).status, 403);
    // 403 для любого района при попытке запросить чужой район
    assert.equal((await req(`/points?district=${encodeURIComponent('Сокол')}`, { role: 'district_editor', district: 'Бескудниковский' })).status, 403);
    assert.equal((await req(`/points?district=${encodeURIComponent('Бескудниковский')}`, { role: 'district_editor', district: 'Аэропорт' })).status, 403);

    // 200 для всех районов САО (проверяет и нормализацию ё -> е: «Савёловский», «Хорошёвский»)
    const own = await req('/points', { role: 'district_editor', district: 'Савёловский' });
    assert.equal(own.status, 200);
    assert.equal((await own.json()).district, 'Савеловский');
    assert.equal(calls.at(-1).district, 'Савеловский');
    assert.equal(calls.at(-1).role, 'district_editor');

    const aero = await req('/points', { role: 'district_editor', district: 'Аэропорт' });
    assert.equal(aero.status, 200);
    assert.equal((await aero.json()).district, 'Аэропорт');
    assert.equal(calls.at(-1).district, 'Аэропорт');

    const horoshPref = await req(`/points?district=${encodeURIComponent('Хорошёвский')}`, { role: 'prefecture_admin', actor: 'Префектура САО' });
    assert.equal(horoshPref.status, 200);
    assert.equal((await horoshPref.json()).district, 'Хорошевский');

    // Валидация ID точки, batchId, photoId на границе
    assert.equal((await req('/points/..%2Fsecret/photos', { role: 'prefecture_admin' })).status, 400);
    assert.equal((await req('/points/PL-0042/photos/abc', { role: 'prefecture_admin' })).status, 404);
    assert.equal((await req('/points/PL-0042/submissions/not-a-uuid/photo', {
      role: 'district_editor', district: 'Бескудниковский', method: 'POST', contentType: 'image/jpeg', body: Buffer.from([0xff, 0xd8]),
    })).status, 400);

    // Загрузка JPEG-черновика и скачивание бинарного JPEG
    const batchId = '11111111-1111-4111-8111-111111111111';
    const up = await req(`/points/PL-0042/submissions/${batchId}/photo`, {
      role: 'district_editor', district: 'Бескудниковский', method: 'POST', contentType: 'image/jpeg', body: Buffer.from([0xff, 0xd8, 0xaa, 0xff, 0xd9]),
    });
    assert.equal(up.status, 201);
    assert.equal(calls.at(-1).len, 5);

    const imgRes = await req('/points/PL-0042/photos/legacy', { role: 'district_editor', district: 'Бескудниковский' });
    assert.equal(imgRes.status, 200);
    assert.match(imgRes.headers.get('content-type'), /image\/jpeg/);
    assert.equal((await imgRes.arrayBuffer()).byteLength, 6);

    // Приёмка и просмотр нарушений — только префектура
    assert.equal((await req('/points/PL-0042/issues', { role: 'district_editor', district: 'Бескудниковский' })).status, 403);
    assert.equal((await req('/points/PL-0042/review/photo', {
      role: 'district_editor', district: 'Бескудниковский', method: 'POST', contentType: 'application/json',
      body: JSON.stringify({ status: 'accepted', photoCreated: 123 }),
    })).status, 403);
    const rev = await req('/points/PL-0042/review/photo', {
      role: 'prefecture_admin', actor: 'Префектура САО', method: 'POST', contentType: 'application/json',
      body: JSON.stringify({ status: 'accepted', photoCreated: 123 }),
    });
    assert.equal(rev.status, 200);
    assert.equal(calls.at(-1).actor, 'Префектура САО');

    // Свод Excel по каналу district_map — только префектура, бинарный .xlsx и Content-Disposition
    assert.equal((await req('/review/report.xlsx', { role: 'district_editor', district: 'Бескудниковский' })).status, 403);
    assert.equal((await req('/review/report.xlsx?district=' + encodeURIComponent('Несуществующий'), { role: 'prefecture_admin' })).status, 400);
    const xlsAll = await req('/review/report.xlsx', { role: 'prefecture_admin', actor: 'Префектура САО' });
    assert.equal(xlsAll.status, 200);
    assert.match(xlsAll.headers.get('content-type'), /spreadsheetml/);
    assert.match(xlsAll.headers.get('content-disposition'), /Svod_foto_plitka_karty_raionov_SAO_2026-12-24\.xlsx/);
    assert.equal(Buffer.from(await xlsAll.arrayBuffer()).readUInt16LE(0), 0x4b50);
    assert.equal(calls.at(-1).districtQuery, '');
    const xlsDist = await req('/review/report.xlsx?district=' + encodeURIComponent('Хорошёвский'), { role: 'prefecture_admin' });
    assert.equal(xlsDist.status, 200);
    assert.equal(calls.at(-1).districtQuery, 'Хорошевский');

    // Презентация нарушений (.pptx) по каналу district_map — только префектура, бинарный .pptx и 404 при пустой выборке
    assert.equal((await req('/review/issues.pptx', { role: 'district_editor', district: 'Бескудниковский' })).status, 403);
    assert.equal((await req('/review/issues.pptx?district=' + encodeURIComponent('Несуществующий'), { role: 'prefecture_admin' })).status, 400);
    const pptxAll = await req('/review/issues.pptx', { role: 'prefecture_admin', actor: 'Префектура САО' });
    assert.equal(pptxAll.status, 200);
    assert.match(pptxAll.headers.get('content-type'), /presentationml\.presentation/);
    assert.match(pptxAll.headers.get('content-disposition'), /Narusheniya_plitka_karty_raionov_SAO_2026-12-25\.pptx/);
    assert.equal(Buffer.from(await pptxAll.arrayBuffer()).readUInt16LE(0), 0x4b50);
    assert.equal(calls.at(-1).districtQuery, '');
    assert.equal(calls.at(-1).onlyOpen, '');
    const pptxDist = await req('/review/issues.pptx?district=' + encodeURIComponent('Хорошёвский') + '&onlyOpen=1', { role: 'prefecture_admin' });
    assert.equal(pptxDist.status, 200);
    assert.equal(calls.at(-1).districtQuery, 'Хорошевский');
    assert.equal(calls.at(-1).onlyOpen, '1');
    const pptxEmpty = await req('/review/issues.pptx?district=' + encodeURIComponent('Молжаниновский'), { role: 'prefecture_admin' });
    assert.equal(pptxEmpty.status, 404);
    assert.match((await pptxEmpty.json()).error, /нарушений/);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await new Promise(resolve => upServer.close(resolve));
  }

  // Проверка отказоустойчивости: недоступный upstream -> 502, таймаут -> 504 (без утечки внутренних URL)
  const failDown = await startApp(createPlitkaBridgeRouter({
    authenticate: makeAuth,
    baseUrl: 'http://internal-only-plitka:8796',
    bridgeToken: 'secret-token-for-unit-test-123456',
    fetchImpl: async () => { throw new Error('ECONNREFUSED http://internal-only-plitka:8796'); },
  }));
  const failTimeout = await startApp(createPlitkaBridgeRouter({
    authenticate: makeAuth,
    baseUrl: 'http://internal-only-plitka:8796',
    bridgeToken: 'secret-token-for-unit-test-123456',
    fetchImpl: async () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); },
  }));
  const failBodyTimeout = await startApp(createPlitkaBridgeRouter({
    authenticate: makeAuth,
    baseUrl: 'http://internal-only-plitka:8796',
    bridgeToken: 'secret-token-for-unit-test-123456',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'image/jpeg' }),
      arrayBuffer: async () => { throw Object.assign(new Error('body timeout'), { name: 'TimeoutError' }); },
      text: async () => { throw new Error('ECONNRESET http://internal-only-plitka:8796'); },
    }),
  }));
  try {
    const r502 = await fetch(`${failDown.base}/points`, { headers: { 'x-test-role': 'district_editor', 'x-test-district': encodeURIComponent('Сокол') } });
    assert.equal(r502.status, 502);
    const t502 = await r502.text();
    assert.equal(t502.includes('internal-only-plitka'), false);

    const r504 = await fetch(`${failTimeout.base}/points`, { headers: { 'x-test-role': 'district_editor', 'x-test-district': encodeURIComponent('Сокол') } });
    assert.equal(r504.status, 504);

    // Ошибка/таймаут чтения тела ответа (бинарного и JSON) также даёт 504/502, а не 500
    const rBodyBin = await fetch(`${failBodyTimeout.base}/points/PL-0042/photos/1`, {
      headers: { 'x-test-role': 'district_editor', 'x-test-district': encodeURIComponent('Сокол') },
    });
    assert.equal(rBodyBin.status, 504);
    const rBodyJson = await fetch(`${failBodyTimeout.base}/points`, {
      headers: { 'x-test-role': 'district_editor', 'x-test-district': encodeURIComponent('Сокол') },
    });
    assert.equal(rBodyJson.status, 502);
    assert.equal((await rBodyJson.text()).includes('internal-only-plitka'), false);
  } finally {
    await new Promise(resolve => failDown.server.close(resolve));
    await new Promise(resolve => failTimeout.server.close(resolve));
    await new Promise(resolve => failBodyTimeout.server.close(resolve));
  }
});

test('мост корректно работает внутри createPhotoServicePointsAdapter (JSON + JPEG + смена статуса нарушения)', async () => {
  const seen = [];
  const upstream = express();
  upstream.post('/bridge/points/:id/submissions/:batchId/photo', express.raw({ type: 'image/jpeg', limit: '8mb' }), (req, res) => {
    seen.push({ route: 'photo', id: req.params.id, bytes: req.body.length });
    res.status(201).json({ id: 1, count: 1 });
  });
  upstream.post('/bridge/points/:id/submissions/complete', express.json(), (req, res) => {
    seen.push({ route: 'complete', id: req.params.id, body: req.body });
    res.status(200).json({ point: { id: req.params.id, state: 'pending', missing: req.body.missing } });
  });
  upstream.post('/bridge/points/:id/review/issues/:num/status', express.json(), (req, res) => {
    seen.push({ route: 'issue_status', id: req.params.id, num: req.params.num, body: req.body });
    res.status(200).json({ issue: { id: Number(req.params.num), closed: req.body.closed ? 123 : null }, point: { id: req.params.id, issues_open: 0 } });
  });
  const upServer = await new Promise(resolve => {
    const s = upstream.listen(0, '127.0.0.1', () => resolve(s));
  });
  const prevUrl = process.env.PLITKA_SERVICE_URL;
  const prevTok = process.env.PLITKA_BRIDGE_TOKEN;
  process.env.PLITKA_SERVICE_URL = `http://127.0.0.1:${upServer.address().port}`;
  process.env.PLITKA_BRIDGE_TOKEN = 'adapter-integration-secret-token-123456';
  const boundary = JSON.parse(readFileSync(new URL('../src/tpu-points/sao_boundary_wgs84.geojson', import.meta.url), 'utf8'));
  const fakePool = { query: async () => ({ rows: [], rowCount: 0 }) };
  const adapter = createPhotoServicePointsAdapter({
    pool: fakePool,
    boundary,
    currentUser: async (req) => {
      const role = req.headers['x-test-role'];
      if (!role) return null;
      return {
        id: 'u-adapter',
        role,
        district: decodeURIComponent(req.headers['x-test-district'] || ''),
        display_name: 'Адаптер тест',
      };
    },
  });
  const server = await new Promise(resolve => {
    const s = adapter.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}/object-photo-points/plitka`;
  try {
    const batchId = '22222222-2222-4222-8222-222222222222';
    const rJpeg = await fetch(`${base}/points/PL-0136/submissions/${batchId}/photo`, {
      method: 'POST',
      headers: { 'x-test-role': 'district_editor', 'x-test-district': encodeURIComponent('Бескудниковский'), 'Content-Type': 'image/jpeg' },
      body: Buffer.from([0xff, 0xd8, 0x11, 0x22, 0xff, 0xd9]),
    });
    assert.equal(rJpeg.status, 201);

    const rComp = await fetch(`${base}/points/PL-0136/submissions/complete`, {
      method: 'POST',
      headers: { 'x-test-role': 'district_editor', 'x-test-district': encodeURIComponent('Бескудниковский'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ missing: false, revision: 0, batchId, expectedPhotoVersion: null }),
    });
    assert.equal(rComp.status, 200);
    assert.equal((await rComp.json()).point.state, 'pending');

    const rIss = await fetch(`${base}/points/PL-0136/review/issues/5/status`, {
      method: 'POST',
      headers: { 'x-test-role': 'prefecture_admin', 'Content-Type': 'application/json' },
      body: JSON.stringify({ closed: true }),
    });
    assert.equal(rIss.status, 200);
    assert.equal((await rIss.json()).point.issues_open, 0);

    assert.equal(seen.length, 3);
    assert.equal(seen[0].bytes, 6);
    assert.equal(seen[1].body.batchId, batchId);
    assert.equal(seen[2].body.closed, true);
  } finally {
    if (prevUrl === undefined) delete process.env.PLITKA_SERVICE_URL; else process.env.PLITKA_SERVICE_URL = prevUrl;
    if (prevTok === undefined) delete process.env.PLITKA_BRIDGE_TOKEN; else process.env.PLITKA_BRIDGE_TOKEN = prevTok;
    await new Promise(resolve => server.close(resolve));
    await new Promise(resolve => upServer.close(resolve));
  }
});
