import { captureLocation, distanceMeters, photoGps } from './review-location.mjs';

let maps, maps3;
function loadSdk(url, existing, ready) {
  return new Promise((resolve, reject) => {
    let script, settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) { script?.remove(); reject(error); }
      else resolve(value);
    };
    const timeout = setTimeout(() => finish(new Error('map timeout')), 15000);
    const initialize = () => Promise.resolve().then(ready).then(value => finish(null, value), finish);
    if (existing()) { initialize(); return; }
    script = document.createElement('script');
    script.src = url;
    script.async = true;
    script.onerror = () => finish(new Error('map unavailable'));
    script.onload = initialize;
    document.head.append(script);
  });
}
function loadMaps() {
  return maps ??= loadSdk('https://api-maps.yandex.ru/2.1/?apikey=6b197a0e-9109-4624-9520-954a47c26dda&lang=ru_RU',
    () => window.ymaps?.ready,
    () => new Promise((resolve, reject) => window.ymaps.ready(() => resolve(window.ymaps), reject)))
    .catch(error => { maps = null; throw error; });
}
function loadMaps3() {
  return maps3 ??= loadSdk('https://api-maps.yandex.ru/v3/?apikey=6b197a0e-9109-4624-9520-954a47c26dda&lang=ru_RU',
    () => window.ymaps3?.ready,
    async () => { await window.ymaps3.ready; return window.ymaps3; })
    .catch(error => { maps3 = null; throw error; });
}

export function mountReviewMap(panel, row) {
  const { point, heading, gps: suppliedGps } = captureLocation(row);
  let map, fallbackMap, fallbackSdk, fallbackPhotoMark, player, photoMark, line, sdk,
    gps = suppliedGps, closed = false, panoramaRun = 0, mapRun = 0;
  const by = name => panel.querySelector('[data-map="' + name + '"]');
  const mapHost = by('map'), panoHost = by('pano'), panoButton = by('open'), back = by('back');
  const status = by('status'), detail = by('detail');
  panel.hidden = false;
  by('arrow').style.transform = 'rotate(' + (heading ?? 0) + 'deg)';
  by('arrow').hidden = heading == null;
  by('bearing').textContent = heading == null ? 'Азимут не задан' : 'Направление кадра: ' + heading.toLocaleString('ru-RU') + '°';
  function updateGps() {
    detail.textContent = gps && point ? 'GPS фото: ' + gps.map(n => n.toFixed(6)).join(', ') + ' · ' + Math.round(distanceMeters(point, gps)) + ' м от точки' : 'GPS фото не указан';
    if (gps && point && fallbackMap && !fallbackPhotoMark) {
      const pin = document.createElement('span');
      pin.style.cssText = 'display:block;width:14px;height:14px;border:2px solid white;border-radius:50%;background:#c93558;transform:translate(-50%,-50%);box-shadow:0 0 0 1px #c93558';
      pin.title = 'Место съёмки по GPS фото';
      fallbackPhotoMark = new fallbackSdk.YMapMarker({ coordinates: [gps[1], gps[0]] }, pin);
      fallbackMap.addChild(fallbackPhotoMark);
      fallbackMap.addChild(new fallbackSdk.YMapFeature({ geometry: { type: 'LineString', coordinates: [[point[1], point[0]], [gps[1], gps[0]]] }, style: { stroke: [{ color: '#c93558', width: 2, dash: [4, 4] }] } }));
    }
    if (!gps || !map || !sdk || photoMark) return;
    photoMark = new sdk.Placemark(gps, { hintContent: 'Место съёмки по GPS фото' }, { preset: 'islands#redDotIcon' });
    line = new sdk.Polyline([point, gps], {}, { strokeColor: '#c93558', strokeWidth: 2, strokeStyle: 'dash' });
    map.geoObjects.add(line).add(photoMark);
    if (distanceMeters(point, gps) > 10) map.setBounds(map.geoObjects.getBounds(), { checkZoomRange: true, zoomMargin: 35 });
  }
  updateGps();
  const showMap = () => {
    panoramaRun++;
    player?.destroy();
    player = null;
    panoHost.hidden = back.hidden = true;
    mapHost.hidden = false;
    panoButton.hidden = !map;
    map?.container.fitToViewport();
  };
  back.onclick = () => { showMap(); status.textContent = ''; };
  panoButton.onclick = async () => {
    const run = ++panoramaRun;
    panoButton.disabled = true;
    status.textContent = 'Ищем ближайшую панораму…';
    try {
      const panoramas = await sdk.panorama.locate(point);
      if (closed || run !== panoramaRun) return;
      const panorama = panoramas.find(item => distanceMeters(point, item.getPosition()) <= 100);
      if (!panorama) { status.textContent = 'Панорамы в пределах 100 м нет. Оставляем карту.'; return; }
      panoHost.hidden = false;
      mapHost.hidden = true;
      back.hidden = false;
      const opened = await panorama.createPlayer(panoHost, heading == null ? {} : { direction: [heading, 0] });
      if (closed || run !== panoramaRun) { opened.destroy(); return; }
      player = opened;
      panoButton.hidden = true;
      status.textContent = 'Панорама Яндекса · ' + Math.round(distanceMeters(point, panorama.getPosition())) + ' м от точки';
    } catch {
      if (closed || run !== panoramaRun) return;
      showMap();
      status.textContent = 'Панорама недоступна. Можно сверить направление на карте.';
    } finally { if (!closed) panoButton.disabled = false; }
  };
  showMap();
  status.textContent = point ? 'Загружаем мини-карту…' : 'Координаты точки не указаны.';
  async function startMap() {
    if (!point || closed) return;
    const run = ++mapRun;
    const active = () => !closed && run === mapRun;
    status.replaceChildren();
    status.textContent = 'Загружаем мини-карту…';
    try {
      const ymaps = await loadMaps();
      if (!active()) return;
    sdk = ymaps;
    map = new sdk.Map(mapHost, { center: point, zoom: 17, controls: ['zoomControl'] }, { suppressMapOpenBlock: true });
    const icon = heading == null ? {} : {
      iconLayout: 'default#image',
      iconImageHref: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 42 42"><g transform="rotate(' + heading + ' 21 21)"><path d="M21 2 34 27 21 22 8 27Z" fill="#1662be" stroke="white" stroke-width="2"/><circle cx="21" cy="21" r="4" fill="#0c7a5a" stroke="white" stroke-width="2"/></g></svg>'),
      iconImageSize: [42, 42], iconImageOffset: [-21, -21],
    };
    const marker = new sdk.Placemark(point, { hintContent: 'Точка задания · открыть панораму' }, icon);
    marker.events.add('click', () => { if (!panoButton.disabled) panoButton.click(); });
    map.geoObjects.add(marker);
    updateGps();
    status.textContent = '';
    panoButton.hidden = false;
      return;
    } catch (error) {
      if (!active()) return;
      console.warn('Review map 2.1:', error);
      map?.destroy(); map = null; photoMark = null; line = null;
      mapHost.replaceChildren();
      panoButton.hidden = true;
      status.textContent = 'Загружаем резервную мини-карту…';
    }
    try {
      const ymaps = await loadMaps3();
      if (!active()) return;
      fallbackSdk = ymaps;
      const coords = [point[1], point[0]];
      fallbackMap = new ymaps.YMap(mapHost, { location: { center: coords, zoom: 17 } },
        [new ymaps.YMapDefaultSchemeLayer({}), new ymaps.YMapDefaultFeaturesLayer({})]);
      const pin = document.createElement('div');
      pin.style.cssText = 'width:42px;height:42px;transform:translate(-50%,-50%);cursor:default';
      pin.title = 'Точка задания';
      pin.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="42" height="42" viewBox="0 0 42 42"><g transform="rotate(' + (heading ?? 0) + ' 21 21)">' + (heading == null ? '' : '<path d="M21 2 34 27 21 22 8 27Z" fill="#1662be" stroke="white" stroke-width="2"/>') + '<circle cx="21" cy="21" r="5" fill="#0c7a5a" stroke="white" stroke-width="2"/></g></svg>';
      fallbackMap.addChild(new ymaps.YMapMarker({ coordinates: coords }, pin));
      updateGps();
      status.textContent = 'Резервная карта Яндекса. Панорама недоступна.';
    } catch (error) {
      if (!active()) return;
      console.warn('Review map 3:', error);
      fallbackMap?.destroy(); fallbackMap = null; fallbackPhotoMark = null;
      mapHost.replaceChildren();
      const retry = document.createElement('button');
      retry.type = 'button'; retry.className = 'secondary'; retry.textContent = 'Повторить загрузку';
      retry.onclick = startMap;
      const link = document.createElement('a');
      link.href = 'https://yandex.ru/maps/?pt=' + point[1] + ',' + point[0] + '&z=17&l=map';
      link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = 'Открыть место на Яндекс Картах';
      status.replaceChildren(document.createTextNode('Не удалось загрузить мини-карту. '), retry, document.createTextNode(' '), link);
    }
  }
  if (point) startMap();

  return {
    async readPhoto(blob) {
      if (closed || gps) return;
      const found = photoGps(await blob.arrayBuffer());
      if (!closed && found) { gps = found; updateGps(); }
    },
    destroy() {
      closed = true;
      mapRun++;
      showMap();
      fallbackMap?.destroy(); fallbackMap = null;
      map?.destroy();
      map = null;
      mapHost.replaceChildren();
      panoHost.replaceChildren();
      panel.hidden = true;
    },
  };
}
