import { test, expect } from '@playwright/test';

const DISTRICT_URL = 'http://127.0.0.1:8766/districts/voykovskiy.html';
const REVIEW_URL = 'http://127.0.0.1:8766/districts/review.html#idn-signs';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

const idnItem = {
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
  odhId: '794680693',
  odhName: 'Проезд от Ленинградского ш. до д. 23Б',
  status: 'Утвержден',
  areaMskM2: 10.39,
  lengthM: 19.99,
  hasPair100m: false,
  pairStatus: 'ИДН без знака 1.17 (> 100 м)',
  geomCheck: 'Вне полигона САО (ближайший: Войковский)',
  asuUrl: 'https://reestr-ogh.mos.ru/ogh/98264855100009',
  slots: [{ id: 'idn-sign:idn_982648551', status: 'empty', photoId: null, comment: '' }],
};

const signItem = {
  id: 'sign_1318901392',
  kind: 'sign_1_17',
  asuId: '1318901392',
  district: 'Войковский',
  sourceDistrict: 'Войковский',
  nearestDistrict: 'Войковский',
  outsideBoundary: false,
  balanceHolder: 'АвД САО',
  holderGroup: 'АвД САО',
  balanceMismatch: true,
  label: 'Знак 1.17 · Тестовый проезд',
  subtype: 'Знак 1.17 (на жёлтом фоне)',
  color: '#EAB308',
  stroke: '#854D0E',
  coordinates: [37.493, 55.825],
  geometry: null,
  odhId: '100',
  odhName: 'Тестовый проезд',
  status: 'Утвержден',
  installType: 'Стойка',
  heightM: 3.5,
  yellowBg: true,
  hasPair100m: true,
  nearestPairId: '982648551',
  nearestPairM: 15.2,
  pairStatus: 'Знак 1.17 с ИДН (≤ 100 м)',
  geomCheck: 'ОК',
  asuUrl: 'https://evil.example.test/xss',
  slots: [{ id: 'idn-sign:sign_1318901392', status: 'empty', photoId: null, comment: '' }],
};

const mapsStub = `
  class Marker {
    constructor(props, element) {
      this.holder = document.createElement('div');
      this.holder.className = 'fake-map-marker';
      const [lng, lat] = props.coordinates || [37.4925, 55.8246];
      const left = 200 + (lng - 37.4924) * 200000;
      const top = 200 - (lat - 55.8250) * 200000;
      this.holder.style.cssText = 'position:absolute;left:' + left + 'px;top:' + top + 'px';
      this.holder.append(element);
      this.update(props);
    }
    update(props) { this.holder.style.zIndex = props.zIndex || 0; }
  }
  class Feature {
    constructor(props) { this.props = props; }
  }
  class Listener extends Feature {}
  class StubMap {
    constructor(element) { this.element = element; this.zoom = 14; this.features = []; }
    addChild(child) {
      if (child.holder) this.element.append(child.holder);
      if (child instanceof Feature && !(child instanceof Listener)) this.features.push(child);
    }
    removeChild(child) {
      child.holder?.remove();
      this.features = this.features.filter(f => f !== child);
    }
    getContainer() { return this.element; }
    update() {}
  }
  window.ymaps3 = {
    ready: Promise.resolve(),
    YMap: StubMap,
    YMapMarker: Marker,
    YMapFeature: Feature,
    YMapListener: Listener,
    YMapDefaultSchemeLayer: Feature,
    YMapDefaultFeaturesLayer: Feature,
  };
`;

async function setupDistrict(page, user) {
  const idnRequests = [];
  const state = {
    items: [structuredClone(idnItem), structuredClone(signItem)],
  };
  if (user) {
    await page.addInitScript((sessionUser) => {
      sessionStorage.setItem('sao-photo-token', 'test-token');
      sessionStorage.setItem('sao-photo-user', JSON.stringify(sessionUser));
    }, user);
  }
  await page.route('https://api-maps.yandex.ru/**', (route) => route.fulfill({ contentType: 'application/javascript', body: mapsStub }));
  await page.route('https://obhod-sao.ru/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();
    if (!path.includes('/object-photo-points/idn-signs')) {
      return route.fulfill({ json: { points: [] } });
    }
    idnRequests.push(`${method} ${path}`);
    if (path.endsWith('/idn-signs')) {
      return route.fulfill({ json: { district: 'Войковский', points: state.items } });
    }
    if (method === 'PUT' && path.endsWith('/photo')) {
      const frameId = decodeURIComponent(path.split('/frames/')[1].split('/photo')[0]);
      const item = state.items.find((p) => p.slots[0].id === frameId);
      Object.assign(item.slots[0], { status: 'pending', photoId: '11111111-1111-4111-8111-111111111111', comment: '' });
      return route.fulfill({ status: 201, json: { photo: { id: item.slots[0].photoId, status: 'pending' } } });
    }
    if (method === 'GET' && path.includes('/photos/')) {
      return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
    }
    if (method === 'POST' && path.endsWith('/review')) {
      const body = req.postDataJSON();
      const frameId = decodeURIComponent(path.split('/frames/')[1].split('/photos/')[0]);
      const item = state.items.find((p) => p.slots[0].id === frameId);
      item.slots[0].status = body.decision === 'rejected' ? 'rework' : 'accepted';
      item.slots[0].comment = body.comment || '';
      return route.fulfill({ json: { photo: { id: item.slots[0].photoId, status: item.slots[0].status } } });
    }
    if (method === 'POST' && path.endsWith('/archive')) {
      const frameId = decodeURIComponent(path.split('/frames/')[1].split('/photos/')[0]);
      const item = state.items.find((p) => p.slots[0].id === frameId);
      Object.assign(item.slots[0], { status: 'empty', photoId: null, comment: '' });
      return route.fulfill({ json: { status: 'empty', archivedCount: 1 } });
    }
    return route.fulfill({ status: 404, json: { error: 'unexpected route' } });
  });
  await page.goto(DISTRICT_URL);
  return { idnRequests };
}

test('гость и чужой район не видят слой ИДН и знаков 1.17 и не дергают его API', async ({ page }) => {
  const guest = await setupDistrict(page, null);
  await expect(page.locator('#idnSignsDigitizationLayer')).toBeHidden();
  expect(guest.idnRequests).toEqual([]);

  const districtCtx = await setupDistrict(page, { role: 'district_editor', district: 'Сокол' });
  await expect(page.locator('#idnSignsDigitizationLayer')).toBeHidden();
  expect(districtCtx.idnRequests).toEqual([]);
});

test('ИДН своего района доступны для загрузки без приёмки и выгрузки', async ({ page }) => {
  await setupDistrict(page, { role: 'district_editor', district: 'Войковский' });
  const layer = page.locator('#idnSignsDigitizationLayer');
  await layer.getByRole('checkbox', { name: /Оцифровка ИДН/ }).check();
  await expect(layer.getByText('Скачать GeoJSON')).toBeHidden();
  await expect(layer.getByLabel('Балансодержатель')).toBeHidden();
  await page.locator('.idn-dot-marker').click();
  const card = page.locator('#card');
  await card.locator('input[type="file"]').setInputFiles({ name: 'bump.png', mimeType: 'image/png', buffer: PNG });
  await expect(card.locator('.slot-pill')).toHaveText('На проверке');
  await expect(card.getByRole('button', { name: /Принять фото|Отклонить|Убрать фото/ })).toHaveCount(0);
});

test('префектура включает слой, фильтрует, проверяет ссылки, грузит/принимает/снимает фото и очищает слой при выходе', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await setupDistrict(page, { role: 'prefecture_admin', email: 'pref@example.test' });

  const layer = page.locator('#idnSignsDigitizationLayer');
  await expect(layer).toBeVisible();
  await layer.getByRole('checkbox', { name: /Оцифровка ИДН и знаков 1\.17/ }).check();

  await expect(layer).toContainText('Показано: 2 (ИДН: 1, знаков: 1)');
  await expect(page.locator('.idn-dot-marker')).toHaveCount(1);
  await expect(page.locator('.idn-sign-marker')).toHaveCount(1);

  // Фильтр по раскраске и балансодержателю
  await layer.getByLabel('Раскраска').selectOption('pair');
  await expect(layer.locator('.idn-legend')).toContainText('Без пары > 100 м');
  await layer.getByLabel('Балансодержатель').selectOption('mismatch');
  await expect(layer).toContainText('Показано: 2');
  await layer.getByLabel('Балансодержатель').selectOption('');

  // Карточка ИДН вне границ: заголовок ИДН (не Тротуар), безопасная ссылка АСУ ОДС, загрузка, поворот, принятие и архивация
  await page.locator('.idn-dot-marker').click();
  const card = page.locator('#card');
  await expect(page.locator('.pin-kind')).toHaveText('ИДН');
  await expect(card).toContainText('Вне границ САО → Войковский');
  await expect(card.getByRole('link', { name: /АСУ ОДС/ })).toHaveAttribute('href', 'https://reestr-ogh.mos.ru/ogh/98264855100009');

  await card.locator('input[type="file"]').setInputFiles({ name: 'bump.png', mimeType: 'image/png', buffer: PNG });
  await expect(card.locator('.slot-pill')).toHaveText('На проверке');
  await expect(card.locator('.idn-photo-tools')).toBeVisible();
  await card.getByRole('button', { name: '↷ Вправо' }).click();
  await card.getByRole('button', { name: 'Принять фото' }).click();
  await expect(card.locator('.slot-pill')).toHaveText('Принято');
  await card.getByRole('button', { name: 'Убрать фото…' }).click();
  await card.getByRole('button', { name: 'Снять фото' }).click();
  await expect(card.locator('.slot-pill')).toHaveText('Нет фото');

  // Карточка знака: заголовок «Знак 1.17», небезопасный URL не рендерится, кнопка «Открыть пару →» переводит на ИДН
  await page.locator('.idn-sign-marker').click();
  await expect(page.locator('.pin-kind')).toHaveText('Знак 1.17');
  await expect(card).toContainText('Расхождение баланса (АвД САО)');
  await expect(card.getByRole('link', { name: /АСУ ОДС/ })).toHaveCount(0);
  await card.getByRole('button', { name: 'Открыть пару →' }).click();
  await expect(page.locator('.pin-kind')).toHaveText('ИДН');
  await expect(page.locator('#pinTitle')).toContainText('982648551');

  // Выход очищает слой и маркеры
  await page.locator('#shootLogin').click();
  await expect(layer).toBeHidden();
  await expect(page.locator('.idn-sign-marker')).toHaveCount(0);
  await expect(page.locator('.idn-dot-marker')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('кабинет приёмки открывает вкладку ИДН и знаки 1.17 с очередью и метаданными', async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem('odh-map-api-token-v1', 'test-token');
    sessionStorage.setItem('odh-map-api-user-v1', JSON.stringify({ role: 'prefecture_admin', email: 'pref@example.test' }));
  });
  await page.route('http://127.0.0.1:8789/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/idn-signs/district/queue')) {
      return route.fulfill({
        json: {
          counts: { total: 2, pending: 1, rework: 0, accepted: 0, empty: 1 },
          pending: [{
            point_id: 'idn-sign:idn_982648551',
            source_point_id: 'idn_982648551',
            object_id: '982648551',
            label: 'ИДН · Проезд от Ленинградского ш. до д. 23Б',
            district: 'Войковский',
            kind: 'idn',
            subtype: 'ИДН (Резина)',
            balance_holder: 'Жилищник Войковский',
            outside_boundary: true,
            balance_mismatch: false,
            geom_check: 'Вне полигона САО (ближайший: Войковский)',
            longitude: 37.4924853,
            latitude: 55.8246163,
            photo_id: '11111111-1111-4111-8111-111111111111',
            status: 'pending',
            uploaded_at: '2026-12-25T10:00:00Z',
            photo_filename: 'idn.png',
          }],
          rework: [],
          accepted: [],
          empty: [],
        },
      });
    }
    if (path.includes('/preview')) return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
    return route.fulfill({ json: { reasons: [] } });
  });
  await page.goto(REVIEW_URL);
  await expect(page.getByRole('tab', { name: 'ИДН и знаки 1.17' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#kindFilterBox')).toBeVisible();
  await expect(page.locator('#kindFilter option[value="idn"]')).toHaveText('Только ИДН');
  await expect(page.locator('#kindFilter option[value="sign_1_17"]')).toHaveText('Только знаки 1.17');
  await expect(page.locator('#list')).toContainText('вне границ САО');
  await page.locator('#list .object-row').first().click();
  await expect(page.locator('#objectTitle')).toContainText('ИДН · Проезд от Ленинградского ш. до д. 23Б (ID 982648551)');
  await expect(page.locator('#objectMapLink')).toHaveAttribute('href', 'voykovskiy.html?idnSign=idn_982648551');
});
