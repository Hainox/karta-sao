import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dtsSummary = JSON.parse(readFileSync(path.join(root, 'districts/metro-dts/summary.json'), 'utf8'));
const parksSummary = JSON.parse(readFileSync(path.join(root, 'districts/metro-parks/summary.json'), 'utf8'));
const odhSummary = JSON.parse(readFileSync(path.join(root, 'districts/metro-odh/summary.json'), 'utf8'));

const sdk = `
class Layer {}
window.metroFeatures = new Map();
class YMap {
  constructor(element) { this.element = element; this.zoom = 13; }
  addChild(child) {
    if (child.element) this.element.append(child.element);
    if (child.props?.id?.startsWith('metro-dts-')) metroFeatures.set(child.props.id, child.props);
  }
  removeChild(child) { child.element?.remove(); metroFeatures.delete(child.props?.id); }
  update(options) { window.lastMapUpdate = options; }
}
class YMapFeature { constructor(props) { this.props = props; } }
class YMapMarker { constructor(props, element) { this.props = props; this.element = element; } }
window.ymaps3 = { ready: Promise.resolve(), YMap, YMapFeature, YMapMarker,
  YMapDefaultSchemeLayer: Layer, YMapDefaultFeaturesLayer: Layer, YMapListener: Layer };
`;

async function open(page, slug, role) {
  await page.route('https://api-maps.yandex.ru/v3/**', route =>
    route.fulfill({ contentType: 'text/javascript', body: sdk }));
  await page.route('https://obhod-sao.ru/photo-api/**', route =>
    route.fulfill({ json: { points: [], features: [] } }));
  if (role) await page.addInitScript(role => {
    sessionStorage.setItem('sao-photo-user', JSON.stringify({ role, district: 'Аэропорт' }));
  }, role);
  await page.goto('http://127.0.0.1:8766/districts/' + slug + '.html');
  await expect(page.locator('#status')).toContainText('Загружено объектов');
}

test('ДТС и ОДХ — независимые переключатели, фильтры станции/направления, карточки и сброс при выходе', async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await open(page, 'aeroport', 'prefecture_admin');
  const box = page.locator('#metroDts');
  const master = box.locator('input[data-key="metro_dts"]');
  const masterCount = box.locator('> label .count');
  const dtsToggle = box.locator('input[data-category="dts"]');
  const parksToggle = box.locator('input[data-category="parks"]');
  const odhToggle = box.locator('input[data-category="odh"]');
  const stationSelect = box.locator('select[data-station]');
  const directionSelect = box.locator('select[data-direction]');
  const card = box.locator('[data-card]');

  const expectedDts = dtsSummary.districts.aeroport.count;
  const expectedParks = parksSummary.districts.aeroport.count;
  const expectedOdh = odhSummary.districts.aeroport.count;
  const expectedTotal = expectedDts + expectedParks + expectedOdh;

  await expect(master).toBeEnabled();
  await expect(master).not.toBeChecked();
  await expect(masterCount).toHaveText(String(expectedTotal));

  await master.check();
  await expect(dtsToggle).toBeChecked();
  await expect(parksToggle).toBeChecked();
  await expect(odhToggle).toBeChecked();
  await expect(box.locator('[data-count="dts"]')).toHaveText(String(expectedDts));
  await expect(box.locator('[data-count="parks"]')).toHaveText(String(expectedParks));
  await expect(box.locator('[data-count="odh"]')).toHaveText(String(expectedOdh));
  await expect(masterCount).toHaveText(String(expectedTotal));

  // Независимое выключение ДТС и парков: на карте остаются только бирюзовые полигоны ОДХ.
  await dtsToggle.uncheck();
  await parksToggle.uncheck();
  await expect(masterCount).toHaveText(String(expectedOdh));
  const odhCheck = await page.evaluate(() => ({
    colors: [...new Set([...metroFeatures.values()].map(f => f.style.stroke[0].color))],
    fills: [...new Set([...metroFeatures.values()].map(f => f.style.fill))],
    types: [...new Set([...metroFeatures.values()].map(f => f.geometry.type))],
  }));
  expect(odhCheck.colors).toEqual(['#00838f']);
  expect(odhCheck.fills).toEqual(['#00838f']);
  expect(odhCheck.types.every(t => t === 'Polygon' || t === 'MultiPolygon')).toBe(true);

  // Независимое включение только парковых дорожек: зелёные полигоны + карточка парковой дорожки.
  await parksToggle.check();
  await odhToggle.uncheck();
  await expect(masterCount).toHaveText(String(expectedParks));
  const parksCheck = await page.evaluate(() => ({
    colors: [...new Set([...metroFeatures.values()].map(f => f.style.stroke[0].color))],
    fills: [...new Set([...metroFeatures.values()].map(f => f.style.fill))],
    types: [...new Set([...metroFeatures.values()].map(f => f.geometry.type))],
  }));
  expect(parksCheck.colors).toEqual(['#2e7d32']);
  expect(parksCheck.fills).toEqual(['#2e7d32']);
  expect(parksCheck.types.every(t => t === 'Polygon' || t === 'MultiPolygon')).toBe(true);
  await page.evaluate(() => {
    const firstPark = [...metroFeatures.entries()].find(([id]) => id.startsWith('metro-dts-park-'))[1];
    firstPark.onClick();
  });
  await expect(card).toContainText(/Парков(ая дорожка|ый тротуар) · /);
  await expect(card).toContainText('Парк / территория');
  await page.keyboard.press('Escape');

  // Независимое включение только ДТС: малиновые полигоны ДТС.
  await dtsToggle.check();
  await parksToggle.uncheck();
  await expect(masterCount).toHaveText(String(expectedDts));
  const dtsCheck = await page.evaluate(() => ({
    colors: [...new Set([...metroFeatures.values()].map(f => f.style.stroke[0].color))],
    fills: [...new Set([...metroFeatures.values()].map(f => f.style.fill))],
    types: [...new Set([...metroFeatures.values()].map(f => f.geometry.type))],
  }));
  expect(dtsCheck.colors).toEqual(['#c2185b']);
  expect(dtsCheck.fills).toEqual(['#c2185b']);
  expect(dtsCheck.types.every(t => t === 'Polygon' || t === 'MultiPolygon')).toBe(true);

  // При лимите 1 000 м в Аэропорте есть тротуары ОДХ и парковые дорожки к «Динамо» (без дворовых ДТС), а к «ЦСКА» подходов нет.
  await parksToggle.check();
  await odhToggle.check();
  await expect(stationSelect.locator('option', { hasText: 'ЦСКА' })).toHaveCount(0);
  await stationSelect.selectOption({ label: 'Динамо' });
  await expect(box.locator('[data-count="dts"]')).toHaveText('0');
  const dynamoParksCount = Number(await box.locator('[data-count="parks"]').textContent());
  const dynamoOdhCount = Number(await box.locator('[data-count="odh"]').textContent());
  expect(dynamoParksCount).toBeGreaterThan(0);
  expect(dynamoOdhCount).toBeGreaterThan(0);
  await expect(masterCount).toHaveText(String(dynamoParksCount + dynamoOdhCount));

  // Клик по тротуару ОДХ — проверяем карточку объекта ОДХ, склонение и отступы области маршрута.
  await page.evaluate(() => {
    const firstOdh = [...metroFeatures.entries()].find(([id]) => id.startsWith('metro-dts-odh-'))[1];
    firstOdh.onClick();
  });
  await expect(card).toContainText('Тротуар ОДХ · ');
  await expect(card).toContainText('Тип объекта');
  await expect(card).toContainText('ID тротуара');
  await expect(card).toContainText('ID связанного ОДХ');
  await expect(card).toContainText('Адрес');
  await expect(card).toContainText('Район');
  await expect(card).toContainText('Аэропорт');
  await expect(card).toContainText('Динамо');
  await expect(card).toContainText('Длина участка');
  await expect(card).not.toContainText(/(^|\D)1 входов в здания/);
  await expect(card).toContainText(/(\d*[^1]1 вход в здание|\b1 вход в здание|\d*[^1][2-4] входа в здания|\b[2-4] входа в здания|\d+ входов в здания)/);
  await card.getByRole('button', { name: /метро «Динамо»/ }).first().click();
  await expect(page.locator('.metro-dts-pin')).toHaveCount(1);
  const routeCheck = await page.evaluate(() => {
    const coords = metroFeatures.get('metro-dts-route').geometry.coordinates;
    const xs = coords.map(p => p[0]), ys = coords.map(p => p[1]);
    const b = window.lastMapUpdate?.location?.bounds;
    return {
      len: coords.length,
      duration: window.lastMapUpdate?.location?.duration,
      padded: !!b && b[0][0] < Math.min(...xs) && b[0][1] < Math.min(...ys)
        && b[1][0] > Math.max(...xs) && b[1][1] > Math.max(...ys),
    };
  });
  expect(routeCheck.len).toBeGreaterThan(1);
  expect(routeCheck.padded).toBe(true);
  expect(routeCheck.duration).toBe(300);

  // Escape закрывает карточку и убирает предпросмотр маршрута.
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
  await expect(page.locator('.metro-dts-pin')).toHaveCount(0);

  // Фильтр по станции «Аэропорт» + направлению «К метро» + карточка ДТС.
  await stationSelect.selectOption({ label: 'Аэропорт' });
  await directionSelect.selectOption('to');
  await expect(page.locator('.metro-dts-pin')).toHaveCount(0);
  await expect(card).toBeHidden();
  await page.evaluate(() => {
    const firstDts = [...metroFeatures.entries()].find(([id]) => !id.startsWith('metro-dts-odh-') && !id.startsWith('metro-dts-park-') && id !== 'metro-dts-route')[1];
    firstDts.onClick();
  });
  await expect(card).toContainText('ДТС · ');
  await expect(card).toContainText('Входы и выходы');
  await expect(card).toContainText('Только к метро');
  await expect(card).not.toContainText(/\b1 входов в здания/);
  await expect(card.getByRole('button', { name: /От метро/ })).toHaveCount(0);
  await card.getByRole('button', { name: /К метро «Аэропорт»/ }).first().click();
  await expect(page.locator('.metro-dts-pin')).toHaveCount(1);

  // Сброс фильтров и выход из префектуры.
  await stationSelect.selectOption('');
  await directionSelect.selectOption('');
  await expect(masterCount).toHaveText(String(expectedTotal));
  await page.locator('#shootLogin').click();
  await expect(box).toBeHidden();
  expect(await page.evaluate(() => metroFeatures.size)).toBe(0);
  expect(errors).toEqual([]);
});

test('Для района и гостя файлы ДТС, парков и ОДХ не запрашиваются', async ({ page }) => {
  const requests = [];
  page.on('request', r => {
    if (r.url().includes('/metro-dts/') || r.url().includes('/metro-parks/') || r.url().includes('/metro-odh/')) requests.push(r.url());
  });
  await open(page, 'aeroport', 'district_editor');
  await expect(page.locator('#metroDts')).toBeHidden();
  await page.locator('#shootLogin').click();
  await expect(page.locator('#metroDts')).toBeHidden();
  expect(requests).toEqual([]);
});

test('Обрыв загрузки ОДХ отличается от пустого района, загрузку можно повторить', async ({ page }) => {
  await page.route('**/metro-odh/molzhaninovskiy.geojson', route => route.fulfill({ status: 503 }), { times: 1 });
  await open(page, 'molzhaninovskiy', 'prefecture_admin');
  const box = page.locator('#metroDts');
  await expect(box.locator('> label .count')).toHaveText('—');
  await box.getByText('Не удалось загрузить. Повторить').click();
  await expect(box.locator('> label .count')).toHaveText('0');
  await box.locator('input[data-key="metro_dts"]').check();
  await expect(box).toContainText('подходов ДТС, парковых дорожек и тротуаров ОДХ к метро не найдено');
  await expect(box.locator('select[data-station]')).toBeHidden();
  await expect(box.locator('select[data-direction]')).toBeHidden();
  await expect(box.locator('[data-count="dts"]')).toHaveText('0');
  await expect(box.locator('[data-count="parks"]')).toHaveText('0');
  await expect(box.locator('[data-count="odh"]')).toHaveText('0');
  await expect(box.locator('input[data-category="dts"]')).toBeDisabled();
  await expect(box.locator('input[data-category="parks"]')).toBeDisabled();
  await expect(box.locator('input[data-category="odh"]')).toBeDisabled();
  expect(await page.evaluate(() => metroFeatures.size)).toBe(0);
});

test('Карта не смешивает старые тротуары на 500 м с ДТС на 1 000 м', async ({ page }) => {
  await page.route('**/metro-odh/aeroport.geojson', async route => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({ json: { ...data, limitM: 500 } });
  }, { times: 1 });
  await open(page, 'aeroport', 'prefecture_admin');
  const box = page.locator('#metroDts');
  const master = box.locator('input[data-key="metro_dts"]');
  await expect(box.locator('> label .count')).toHaveText('—');
  await expect(master).toBeDisabled();
  await box.getByText('Не удалось загрузить. Повторить').click();
  await master.check();
  await expect(box.locator('[data-note]')).toContainText(/1[\s\u00a0]000 м/);
});

test('Все 16 районных карт загружают слой ДТС + ОДХ без ошибок и соответствуют summary.json', async ({ page }) => {
  const slugs = Object.keys(dtsSummary.districts).sort();
  expect(slugs).toHaveLength(16);
  for (const slug of slugs) {
    const errors = [];
    const onError = e => errors.push(e.message);
    page.on('pageerror', onError);
    await open(page, slug, 'prefecture_admin');
    const box = page.locator('#metroDts');
    const master = box.locator('input[data-key="metro_dts"]');
    await expect(master).toBeEnabled();
    const expectedTotal = dtsSummary.districts[slug].count + parksSummary.districts[slug].count + odhSummary.districts[slug].count;
    await expect(box.locator('> label .count')).toHaveText(String(expectedTotal));
    await master.check();
    await expect(box.locator('[data-note]')).toContainText(/1[\s\u00a0]000 м/);
    await expect(box.locator('[data-count="dts"]')).toHaveText(String(dtsSummary.districts[slug].count));
    await expect(box.locator('[data-count="parks"]')).toHaveText(String(parksSummary.districts[slug].count));
    await expect(box.locator('[data-count="odh"]')).toHaveText(String(odhSummary.districts[slug].count));
    const drawnCount = await page.evaluate(() => metroFeatures.size);
    if (expectedTotal > 0) expect(drawnCount).toBeGreaterThan(0);
    else expect(drawnCount).toBe(0);
    expect(errors, `pageerror on ${slug}`).toEqual([]);
    page.off('pageerror', onError);
  }
});

test('Мобильная вёрстка слоя ДТС + ОДХ без горизонтального переполнения (390px)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, 'aeroport', 'prefecture_admin');
  const box = page.locator('#metroDts');
  await box.locator('input[data-key="metro_dts"]').check();
  await expect(box.locator('input[data-category="odh"]')).toBeVisible();
  await expect(box.locator('select[data-station]')).toBeVisible();
  await expect(box.locator('select[data-direction]')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
