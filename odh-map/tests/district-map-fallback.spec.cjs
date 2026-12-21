const { test, expect } = require('@playwright/test');
const origin = 'http://127.0.0.1:8766';
const style = 'https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json?key=fixture';
const cors = { 'access-control-allow-origin': '*' };
test.use({ launchOptions: { args: ['--enable-webgl','--use-angle=swiftshader','--enable-unsafe-swiftshader'] } });
for (const mode of ['local','auto','carto','style-down','tiles-down']) {
  test('district map fallback: '+mode, async ({ page }) => {
    await page.setViewportSize(mode === 'carto' ? {width:390,height:844} : {width:1280,height:850});
    const errors = [], tiles = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('https://api-maps.yandex.ru/**', r => r.abort());
    await page.route('https://obhod-sao.ru/**', r => r.fulfill({ json:{points:[],objects:[],sites:[],districts:[]}, headers:cors }));
    await page.route('**/basemap/carto.json', r => ['local','auto'].includes(mode) ? r.fulfill({status:404}) : r.fulfill({json:{styleUrl:style}}));
    await page.route('https://basemaps.cartocdn.com/**', r => {
      const u = new URL(r.request().url());
      if (!u.pathname.endsWith('style.json')) {
        tiles.push(u.searchParams.get('key'));
        return r.fulfill({status:403,headers:cors});
      }
      if (mode === 'style-down') return r.fulfill({status:403,headers:cors});
      const sources = mode === 'tiles-down' ? {carto:{type:'raster',tiles:['https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png'],tileSize:256,attribution:'CARTO / OpenStreetMap'}} : {};
      const layers = mode === 'tiles-down' ? [{id:'carto',type:'raster',source:'carto'}] : [{id:'carto-fixture',type:'background',paint:{'background-color':'#eecccc'}}];
      return r.fulfill({json:{version:8,sources,layers},headers:cors});
    });
    const suffix = mode === 'local' ? '?map=local' : mode === 'auto' ? '' : '?map=fallback';
    await page.goto(origin+'/districts/aeroport.html'+suffix,{waitUntil:'domcontentloaded'});
    await expect(page.locator('.maplibregl-canvas')).toBeVisible();
    await expect(page.locator('#status')).toContainText(/6\s978/);
    if (mode === 'tiles-down') {
      await expect.poll(() => tiles.length).toBeGreaterThanOrEqual(3);
      expect(tiles.every(k=>k==='fixture')).toBeTruthy();
    }
    await expect.poll(() => page.evaluate(() => window.saoMapBasemap)).toBe(mode === 'carto' ? 'carto' : 'local');
    await expect.poll(() => page.evaluate(() => window.saoMapStyle)).toBe(mode === 'carto' ? 'voyager' : 'local');
    expect(errors).toEqual([]);
  });
}


for (const width of [390,1280]) {
  test('fallback stair photo lifecycle: '+width, async ({page}) => {
    await page.setViewportSize({width,height:844});
    const user={role:'district_editor',district:'\u0410\u044d\u0440\u043e\u043f\u043e\u0440\u0442'};
    const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jM1kAAAAASUVORK5CYII=','base64');
    const writes=[],errors=[];
    page.on('pageerror', e=>errors.push(e.message));
    await page.addInitScript(user=>{
      sessionStorage.setItem('sao-photo-user',JSON.stringify(user));
      sessionStorage.setItem('sao-photo-token','fixture');
    },user);
    await page.route('https://obhod-sao.ru/**',r=>{
      const p=new URL(r.request().url()).pathname;
      if(p.endsWith('/stairs/district'))return r.fulfill({json:{points:[{id:'TEST-STAIR',sourceId:'TEST-STAIR',district:user.district,coordinates:[37.54,55.8],street:'Fixture address',parent:'Fixture parent',balance:'fixture',slots:[{id:'STAIR-FRAME',status:'rework',photoId:'old-photo',comment:'fixture comment'}]}]},headers:cors});
      if(p.includes('/stairs/district/frames/STAIR-FRAME/photos/'))return r.fulfill({body:png,contentType:'image/png',headers:cors});
      if(p.endsWith('/stairs/district/frames/STAIR-FRAME/photo')&&r.request().method()==='PUT'){writes.push(p);return r.fulfill({status:201,json:{photo:{id:'new-photo',status:'pending'}},headers:cors});}
      if(p.endsWith('/auth/me'))return r.fulfill({json:{user},headers:cors});
      return r.fulfill({json:{points:[],objects:[],sites:[],districts:[]},headers:cors});
    });
    await page.goto(origin+'/districts/aeroport.html?map=local&stairPoint=TEST-STAIR',{waitUntil:'domcontentloaded'});
    await expect(page.locator('#map .stair-shoot .shoot-dot')).toBeVisible();
    await expect(page.locator('#card img')).toBeVisible();
    await expect(page.locator('#card')).toContainText('Fixture address');
    await page.locator('#card input[type=file]').setInputFiles({name:'fixture.png',mimeType:'image/png',buffer:png});
    await expect(page.locator('#map .stair-shoot')).toHaveAttribute('data-photo-state','pending');
    expect(writes).toHaveLength(1);
    expect(errors).toEqual([]);
  });
}

test('fallback MapLibre renders metro-dts + odh lines, cards, routes, and cleans up on Escape/logout', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('https://api-maps.yandex.ru/**', r => r.abort());
  await page.route('https://obhod-sao.ru/**', r => r.fulfill({ json: { points: [], objects: [], sites: [], districts: [], features: [] }, headers: cors }));
  await page.route('**/basemap/carto.json', r => r.fulfill({ status: 404 }));
  await page.addInitScript(() => {
    sessionStorage.setItem('sao-photo-user', JSON.stringify({ role: 'prefecture_admin', district: 'Аэропорт' }));
    sessionStorage.setItem('sao-photo-token', 'fixture');
    window.__capturedFallbackMaps = [];
    let apiValue;
    Object.defineProperty(window, 'saoMapApi', {
      configurable: true,
      get() { return apiValue; },
      set(v) {
        if (v?.YMap && !v.__wrapped) {
          const OrigYMap = v.YMap;
          v.YMap = class extends OrigYMap {
            constructor(...args) {
              super(...args);
              window.__capturedFallbackMaps.push(this);
            }
          };
          v.__wrapped = true;
        }
        apiValue = v;
      },
    });
  });
  await page.goto(origin + '/districts/aeroport.html?map=local', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
  await expect(page.locator('#status')).toContainText('Загружено объектов');

  const box = page.locator('#metroDts');
  const master = box.locator('input[data-key="metro_dts"]');
  const card = box.locator('[data-card]');
  await expect(master).toBeEnabled();
  await master.check();
  await box.locator('select[data-station]').selectOption({ label: 'Динамо' });
  await expect(box.locator('[data-count="odh"]')).not.toHaveText('0');

  // Включаем полигональный слой «Дворовые территории» после metro-dts: sao-metro и sao-line должны остаться выше.
  const yardsCheckbox = page.locator('#layerControls input[data-key="yards"]');
  if (await yardsCheckbox.count()) await yardsCheckbox.check();

  // Ждём отрисовки отдельного источника полигонов sao-metro и проверяем порядок слоёв.
  await expect.poll(async () => page.evaluate(() => {
    const m = window.__capturedFallbackMaps?.[0];
    if (!m?.impl) return null;
    const layers = m.impl.getStyle().layers.map(l => l.id);
    const src = m.impl.getSource('sao-metro');
    const count = src?._data?.features?.length || 0;
    return {
      ok: layers.indexOf('sao-line') > layers.indexOf('sao-metro-line')
        && layers.indexOf('sao-metro-line') > layers.indexOf('sao-metro-fill')
        && layers.indexOf('sao-metro-fill') > layers.indexOf('sao-polygon-line')
        && layers.indexOf('sao-polygon-line') > layers.indexOf('sao-fill'),
      count,
    };
  })).toEqual(expect.objectContaining({ ok: true }));

  const metroCount = await page.evaluate(() => window.__capturedFallbackMaps[0].impl.getSource('sao-metro')._data.features.length);
  expect(metroCount).toBeGreaterThan(0);

  // Наводим карту на край первого полигона sao-metro и кликаем со смещением +2px (проверка ±6px hit-box).
  const screenPt = await page.evaluate(() => {
    const m = window.__capturedFallbackMaps[0];
    const feat = m.impl.getSource('sao-metro')._data.features[0];
    const ring = feat.geometry.type === 'MultiPolygon' ? feat.geometry.coordinates[0][0] : feat.geometry.coordinates[0];
    const target = ring[0];
    m.impl.jumpTo({ center: target, zoom: 17 });
    return new Promise(resolve => {
      m.impl.once('idle', () => {
        const pt = m.impl.project(target);
        const rect = m.impl.getCanvas().getBoundingClientRect();
        resolve({ x: rect.left + pt.x + 2, y: rect.top + pt.y + 2 });
      });
    });
  });
  await page.mouse.click(screenPt.x, screenPt.y);
  await expect(card).toBeVisible();
  await expect(card).toContainText('Тротуар ОДХ · ');
  await card.getByRole('button', { name: /метро «Динамо»/ }).first().click();
  await expect(page.locator('.metro-dts-pin')).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => window.__capturedFallbackMaps[0].impl.getSource('sao-lines')._data.features.length)).toBeGreaterThan(0);

  // Escape закрывает карточку и метку маршрута.
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
  await expect(page.locator('.metro-dts-pin')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__capturedFallbackMaps[0].impl.getSource('sao-lines')._data.features.length)).toBe(0);

  // Выход скрывает слой и очищает sao-metro и sao-lines.
  await page.locator('#shootLogin').click();
  await expect(box).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.__capturedFallbackMaps[0].impl.getSource('sao-metro')._data.features.length)).toBe(0);
  await expect.poll(() => page.evaluate(() => window.__capturedFallbackMaps[0].impl.getSource('sao-lines')._data.features.length)).toBe(0);
  expect(errors).toEqual([]);
});
