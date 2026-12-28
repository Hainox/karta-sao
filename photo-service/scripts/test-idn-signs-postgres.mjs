// Реальный интеграционный тест слоя «Оцифровка ИДН и знаков 1.17» против PostgreSQL.
// Запуск: IDN_SIGNS_TEST_DATABASE_URL=postgres://... node scripts/test-idn-signs-postgres.mjs
import assert from 'node:assert/strict';
import { DISTRICTS } from '../src/tpu-points/validation.js';
import express from 'express';
import { Pool } from 'pg';
import { readFile } from 'node:fs/promises';
import { createIdnSignsLayerRouter } from '../src/tpu-points/idn-signs-layer.js';

const connectionString = process.env.IDN_SIGNS_TEST_DATABASE_URL;
if (!connectionString) {
  throw new Error('Задайте IDN_SIGNS_TEST_DATABASE_URL (отдельная временная БД PostgreSQL).');
}

const pool = new Pool({ connectionString });
await pool.query('CREATE TABLE IF NOT EXISTS users(id text PRIMARY KEY)');
await pool.query('CREATE TABLE IF NOT EXISTS audit_log(actor_user_id text, action text, object_key text, metadata jsonb)');
await pool.query("INSERT INTO users VALUES ('pref-tester') ON CONFLICT DO NOTHING");
await pool.query(await readFile(new URL('../migrations/042_idn_signs_digitization.sql', import.meta.url), 'utf8'));

const app = express();
app.use(express.json());
app.use('/idn-signs', createIdnSignsLayerRouter({
  pool,
  authenticate(req, res, next) {
    const role = req.get('x-role');
    if (!role) return res.sendStatus(401);
    req.user = { id: 'pref-tester', role, district: decodeURIComponent(req.get('x-district') || '') };
    next();
  },
}));
app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(err.status || 500).json({ error: err.message });
});

const server = app.listen(0);
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}/idn-signs`;
const admin = 'prefecture_admin';
const ed = 'district_editor';
const district = 'Войковский';
const req = (path, role = admin, d = district, options = {}) => fetch(base + path, {
  ...options,
  headers: { ...(role ? { 'x-role': role, 'x-district': encodeURIComponent(d) } : {}), ...options.headers },
});
const js = async (path, role = admin, d = district, opt = {}) => {
  const r = await req(path, role, d, opt);
  assert.equal(r.status, 200, await r.clone().text());
  return r.json();
};
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64');

try {
  // Проверка всех назначений на отдельной БД.
  assert.equal((await req('/?district=' + encodeURIComponent(district), null)).status, 401);
  const assigned = [];
  for (const name of DISTRICTS) {
    const { points } = await js('/?district=' + encodeURIComponent(name), ed, name);
    assert.ok(points.length);
    assert.ok(points.every(p => p.holderGroup === 'ГБУ Жилищник' && p.balanceHolder === 'Жилищник ' + name));
    assigned.push(...points);
  }
  assert.equal(new Set(assigned.map(p => p.id)).size, 1006);
  assert.equal(assigned.filter(p => p.kind === 'idn').length, 507);
  assert.equal(assigned.filter(p => p.kind === 'sign_1_17').length, 499);
  assert.equal((await req('/?district=' + encodeURIComponent(district), ed, 'Сокол')).status, 403);
  assert.equal((await req('/district/queue', ed)).status, 403);
  assert.equal((await req('/district/queue', ed, 'АвД САО')).status, 403);

  const list = await js('/?district=' + encodeURIComponent(district));
  assert.ok(list.points.length > 0);
  const avd = list.points.find(p => p.holderGroup === 'АвД САО');
  const avdFrame = '/district/frames/' + encodeURIComponent(avd.slots[0].id);
  assert.equal((await req(avdFrame + '/photo', ed, district, { method: 'PUT' })).status, 404);
  const outside = list.points.find((p) => p.asuId === '982648551');
  assert.ok(outside && outside.outsideBoundary === true);
  const slotEnc = encodeURIComponent(outside.slots[0].id);

  // Загрузка, защита от дубля (уникальный частичный индекс), просмотр, превью.
  let r = await req(`/district/frames/${slotEnc}/photo`, ed, district, {
    method: 'PUT', headers: { 'Content-Type': 'image/png', 'X-Photo-Filename': 'bump.png' }, body: png,
  });
  assert.equal(r.status, 201, await r.clone().text());
  let photo = (await r.json()).photo;
  assert.equal((await req(`/district/frames/${slotEnc}/photo`, ed, district, {
    method: 'PUT', headers: { 'Content-Type': 'image/png', 'X-Photo-Filename': 'dup.png' }, body: png,
  })).status, 409);

  assert.equal((await req(`/district/frames/${slotEnc}/photos/${photo.id}`)).status, 200);
  assert.equal((await req(`/district/frames/${slotEnc}/photos/${photo.id}/preview`)).status, 200);

  // Возврат на доработку → повторная загрузка → принятие.
  r = await req(`/district/frames/${slotEnc}/photos/${photo.id}/review`, admin, district, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ decision: 'rejected', comment: 'Не видно ИДН' }),
  });
  assert.equal(r.status, 200);
  assert.equal((await js('/district/queue')).counts.rework, 1);

  r = await req(`/district/frames/${slotEnc}/photo`, ed, district, {
    method: 'PUT', headers: { 'Content-Type': 'image/png', 'X-Photo-Filename': 'bump2.png' }, body: png,
  });
  assert.equal(r.status, 201);
  photo = (await r.json()).photo;

  r = await req(`/district/frames/${slotEnc}/photos/${photo.id}/review`, admin, district, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ decision: 'accepted', comment: '' }),
  });
  assert.equal(r.status, 200);

  const q = await js('/district/queue');
  assert.equal(q.counts.total, 1448);
  assert.equal(q.counts.accepted, 1);

  // Отчёты Excel (включая фильтр по kind).
  r = await req('/district/report.xlsx');
  assert.equal(r.status, 200);
  assert.ok((await r.arrayBuffer()).byteLength > 1000);
  r = await req('/district/accepted.xlsx?kind=idn');
  assert.equal(r.status, 200);
  assert.ok((await r.arrayBuffer()).byteLength > 1000);
  assert.equal((await req('/district/accepted.xlsx?kind=sign_1_17')).status, 204);
  assert.equal((await req('/district/accepted.xlsx?kind=dp')).status, 400);

  // Архивация сохраняет историю байтов и снимает активный слот.
  r = await req(`/district/frames/${slotEnc}/photos/${photo.id}/archive`, admin, district, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason: 'Тестовое снятие' }),
  });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).archivedCount, 2);
  assert.equal((await js('/district/queue')).counts.accepted, 0);
  assert.equal((await req(`/district/frames/${slotEnc}/photos/${photo.id}`)).status, 404);
  const hist = await pool.query('SELECT archived_at, photo_bytes FROM idn_sign_slot_photos WHERE frame_id = $1', [outside.slots[0].id]);
  assert.equal(hist.rows.length, 2);
  assert.ok(hist.rows.every((row) => row.archived_at && row.photo_bytes.length > 0));

  console.log('IDN_SIGNS_PG_INTEGRATION_OK', JSON.stringify(q.counts));
} finally {
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
}
