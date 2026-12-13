'use strict';
// Геометрия связей с метро рассчитана заранее. Контуры и адреса — из открытого слоя «Тропинки».
window.initMetroDts = function ({ map, slug, district, paths, renderLayerTotal }) {
  const root = document.getElementById('metroDts');
  const toggle = root.querySelector('input');
  const total = root.querySelector('.count');
  const panel = root.querySelector('[data-panel]');
  const note = root.querySelector('[data-note]');
  const select = root.querySelector('select');
  const card = root.querySelector('[data-card]');
  const retry = root.querySelector('button');
  const api = window.saoMapApi || window.ymaps3;
  const lines = [];
  const preview = [];
  let data;
  let request;
  let active;
  let visible = false;

  function clear(items) {
    for (const child of items.splice(0)) map.removeChild(child);
  }

  function clearSelection() {
    clear(preview);
    active = null;
    card.replaceChildren();
    card.hidden = true;
  }

  function addLine(items, id, coordinates, color, width, onClick) {
    const child = new api.YMapFeature({
      id, geometry: { type: 'LineString', coordinates },
      style: { stroke: [{ color, width, opacity: 0.94 }], interactive: !!onClick,
        cursor: onClick ? 'pointer' : 'default' },
      onClick,
    });
    map.addChild(child);
    items.push(child);
  }

  function showRoute(button, link) {
    clear(preview);
    if (active) active.setAttribute('aria-pressed', 'false');
    if (active === button) { active = null; return; }
    active = button;
    active.setAttribute('aria-pressed', 'true');
    const route = link.route;
    addLine(preview, 'metro-dts-route', route, '#1557c0', 4);
    const pin = document.createElement('span');
    pin.className = 'metro-dts-pin';
    pin.textContent = 'М' + (link.number ? ' · ' + link.number : '');
    pin.title = link.station;
    const marker = new api.YMapMarker({ coordinates: route.at(-1) }, pin);
    map.addChild(marker);
    preview.push(marker);
    const x = route.map(p => p[0]), y = route.map(p => p[1]);
    map.update({ location: { bounds: [[Math.min(...x), Math.min(...y)], [Math.max(...x), Math.max(...y)]] },
      duration: 300 });
  }

  function showCard(feature, links) {
    clearSelection();
    const p = feature.properties;
    const title = document.createElement('strong');
    title.textContent = 'ДТС · ' + p.pathId;
    const address = document.createElement('div');
    address.textContent = paths()?.find(f => String(f.properties.id) === p.pathId)?.properties.parent_object_name || district;
    const volume = document.createElement('div');
    volume.textContent = 'Входов в здания по всем станциям — ' + p.origins;
    const hint = document.createElement('div');
    hint.textContent = 'Выберите пример маршрута через эту дорожку';
    card.append(title, address, volume, hint);
    for (const link of links) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'hud-btn';
      button.setAttribute('aria-pressed', 'false');
      const direction = link.direction === 'to' ? 'К метро' : 'От метро';
      const gate = link.direction === 'to' ? 'вход' : 'выход';
      button.textContent = direction + ' «' + link.station + '»' + (link.number ? ', ' + gate + ' ' + link.number : '');
      button.addEventListener('click', () => showRoute(button, link));
      card.append(button);
    }
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'hud-btn';
    close.textContent = 'Закрыть';
    close.addEventListener('click', clearSelection);
    card.append(close);
    card.hidden = false;
    card.scrollIntoView({ block: 'center' });
  }

  function draw() {
    clearSelection();
    clear(lines);
    const on = visible && toggle.checked && !!data;
    toggle.closest('label').classList.toggle('off', !on);
    panel.hidden = !on;
    if (!on) select.value = '';
    renderLayerTotal();
    if (!data) return;
    if (!on) { total.textContent = data.features.length; return; }
    let count = 0;
    for (const feature of data.features) {
      const p = feature.properties;
      const links = p.links.filter(link => !select.value || link.station === select.value);
      if (!links.length) continue;
      count++;
      for (const i of new Set(links.flatMap(link => link.lines))) {
        addLine(lines, feature.id + '-' + i, feature.geometry.coordinates[i],
          '#c2185b', 4 + Math.min(5, Math.log2(p.origins)), () => showCard(feature, links));
      }
    }
    total.textContent = count;
  }

  async function load() {
    if (request || data || !visible) return;
    const controller = new AbortController();
    request = controller;
    retry.hidden = true;
    total.textContent = '…';
    toggle.disabled = true;
    try {
      const response = await fetch('metro-dts/' + slug + '.geojson', { cache: 'no-store', signal: controller.signal });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const result = await response.json();
      if (request !== controller) return;
      if (result.district !== district || result.type !== 'FeatureCollection' || !Array.isArray(result.features)
          || result.features.some(f => f.geometry?.type !== 'MultiLineString'
            || !f.properties?.links?.length || f.properties.links.some(link =>
              !link.station || !link.route?.length || !link.lines?.length
              || link.lines.some(i => !f.geometry.coordinates[i]?.length)))) {
        throw new Error('Неверные данные подходов к метро');
      }
      const stations = new Set(result.features.flatMap(f => f.properties.links.map(link => link.station)));
      select.replaceChildren(new Option('Все станции', ''));
      for (const name of [...stations].sort((a, b) => a.localeCompare(b, 'ru'))) select.add(new Option(name, name));
      select.hidden = !stations.size;
      const distance = (result.limitM / 1000).toLocaleString('ru-RU') + ' км';
      note.textContent = stations.size
        ? 'Пешком до ' + distance + '. Толщина линии показывает число входов в здания, откуда путь к метро проходит здесь. Нажмите на дорожку для проверки.'
        : 'В пределах ' + distance + ' по пешеходной сети подходов ДТС к метро не найдено.';
      data = result;
      toggle.disabled = false;
      draw();
    } catch (error) {
      if (request !== controller || controller.signal.aborted) return;
      total.textContent = '—';
      retry.hidden = false;
      retry.title = error.message;
    } finally {
      if (request === controller) request = null;
    }
  }

  retry.addEventListener('click', load);
  toggle.addEventListener('change', draw);
  select.addEventListener('change', draw);
  return {
    setVisible(value) {
      visible = Boolean(value);
      root.hidden = !visible;
      if (visible) load();
      else {
        request?.abort();
        request = null;
        toggle.checked = false;
        draw();
      }
      renderLayerTotal();
    },
  };
};
