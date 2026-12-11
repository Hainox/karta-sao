import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReport } from '../../dp-sp-review/completion-report.mjs';
import { completionWorkbook } from '../../dp-sp-review/completion-xlsx.mjs';

const snapshot = () => ({
  generated_at: '2026-12-10T22:30:00Z',
  sites: [
    { point_id: 'a', district: 'Район А', kind: 'dp', state: 'accepted' },
    { point_id: 'b', district: 'Район А', kind: 'sp', state: 'submitted' },
    { point_id: 'c', district: 'Район Б', kind: 'dp', state: 'rework' },
    { point_id: 'd', district: '', kind: 'sp', state: 'work' },
  ],
  maf: [
    { point_id: 'a', quantity: 5, photo_count: 2 },
    { point_id: 'a', quantity: 1, photo_count: 4 },
    { point_id: 'b', quantity: 3, photo_count: 3 },
    { point_id: 'c', quantity: 2, photos: [] },
    { point_id: 'd', quantity: 1, photo_count: 0 },
  ],
});

test('МАФ: количества и статусы площадок, нехватка фото по каждой записи', () => {
  const report = buildReport(snapshot(), ['Район А', 'Район Б', 'Район В']);
  assert.equal(report.day, '2026-12-11');
  const sheets = Object.fromEntries(report.sheets.map(sheet => [sheet.key, sheet]));
  assert.deepEqual(sheets.all.rows[0].slice(1), [4, 1, 1, 1, 1, .25]);
  assert.deepEqual(sheets['maf-all'].rows[0].slice(1), [12, 6, 3, 2, 1, .5, 9, 6]);
  assert.deepEqual(sheets['maf-dp'].rows[0].slice(1), [8, 6, 0, 2, 0, .75, 6, 5]);
  assert.deepEqual(sheets['maf-sp'].rows[0].slice(1), [4, 0, 3, 0, 1, 0, 3, 1]);
  assert.deepEqual(sheets['maf-all'].rows.find(row => row[0] === 'Район В').slice(1), [0, 0, 0, 0, 0, null, 0, 0]);
  assert.deepEqual(sheets['maf-all'].rows.find(row => row[0] === 'Без района').slice(1), [1, 0, 0, 0, 1, 0, 0, 1]);
});

test('Пустой реестр МАФ сохраняет районы и не выдумывает процент выполнения', () => {
  const data = snapshot(); data.maf = [];
  const report = buildReport(data, ['Район В']);
  assert.equal(report.sheets.length, 6);
  assert.deepEqual(report.sheets[3].rows[0].slice(1), [0, 0, 0, 0, 0, null, 0, 0]);
});

test('Некорректный срез не превращается в достоверную сводку', () => {
  const data = snapshot();
  assert.throws(() => buildReport({ ...data, maf: undefined }, []));
  for (const item of [
    { point_id: 'missing', quantity: 1, photo_count: 1 },
    { point_id: 'a', quantity: -1, photo_count: 0 },
    { point_id: 'a', quantity: 1.5, photo_count: 0 },
    { point_id: 'a', quantity: 1, photo_count: -1 },
    { point_id: 'a', quantity: 1 },
  ]) assert.throws(() => buildReport({ ...data, maf: [item] }, []));
});

test('Excel содержит шесть листов с числовыми итогами и процентом МАФ', async () => {
  const bytes = new Uint8Array(await completionWorkbook(buildReport(snapshot(), [])).arrayBuffer());
  const xml = new TextDecoder().decode(bytes);
  assert.match(xml, /name="МАФ · ДП и СП"/);
  assert.match(xml, /name="МАФ · Спортивные площадки"/);
  assert.match(xml, /r="B4" s="2"><v>12<\/v>/);
  assert.match(xml, /r="G4" s="4"><v>0.5<\/v>/);
  assert.match(xml, /r="I4" s="2"><v>6<\/v>/);
});
