import { test, expect } from '@playwright/test';

const id = '03500000-2026-4116-8116-000000000001';
const site = { point_id: id, source_id: 'QA-MOBILE', address: 'Тестовая площадка с длинным адресом, 123', district: 'Аэропорт', kind: 'dp' };

async function setup(page, review, decisionHandler, requestHandler) {
  await page.addInitScript(() => localStorage.setItem('saoPhotoToken', 'test-only'));
  await page.route('https://obhod-sao.ru/photo-api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (requestHandler && await requestHandler(route, path)) return;
    let body;
    if (path.endsWith('/auth/me')) body = { user: { role: 'prefecture_admin', displayName: 'Тест' } };
    else if (path.endsWith('/dictionaries')) body = { types: [], districts: [{ name: 'Аэропорт' }] };
    else if (path.endsWith('/decision')) {
      if (decisionHandler) return decisionHandler(route);
      return route.fulfill({ status: 503, json: { error: 'Тестовая ошибка связи' } });
    }
    else if (path.endsWith('/workflow/sites')) body = { sites: [site] };
    else if (path.includes('/workflow/sites/')) body = { photos: [], workflow: review ? { state: 'submitted' } : null };
    else body = { site, items: [] };
    return route.fulfill({ json: body });
  });
}

test('приёмка: Back во время сохранения не возвращает карточку после ответа', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });

  let startDecision;
  const decisionStarted = new Promise(resolve => { startDecision = resolve; });
  let releaseDecision;
  const decisionResponse = new Promise(resolve => { releaseDecision = resolve; });
  let queueReads = 0;
  let startReload;
  const reloadStarted = new Promise(resolve => { startReload = resolve; });
  let releaseReload;
  const reloadResponse = new Promise(resolve => { releaseReload = resolve; });
  await setup(page, true, async route => {
    startDecision();
    await decisionResponse;
    return route.fulfill({ json: { workflow: { state: 'accepted' } } });
  }, async (route, path) => {
    if (path.endsWith('/workflow/sites') && route.request().method() === 'GET' && ++queueReads > 1) {
      startReload();
      await reloadResponse;
      await route.fulfill({ json: { sites: [site] } });
      return true;
    }
    return false;
  });
  await page.goto('http://127.0.0.1:8766/dp-sp-review/');
  await page.locator('.item').click();
  await expect(page.locator('#detail h2')).toHaveText(site.address);

  await page.getByRole('button', { name: 'Принять объект' }).click();
  await decisionStarted;
  await page.goBack();
  await expect(page.locator('.queue')).toBeVisible();
  const listHistoryLength = await page.evaluate(() => history.length);

  releaseDecision();
  await reloadStarted;
  await page.goForward();
  await expect(page.locator('.queue')).toBeHidden();
  await page.goBack();
  await expect(page.locator('.queue')).toBeVisible();
  expect(await page.evaluate(() => history.length)).toBe(listHistoryLength);
  releaseReload();
  await expect(page.locator('#message')).toHaveText('Объект принят');
  await expect(page.locator('.queue')).toBeVisible();
  await expect(page.locator('body')).not.toHaveClass(/card-open/);
  expect(await page.evaluate(() => history.state?.cabinetSite ?? null)).toBeNull();
  expect(await page.evaluate(() => history.length)).toBe(listHistoryLength);
});

test('оцифровка: смена desktop/mobile сохраняет выбранный экран после Back', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await setup(page, false);
  await page.goto('http://127.0.0.1:8766/dp-sp-cabinet/');
  await page.locator('.item').click();
  await expect(page.locator('#detail h2')).toHaveText(site.address);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.queue')).toBeHidden();
  await expect(page.locator('#detail')).toBeVisible();
  await page.getByRole('button', { name: 'К списку', exact: true }).click();
  await expect(page.locator('.queue')).toBeVisible();

  await page.setViewportSize({ width: 1280, height: 844 });
  await expect(page.locator('.queue')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.queue')).toBeVisible();
  await expect(page.locator('#detail')).toBeHidden();
  expect(await page.evaluate(() => history.state?.cabinetSite ?? null)).toBeNull();
});

test('ответственный ДП/СП видит назначенный район и не открывает приёмку', async ({ page }) => {
  await setup(page, false, null, async (route, path) => {
    if (path.endsWith('/auth/me')) {
      await route.fulfill({ json: { user: { role: 'dpsp_district_editor', displayName: 'Тест', district: 'Аэропорт' } } });
      return true;
    }
    return false;
  });
  await page.goto('http://127.0.0.1:8766/dp-sp-cabinet/');
  await expect(page.locator('#userLine')).toHaveText('Тест · Аэропорт');
  await expect(page.locator('#district')).toBeHidden();
  await page.locator('.account-menu summary').click();
  await expect(page.getByRole('link', { name: 'К приёмке' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Тестовая площадка/ })).toBeVisible();

  await page.goto('http://127.0.0.1:8766/dp-sp-review/');
  await expect(page.locator('#loginMsg')).toHaveText('Приёмка доступна только администратору.');
  await expect(page.locator('#main')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Сводка по оцифровке' })).toBeHidden();
});

test('сводка новой оцифровки считает закрытые площадки и выгружает весь округ', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let snapshotReads = 0;
  await setup(page, true, null, async (route, path) => {
    if (path.endsWith('/dictionaries')) {
      await route.fulfill({ json: { types: [], districts: [
        { name: 'Аэропорт' }, { name: 'Савеловский' }, { name: 'Сокол' },
      ] } });
    } else if (path.endsWith('/workflow/sheet.json')) {
      snapshotReads++;
      await route.fulfill({ json: { generated_at: '2026-11-23T21:25:00Z', sites: [
        { point_id: '1', district: 'Аэропорт', kind: 'dp', state: 'accepted' },
        { point_id: '2', district: 'Аэропорт', kind: 'sp', state: 'submitted' },
        { point_id: '3', district: 'Савёловский', kind: 'sp', state: 'accepted' },
        { point_id: '4', district: 'Савеловский', kind: 'dp', state: 'rework' },
        { point_id: '5', district: 'Савеловский', kind: 'dp', state: 'work' },
      ], maf: [], photos: [{ point_id: '1' }, { point_id: '1' }] } });
    } else return false;
    return true;
  });
  await page.goto('http://127.0.0.1:8766/dp-sp-review/');
  await page.locator('#district').selectOption('Аэропорт');
  await page.getByRole('button', { name: 'Сводка по оцифровке' }).click();
  const dialog = page.getByRole('dialog', { name: 'Сводка по оцифровке ДП, СП и МАФ' });
  await expect(dialog.getByText('24.11.2026', { exact: false })).toBeVisible();
  const total = dialog.getByRole('row', { name: /^Итого по САО/ });
  await expect(total.getByRole('cell')).toHaveText(['5', '2', '1', '1', '1', '40 %']);
  await expect(dialog.getByRole('row', { name: /^Савеловский/ }).getByRole('cell')).toHaveText(['3', '1', '0', '1', '1', '33,33 %']);
  await expect(dialog.getByRole('row', { name: /^Сокол/ }).getByRole('cell')).toHaveText(['0', '0', '0', '0', '0', '—']);
  await dialog.getByLabel('Раздел сводки').selectOption('sp');
  await expect(total.getByRole('cell')).toHaveText(['2', '1', '1', '0', '0', '50 %']);
  const downloaded = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Скачать Excel' }).click();
  const file = await downloaded;
  expect(file.suggestedFilename()).toBe('Сводка_оцифровки_ДП_СП_МАФ_САО_2026-11-24.xlsx');
  expect(await file.failure()).toBeNull();
  await dialog.getByRole('button', { name: 'Закрыть' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: 'Сводка по оцифровке' }).click();
  await expect(total.getByRole('cell')).toHaveText(['5', '2', '1', '1', '1', '40 %']);
  expect(snapshotReads).toBe(2);
});

test('оцифровка: после ошибки загрузки фото можно дозагрузить к сохранённому МАФ', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    navigator.geolocation.watchPosition = success => {
      queueMicrotask(() => success({ coords: { latitude: 55.81, longitude: 37.54 }, timestamp: Date.now() }));
      return 1;
    };
    navigator.geolocation.clearWatch = () => {};
    Object.defineProperty(window, 'DeviceOrientationEvent', {
      configurable: true,
      value: { requestPermission: async () => 'granted' },
    });
    window.testCompassSamples = 0;
    const addListener = window.addEventListener.bind(window);
    window.addEventListener = (event, handler, options) => {
      if (event === 'deviceorientationabsolute') {
        queueMicrotask(() => {
          handler({ absolute: true, alpha: 90, beta: 90, gamma: 0 });
          window.testCompassSamples += 1;
        });
      }
      return addListener(event, handler, options);
    };
    navigator.mediaDevices.getUserMedia = async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 240;
      const ctx = canvas.getContext('2d');
      const paint = () => ctx.fillRect(0, 0, canvas.width, canvas.height);
      const stream = canvas.captureStream(10);
      paint();
      const timer = setInterval(() => {
        if (stream.getVideoTracks()[0].readyState === 'ended') clearInterval(timer);
        else paint();
      }, 100);
      return stream;
    };
  });
  const maf = { id: 'maf-created-after-photo-error', type_code: 'bench', type_label: 'Скамья', quantity: 1, condition: 'ok', photo_id: null };
  let created = false;
  let storedPhoto;
  let mafPosts = 0;
  let photoPuts = 0;
  await page.route('https://api-maps.yandex.ru/**', route => route.fulfill({
    contentType: 'text/javascript',
    body: `window.ymaps = {
      ready: resolve => resolve(),
      Map: class {
        container = { fitToViewport() {} };
        geoObjects = { add() {} };
        constructor(host, { center }) { host.textContent = center.join(', '); }
        destroy() {}
      },
      Placemark: class { events = { add() {} }; }
    };`,
  }));
  await setup(page, false, null, async (route, path) => {
    if (path.endsWith('/dictionaries')) {
      await route.fulfill({ json: { types: [{ code: 'bench', label: 'Скамья' }], districts: [{ name: 'Аэропорт' }] } });
      return true;
    }
    if (path.endsWith(`/sites/${id}/maf`) && route.request().method() === 'POST') {
      mafPosts += 1;
      created = true;
      await route.fulfill({ json: { id: maf.id } });
      return true;
    }
    if (path.endsWith(`/maf/${maf.id}/photos`) && route.request().method() === 'POST') {
      photoPuts += 1;
      expect(route.request().headers()['content-type']).toBe('image/jpeg');
      if (photoPuts === 1) {
        await route.fulfill({ status: 503, json: { error: 'Тестовая ошибка загрузки фото' } });
      } else {
        storedPhoto = route.request().postDataBuffer();
        await route.fulfill({ json: {} });
      }
      return true;
    }
    if (path.endsWith(`/maf/${maf.id}/photos/saved-photo`) && route.request().method() === 'GET') {
      await route.fulfill({ contentType: 'image/jpeg', body: storedPhoto });
      return true;
    }
    if (path.endsWith(`/object-photo-points/dpsp/sites/${id}`) && route.request().method() === 'GET') {
      await route.fulfill({ json: {
        site: { ...site, district_slug: 'aeroport', latitude: 55.8, longitude: 37.5 },
        items: created ? [{ ...maf, photo_id: storedPhoto ? 'saved-photo' : null }] : [],
      } });
      return true;
    }
    return false;
  });
  await page.goto('http://127.0.0.1:8766/dp-sp-cabinet/');
  await page.locator('.item').click();
  await expect(page.locator('#detail h2')).toHaveText(site.address);
  await expect(page.locator('.add-maf')).toHaveJSProperty('open', true);
  await expect(page.locator('.add-maf input[type=file]')).toHaveCount(1);
  await expect(page.locator('.site-map [data-map="map"]')).toHaveText('55.8, 37.5');
  await expect(page.getByRole('link', { name: 'Открыть на карте района' })).toHaveCount(0);
  await page.getByLabel('Тип МАФ').selectOption('bench');
  await page.getByRole('button', { name: 'Снять МАФ', exact: true }).click();
  await page.waitForFunction(() => window.testCompassSamples === 1);
  await page.getByRole('button', { name: 'Сделать снимок' }).click();
  await page.getByRole('button', { name: 'Добавить МАФ', exact: true }).click();

  await expect(page.locator('#message')).toContainText('МАФ сохранён, но не все фото загружены');
  const mafCard = page.locator('.maf-item').filter({ hasText: 'Скамья × 1' });
  await expect(mafCard).toBeVisible();
  await mafCard.getByRole('button', { name: 'Снять МАФ' }).click();
  await page.waitForFunction(() => window.testCompassSamples === 2);
  await page.getByRole('button', { name: 'Сделать снимок' }).click();
  await expect(page.locator('#message')).toHaveText('Фото МАФ сохранено');
  await expect(page.locator('.site-map [data-map="map"]')).toHaveText('55.81, 37.54');
  await expect(page.locator('.map-photo-location')).toHaveText('Точка съёмки по GPS. Направление кадра 270°.');
  expect(mafPosts).toBe(1);
  expect(photoPuts).toBe(2);
});

for (const review of [false, true]) {
  for (const width of [360, 390, 430, 768, 1280]) {
    test(`${review ? 'приёмка' : 'оцифровка'}: навигация и ширина ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await setup(page, review);
      await page.goto(`http://127.0.0.1:8766/${review ? 'dp-sp-review' : 'dp-sp-cabinet'}/`);
      await page.locator('.item').click();
      await expect(page.locator('#detail h2')).toHaveText(site.address);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (width <= 760) {
        await expect(page.locator('.queue')).toBeHidden();
        await page.getByRole('button', { name: 'К списку', exact: true }).click();
        await expect(page.locator('.queue')).toBeVisible();
        await page.goForward();
        await expect(page.locator('#detail')).toBeVisible();
        await expect(page.locator('.queue')).toBeHidden();
      }
      if (review) {
        const reason = page.getByRole('textbox', { name: 'Причина возврата на доработку' });
        await reason.fill('Сохранить эту причину после ошибки');
        await page.getByRole('button', { name: 'Вернуть на доработку' }).click();
        await expect(page.locator('#message')).toHaveText('Тестовая ошибка связи');
        await expect(reason).toHaveValue('Сохранить эту причину после ошибки');
      } else {
        await expect(page.locator('.add-maf')).toHaveJSProperty('open', true);
        await expect(page.getByRole('button', { name: 'Снять МАФ', exact: true })).toBeVisible();
      }
    });
  }
}

const devicePng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ioAAAAASUVORK5CYII=', 'base64');
const deviceFile = { name: 'Фото с устройства.png', mimeType: 'image/png', buffer: devicePng };

async function setupDevicePhotos(page, { failFirst = false, failAttempt = 0 } = {}) {
  const items = [
    { id: '00000000-0000-4000-8000-000000000001', type_code: 'swing', type_label: 'Качели', quantity: 1, condition: 'ok', photo_id: null },
    { id: '00000000-0000-4000-8000-000000000002', type_code: 'bench', type_label: 'Скамья', quantity: 2, condition: 'ok', photo_id: null },
  ];
  const uploads = [], creations = [], overviews = [];
  let photoAttempts = 0;
  await setup(page, false, null, async (route, path) => {
    const request = route.request();
    if (path.endsWith('/dictionaries')) {
      await route.fulfill({ json: { types: [{ code: 'swing', label: 'Качели' }, { code: 'bench', label: 'Скамья' }], districts: [{ name: 'Аэропорт' }] } });
    } else if (path.endsWith(`/object-photo-points/dpsp/sites/${id}`)) {
      await route.fulfill({ json: { site, items } });
    } else if (path.endsWith(`/sites/${id}/maf`) && request.method() === 'POST') {
      const body = request.postDataJSON();
      creations.push(body);
      const item = { ...body, id: '00000000-0000-4000-8000-000000000003', type_label: body.type_code === 'bench' ? 'Скамья' : 'Качели', photo_id: null };
      items.push(item);
      await route.fulfill({ json: { id: item.id } });
    } else if (/\/maf\/[^/]+\/photos$/.test(path) && request.method() === 'POST') {
      photoAttempts++;
      if ((failFirst && photoAttempts === 1) || photoAttempts === failAttempt) {
        await route.fulfill({ status: 503, json: { error: 'Ошибка загрузки с устройства' } });
      } else {
        const item = items.find(row => path.endsWith(`/maf/${row.id}/photos`));
        uploads.push({ item: item.id, bytes: request.postDataBuffer(), headers: request.headers() });
        item.photos ||= []; item.photos.push({id:request.headers()['idempotency-key'], photo_filename:'test.png'}); item.photo_id = item.photos[0].id;
        await route.fulfill({ json: {} });
      }
    } else if (path.endsWith(`/workflow/sites/${id}/photos`) && request.method() === 'PUT') {
      overviews.push(request.postDataBuffer());
      await route.fulfill({ json: {} });
    } else if (/\/maf\/[^/]+\/photos?/.test(path)) {
      await route.fulfill({ contentType: 'image/png', body: devicePng });
    } else return false;
    return true;
  });
  await page.goto('http://127.0.0.1:8766/dp-sp-cabinet/');
  await page.locator('.item').click();
  return { uploads, creations, overviews, attempts: () => photoAttempts };
}

for (const width of [390, 1280]) {
  test(`фото с устройства ${width}: отдельная загрузка к каждому МАФ`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    const state = await setupDevicePhotos(page);
    const swings = page.locator('.maf-item').filter({ hasText: 'Качели × 1' });
    const bench = page.locator('.maf-item').filter({ hasText: 'Скамья × 2' });
    await expect(swings.locator('input[type=file]')).toHaveCount(1);
    await expect(bench.locator('input[type=file]')).toHaveCount(1);
    expect(await bench.locator('input[type=file]').getAttribute('multiple')).not.toBeNull();
    expect(await bench.locator('input[type=file]').getAttribute('capture')).toBeNull();
    await page.screenshot({ path: testInfo.outputPath(`maf-upload-${width}.png`), fullPage: true });
    await bench.locator('input[type=file]').setInputFiles(deviceFile);
    await expect(page.locator('#message')).toHaveText('Фото МАФ сохранено');
    expect(state.uploads).toHaveLength(1);
    expect(state.uploads[0].item).toBe('00000000-0000-4000-8000-000000000002');
    expect(state.uploads[0].bytes.equals(devicePng)).toBe(true);
    expect(state.uploads[0].headers['content-type']).toBe('image/png');
    await expect(swings.locator('.placeholder')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test('фото с устройства: смена типа очищает черновик, снимок сохраняется к выбранному типу', async ({ page }) => {
  const state = await setupDevicePhotos(page);
  const form = page.locator('.add-maf');
  await form.locator('input[type=file]').setInputFiles(deviceFile);
  await expect(form.locator('.selected-photo')).toBeVisible();
  await expect(form.getByRole('button', { name: 'Добавить МАФ', exact: true })).toBeEnabled();
  await form.getByLabel('Тип МАФ').selectOption('bench');
  await expect(form.locator('.selected-photo')).toBeHidden();
  await expect(form.getByRole('button', { name: 'Добавить МАФ', exact: true })).toBeDisabled();
  await form.getByRole('button', { name: 'Снять МАФ', exact: true }).click();
  await expect(page.locator('#cameraTitle')).toHaveText('Фото МАФ · Скамья');
  await page.getByRole('button', { name: 'Отмена', exact: true }).click();
  await form.locator('input[type=file]').setInputFiles(deviceFile);
  await form.getByRole('button', { name: 'Добавить МАФ', exact: true }).click();
  await expect(page.locator('#message')).toHaveText('МАФ и фотография сохранены');
  expect(state.creations.map(row => row.type_code)).toEqual(['bench']);
  expect(state.uploads.map(row => row.item)).toEqual(['00000000-0000-4000-8000-000000000003']);
});

test('фото с устройства: после сетевой ошибки тот же файл можно загрузить повторно', async ({ page }) => {
  const state = await setupDevicePhotos(page, { failFirst: true });
  const bench = page.locator('.maf-item').filter({ hasText: 'Скамья × 2' });
  await bench.locator('input[type=file]').setInputFiles(deviceFile);
  await expect(page.locator('#message')).toHaveText('Ошибка загрузки с устройства');
  await bench.locator('input[type=file]').setInputFiles(deviceFile);
  await expect(page.locator('#message')).toHaveText('Фото МАФ сохранено');
  expect(state.attempts()).toBe(2);
  expect(state.creations).toHaveLength(0);
});

test('обзор с устройства: один файл загружается только к площадке', async ({ page }) => {
  const state = await setupDevicePhotos(page);
  await page.locator('.overview-block input[type=file]').setInputFiles(deviceFile);
  await expect(page.locator('#message')).toHaveText('Обзорное фото сохранено');
  expect(state.overviews).toHaveLength(1);
  expect(state.uploads).toHaveLength(0);
  expect(state.overviews[0].equals(devicePng)).toBe(true);
});

test('фото с устройства: неверный файл не создаёт МАФ, большой снимок уменьшается', async ({ page }) => {
  const state = await setupDevicePhotos(page);
  const form = page.locator('.add-maf');
  await form.locator('input[type=file]').setInputFiles({ name: 'wrong.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not a photo') });
  await expect(page.locator('#message')).toContainText('Выберите фото');
  await expect(form.getByRole('button', { name: 'Добавить МАФ', exact: true })).toBeDisabled();
  expect(state.creations).toHaveLength(0);
  const bench = page.locator('.maf-item').filter({ hasText: 'Скамья × 2' });
  await bench.locator('input[type=file]').setInputFiles({ ...deviceFile, buffer: Buffer.concat([devicePng, Buffer.alloc(6 * 1024 * 1024)]) });
  await expect(page.locator('#message')).toHaveText('Фото МАФ сохранено');
  expect(state.uploads[0].bytes.length).toBeLessThan(5 * 1024 * 1024);
  expect(state.uploads[0].headers['content-type']).toBe('image/jpeg');
});

test('фото с устройства: Back во время подготовки отменяет загрузку в скрытую карточку', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const decode = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = async function () {
      await decode.call(this);
      window.deviceDecodeWaiting = true;
      await new Promise(resolve => { window.releaseDeviceDecode = resolve; });
    };
  });
  const state = await setupDevicePhotos(page);
  await page.locator('.maf-item').filter({ hasText: 'Скамья × 2' }).locator('input[type=file]').setInputFiles(deviceFile);
  await page.waitForFunction(() => window.deviceDecodeWaiting);
  await page.goBack();
  await expect(page.locator('.queue')).toBeVisible();
  await page.evaluate(() => window.releaseDeviceDecode());
  await expect(page.getByRole('button', { name: /Тестовая площадка/ })).toBeEnabled();
  expect(state.uploads).toHaveLength(0);
  expect(state.creations).toHaveLength(0);
});

for(const width of [390,1280])test(`МАФ ${width}: количество ограничивает галерею, повторная загрузка добавляет снимок`,async({page},testInfo)=>{
 await page.setViewportSize({width,height:844});
 const state=await setupDevicePhotos(page);
 const form=page.locator('.add-maf');
 await form.getByLabel('Количество',{exact:true}).fill('6');
 await form.locator('input[type=file]').setInputFiles(Array.from({length:6},(_,i)=>({...deviceFile,name:`urn-${i}.png`})));
 await expect(form.locator('.selected-photo')).toHaveCount(6);
 await expect(form.locator('.photo-count')).toHaveText('Выбрано 6 из 6');
 await expect(form.getByRole('button',{name:'Загрузить с устройства',exact:true})).toBeDisabled();
 await form.getByLabel('Количество',{exact:true}).fill('5');
 await expect(form.getByRole('button',{name:'Добавить МАФ',exact:true})).toBeDisabled();
 await form.getByLabel('Количество',{exact:true}).fill('6');
 await form.getByRole('button',{name:'Добавить МАФ',exact:true}).click();
 await expect(page.locator('#message')).toHaveText('МАФ и фотографии сохранены');
 expect(state.uploads).toHaveLength(6);
 const saved=page.locator('.maf-item').filter({hasText:'Качели × 6'});
 await expect(saved.locator('img.maf-photo')).toHaveCount(6);
 await expect(saved.locator('.photo-count')).toHaveText('Загружено 6 из 6');
 await page.screenshot({path:testInfo.outputPath(`maf-six-${width}.png`),fullPage:true});
 await page.reload();await page.locator('.item').click();
 await expect(saved.locator('img.maf-photo')).toHaveCount(6);
 const bench=page.locator('.maf-item').filter({hasText:'Скамья × 2'});
 await bench.locator('input[type=file]').setInputFiles([deviceFile,{...deviceFile,name:'second.png'}]);
 await expect(bench.locator('img.maf-photo')).toHaveCount(2);
 await expect(bench.getByRole('button',{name:'Загрузить с устройства',exact:true})).toBeDisabled();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('МАФ: предел проверяется до загрузки, снимки можно добавлять по одному',async({page})=>{
 const state=await setupDevicePhotos(page);
 const bench=page.locator('.maf-item').filter({hasText:'Скамья × 2'});
 await bench.locator('input[type=file]').setInputFiles(deviceFile);
 await expect(bench.locator('.photo-count')).toHaveText('Загружено 1 из 2');
 await bench.locator('input[type=file]').setInputFiles([deviceFile,{...deviceFile,name:'extra.png'}]);
 await expect(page.locator('#message')).toContainText('Можно добавить ещё 1 фото');
 expect(state.uploads).toHaveLength(1);
 await bench.locator('input[type=file]').setInputFiles({...deviceFile,name:'second.png'});
 await expect(bench.locator('img.maf-photo')).toHaveCount(2);
 expect(state.uploads).toHaveLength(2);
});

test('приёмка МАФ: все фотографии записи видны без удвоения количества',async({page})=>{
 await setup(page,true,null,async(route,path)=>{
  if(path.endsWith(`/object-photo-points/dpsp/sites/${id}`)){
   await route.fulfill({json:{site,items:[{id:'maf-review',type_label:'Урна',quantity:6,condition:'ok',photos:Array.from({length:6},(_,i)=>({id:'photo-'+i,photo_filename:'Урна '+(i+1)}))}]}});return true;
  }
  if(path.includes('/maf/maf-review/photos/')){await route.fulfill({contentType:'image/png',body:devicePng});return true;}return false;
 });
 await page.goto('http://127.0.0.1:8766/dp-sp-review/');await page.locator('.item').click();
 await expect(page.locator('.maf-item')).toHaveCount(1);
 await expect(page.locator('.maf-item img.maf-photo')).toHaveCount(6);
 await expect(page.locator('.maf-item .photo-count')).toHaveText('Загружено 6 из 6');
 await expect(page.locator('.maf-item input[type=file]')).toHaveCount(0);
 await page.locator('.maf-item img.maf-photo').last().click();
 await expect(page.locator('#viewer')).toBeVisible();
});


test('МАФ: сбой второго снимка сохраняет первый, повтор не создаёт новую запись',async({page})=>{
 const state=await setupDevicePhotos(page,{failAttempt:2});
 const form=page.locator('.add-maf');await form.getByLabel('Количество',{exact:true}).fill('3');
 await form.locator('input[type=file]').setInputFiles(Array.from({length:3},(_,i)=>({...deviceFile,name:`photo-${i}.png`})));
 await form.getByRole('button',{name:'Добавить МАФ',exact:true}).click();
 await expect(page.locator('#message')).toContainText('Сохранено 1 из 3 фото');
 const saved=page.locator('.maf-item').filter({hasText:'Качели × 3'});
 await expect(saved.locator('img.maf-photo')).toHaveCount(1);
 await expect(saved.getByRole('button',{name:'Загрузить с устройства',exact:true})).toBeEnabled();
 await saved.locator('input[type=file]').setInputFiles([1,2].map(i=>({...deviceFile,name:`photo-${i}.png`})));
 await expect(saved.locator('img.maf-photo')).toHaveCount(3);
 expect(state.creations).toHaveLength(1);expect(state.uploads).toHaveLength(3);
});
