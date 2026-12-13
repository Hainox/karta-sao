import { test, expect } from '@playwright/test';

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
  update() {}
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

test('ДТС — выбор станции, проверка маршрута и сброс слоя при выходе', async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await open(page, 'aeroport', 'prefecture_admin');
  const box = page.locator('#metroDts');
  const toggle = box.getByRole('checkbox');
  await expect(toggle).toBeEnabled();
  await expect(toggle).not.toBeChecked();
  const total = Number(await box.locator('.count').textContent());
  await toggle.check();
  await box.getByRole('combobox').selectOption({ label: 'Аэропорт' });
  expect(Number(await box.locator('.count').textContent())).toBeLessThan(total);
  await page.evaluate(() => window.metroFeatures.values().next().value.onClick());
  const card = box.locator('[data-card]');
  await expect(card).toContainText('ДТС · ');
  await card.getByRole('button', { name: /метро «Аэропорт»/ }).first().click();
  await expect(page.locator('.metro-dts-pin')).toHaveCount(1);
  expect(await page.evaluate(() => metroFeatures.get('metro-dts-route').geometry.coordinates.length)).toBeGreaterThan(1);
  await box.getByRole('combobox').selectOption('');
  await expect(page.locator('.metro-dts-pin')).toHaveCount(0);
  await expect(card).toBeHidden();
  await expect(box.locator('.count')).toHaveText(String(total));
  await page.locator('#shootLogin').click();
  await expect(box).toBeHidden();
  expect(await page.evaluate(() => metroFeatures.size)).toBe(0);
  expect(errors).toEqual([]);
});

test('Для района и гостя слой не запрашивается', async ({ page }) => {
  const requests = [];
  page.on('request', r => { if (r.url().includes('/metro-dts/')) requests.push(r.url()); });
  await open(page, 'aeroport', 'district_editor');
  await expect(page.locator('#metroDts')).toBeHidden();
  await page.locator('#shootLogin').click();
  await expect(page.locator('#metroDts')).toBeHidden();
  expect(requests).toEqual([]);
});

test('Обрыв загрузки отличается от пустого района, загрузку можно повторить', async ({ page }) => {
  await page.route('**/metro-dts/molzhaninovskiy.geojson', route => route.fulfill({ status: 503 }), { times: 1 });
  await open(page, 'molzhaninovskiy', 'prefecture_admin');
  const box = page.locator('#metroDts');
  await expect(box.locator('.count')).toHaveText('—');
  await box.getByText('Не удалось загрузить. Повторить').click();
  await expect(box.locator('.count')).toHaveText('0');
  await box.getByRole('checkbox').check();
  await expect(box).toContainText('подходов ДТС к метро не найдено');
  expect(await page.evaluate(() => metroFeatures.size)).toBe(0);
});
