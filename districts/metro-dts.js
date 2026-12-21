'use strict';
// Геометрия связей с метро рассчитана заранее (ДТС + парковые дорожки + тротуары ОДХ).
// Отображаются исходные полигоны АСУ ОДС из открытых районных слоёв «Тропинки» и «Тротуары».
window.initMetroDts = function ({ map, slug, district, paths, sidewalks, renderLayerTotal, isPicking }) {
  const COLOR = { dts: '#c2185b', parks: '#2e7d32', odh: '#00838f', route: '#1557c0' };
  const WALK_LIMIT_M = 1000;
  const root = document.getElementById('metroDts');
  const toggle = root.querySelector('input[data-key="metro_dts"]');
  const total = root.querySelector('label > .count');
  const panel = root.querySelector('[data-panel]');
  const subToggles = {
    dts: root.querySelector('input[data-category="dts"]'),
    parks: root.querySelector('input[data-category="parks"]'),
    odh: root.querySelector('input[data-category="odh"]'),
  };
  const subCounts = {
    dts: root.querySelector('[data-count="dts"]'),
    parks: root.querySelector('[data-count="parks"]'),
    odh: root.querySelector('[data-count="odh"]'),
  };
  const stationSelect = root.querySelector('select[data-station]');
  const directionSelect = root.querySelector('select[data-direction]');
  const filterLabels = [...root.querySelectorAll('.metro-dts-filter')];
  const note = root.querySelector('[data-note]');
  const card = root.querySelector('[data-card]');
  const retry = root.querySelector('[data-retry], button');
  const api = window.saoMapApi || window.ymaps3;
  const lines = [];
  const preview = [];
  let datasets = null;
  let request = null;
  let active = null;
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

  function addLine(items, id, coordinates, color, width, opacity, onClick, zIndex = 60) {
    const child = new api.YMapFeature({
      id,
      geometry: { type: 'LineString', coordinates },
      style: {
        stroke: [{ color, width, opacity }],
        zIndex,
        interactive: !!onClick,
        cursor: onClick ? 'pointer' : 'default',
      },
      onClick,
    });
    map.addChild(child);
    items.push(child);
  }

  function addPolygon(items, id, geometry, color, fillOpacity, strokeWidth, strokeOpacity, zIndex, onClick) {
    const child = new api.YMapFeature({
      id,
      geometry,
      style: {
        fill: color,
        fillOpacity,
        stroke: [{ color, width: strokeWidth, opacity: strokeOpacity }],
        zIndex,
        interactive: !!onClick,
        cursor: onClick ? 'pointer' : 'default',
      },
      onClick,
    });
    map.addChild(child);
    items.push(child);
  }

  function buildPolygonMap(list) {
    const index = new Map();
    if (!Array.isArray(list)) return index;
    for (const item of list) {
      const id = item?.properties?.id;
      const type = item?.geometry?.type;
      if (id != null && (type === 'Polygon' || type === 'MultiPolygon')) {
        index.set(String(id), item);
      }
    }
    return index;
  }

  function formatMeters(meters) {
    if (!Number.isFinite(meters) || meters <= 0) return null;
    return meters.toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' м';
  }

  function formatOrigins(count) {
    const n = Math.abs(Math.trunc(Number(count) || 0));
    const mod100 = n % 100;
    const mod10 = n % 10;
    let noun = 'входов в здания';
    if (mod100 < 11 || mod100 > 14) {
      if (mod10 === 1) noun = 'вход в здание';
      else if (mod10 >= 2 && mod10 <= 4) noun = 'входа в здания';
    }
    return n.toLocaleString('ru-RU') + ' ' + noun;
  }

  function formatOriginsSummary(properties, links) {
    if (links.length === 1 && Number.isFinite(Number(links[0].origins)) && Number(links[0].origins) > 0) {
      return formatOrigins(links[0].origins);
    }
    if (links.length < properties.links.length) {
      return formatOrigins(properties.origins) + ' (всего по участку)';
    }
    return formatOrigins(properties.origins);
  }

  function formatDirections(links) {
    const dirs = new Set(links.map(link => link.direction));
    if (dirs.has('to') && dirs.has('from')) return 'К метро и от метро';
    if (dirs.has('to')) return 'Только к метро';
    if (dirs.has('from')) return 'Только от метро';
    return null;
  }

  function formatGatesSummary(links) {
    const byStation = new Map();
    for (const link of links) {
      let set = byStation.get(link.station);
      if (!set) { set = new Set(); byStation.set(link.station, set); }
      const label = (link.direction === 'to' ? 'вход' : 'выход') + (link.number ? ' ' + link.number : '');
      set.add(label);
    }
    return [...byStation.entries()]
      .sort((a, b) => a[0].localeCompare(b[0], 'ru'))
      .map(([station, gates]) => station + ': ' + [...gates].sort((a, b) => a.localeCompare(b, 'ru', { numeric: true })).join(', '))
      .join('; ');
  }

  function showRoute(button, link) {
    clear(preview);
    if (active) active.setAttribute('aria-pressed', 'false');
    if (active === button) { active = null; return; }
    active = button;
    active.setAttribute('aria-pressed', 'true');
    const route = link.route;
    addLine(preview, 'metro-dts-route', route, COLOR.route, 4, 0.96);
    const pin = document.createElement('span');
    pin.className = 'metro-dts-pin';
    pin.textContent = 'М' + (link.number ? ' · ' + link.number : '');
    pin.title = link.station;
    const marker = new api.YMapMarker({ coordinates: route.at(-1) }, pin);
    map.addChild(marker);
    preview.push(marker);
    const x = route.map(p => p[0]), y = route.map(p => p[1]);
    const minX = Math.min(...x), maxX = Math.max(...x);
    const minY = Math.min(...y), maxY = Math.max(...y);
    // Запас по краям, чтобы метка входа метро не обрезалась у границы экрана.
    const padX = Math.max((maxX - minX) * 0.18, 0.0005);
    const padY = Math.max((maxY - minY) * 0.18, 0.0003);
    const bounds = [[minX - padX, minY - padY], [maxX + padX, maxY + padY]];
    map.update({
      location: { bounds, duration: 300 },
      duration: 300,
    });
    if (window.matchMedia?.('(max-width: 820px)')?.matches) {
      document.getElementById('map')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function appendFacts(parent, rows) {
    const dl = document.createElement('dl');
    dl.className = 'metro-dts-facts';
    for (const [label, value] of rows) {
      if (value == null || value === '') continue;
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.textContent = String(value);
      dl.append(dt, dd);
    }
    parent.append(dl);
  }

  function showCard(kind, feature, links, branchIndices) {
    if (isPicking?.()) return false;
    clearSelection();
    const objectCard = document.getElementById('objectCard');
    if (objectCard) objectCard.className = 'card';
    const p = feature.properties;
    const stationsList = [...new Set(links.map(link => link.station))]
      .sort((a, b) => a.localeCompare(b, 'ru'))
      .join(', ');
    const directions = formatDirections(links);
    const originsText = formatOriginsSummary(p, links);
    const title = document.createElement('strong');

    if (kind === 'odh') {
      const sw = (!p.objectType || !p.address)
        ? sidewalks?.()?.find(f => String(f.properties.id) === p.sidewalkId)?.properties
        : null;
      const allShown = branchIndices.length === feature.geometry.coordinates.length;
      const subsetLength = Array.isArray(p.branchLengths)
        ? branchIndices.reduce((sum, i) => sum + (Number(p.branchLengths[i]) || 0), 0)
        : Number(p.lengthM);
      const lengthM = allShown && Number.isFinite(Number(p.lengthM))
        ? Number(p.lengthM)
        : Math.min(Number(p.lengthM) || Infinity, subsetLength);
      title.textContent = 'Тротуар ОДХ · ' + p.sidewalkId;
      card.append(title);
      appendFacts(card, [
        ['Тип объекта', p.objectType || sw?.object_type_name],
        ['ID тротуара', p.sidewalkId],
        ['ID связанного ОДХ', p.odhId],
        ['Адрес', p.address || sw?.parent_object_name],
        ['Район', district],
        ['Станции метро', stationsList],
        ['Входы и выходы', formatGatesSummary(links)],
        ['Направления', directions],
        ['Расчётная востребованность', originsText],
        ['Длина участка', formatMeters(lengthM)],
      ]);
    } else if (kind === 'parks') {
      const srcLayer = p.sourceLayer === 'sidewalks' ? sidewalks : paths;
      const srcProps = !p.address
        ? srcLayer?.()?.find(f => String(f.properties.id) === p.pathId)?.properties
        : null;
      const allShown = branchIndices.length === feature.geometry.coordinates.length;
      const subsetLength = Array.isArray(p.branchLengths)
        ? branchIndices.reduce((sum, i) => sum + (Number(p.branchLengths[i]) || 0), 0)
        : Number(p.lengthM);
      const lengthM = allShown && Number.isFinite(Number(p.lengthM))
        ? Number(p.lengthM)
        : Math.min(Number(p.lengthM) || Infinity, subsetLength);
      const isSidewalk = p.objectType === 'Тротуар';
      title.textContent = (isSidewalk ? 'Парковый тротуар' : 'Парковая дорожка') + ' · ' + p.pathId;
      card.append(title);
      appendFacts(card, [
        ['Тип объекта', isSidewalk ? 'Парковый тротуар (АСУ ОДС)' : 'Парковая дорожка (АСУ ОДС)'],
        ['ID объекта', p.pathId],
        ['Парк / территория', p.address || srcProps?.parent_object_name],
        ['Район', district],
        ['Станции метро', stationsList],
        ['Входы и выходы', formatGatesSummary(links)],
        ['Направления', directions],
        ['Расчётная востребованность', originsText],
        ['Длина участка', formatMeters(lengthM)],
      ]);
    } else {
      const address = p.address || paths?.()?.find(f => String(f.properties.id) === p.pathId)?.properties.parent_object_name;
      title.textContent = 'ДТС · ' + p.pathId;
      card.append(title);
      appendFacts(card, [
        ['Тип объекта', 'Дворовая дорожка (ДТС)'],
        ['ID дорожки', p.pathId],
        ['Адрес', address],
        ['Район', district],
        ['Станции метро', stationsList],
        ['Входы и выходы', formatGatesSummary(links)],
        ['Направления', directions],
        ['Расчётная востребованность', originsText],
      ]);
    }

    const hint = document.createElement('div');
    hint.textContent = kind === 'odh'
      ? 'Выберите пример маршрута через этот тротуар'
      : kind === 'parks'
        ? 'Выберите пример маршрута через эту парковую дорожку'
        : 'Выберите пример маршрута через эту дорожку';
    card.append(hint);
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
    card.setAttribute('role', 'region');
    card.setAttribute('aria-label', 'Сведения об участке');
    card.tabIndex = -1;
    const section = card.closest('details');
    if (section) section.open = true;
    card.hidden = false;
    card.focus({ preventScroll: true });
    card.scrollIntoView({ block: 'center' });
  }

  function filterLinks(links) {
    const station = stationSelect.value;
    const direction = directionSelect.value;
    return links.filter(link => (!station || link.station === station) && (!direction || link.direction === direction));
  }

  function draw() {
    clearSelection();
    clear(lines);
    const on = visible && toggle.checked && !!datasets;
    toggle.closest('label').classList.toggle('off', !on);
    panel.hidden = !on;
    if (!on) {
      stationSelect.value = '';
      directionSelect.value = '';
    }
    renderLayerTotal();
    if (!datasets) return;
    if (!on) {
      const dtsLen = datasets.dts.features.length;
      const parksLen = datasets.parks.features.length;
      const odhLen = datasets.odh.features.length;
      total.textContent = dtsLen + parksLen + odhLen;
      subCounts.dts.textContent = dtsLen;
      if (subCounts.parks) subCounts.parks.textContent = parksLen;
      subCounts.odh.textContent = odhLen;
      return;
    }

    let drawnTotal = 0;
    const dtsPolys = buildPolygonMap(paths?.());
    const odhPolys = buildPolygonMap(sidewalks?.());
    const Z_INDEX = { odh: 40, parks: 45, dts: 50 };
    // Сначала рисуем полигоны тротуаров ОДХ, затем парковых дорожек, затем дворовых ДТС.
    for (const kind of ['odh', 'parks', 'dts']) {
      const hasKind = datasets[kind].features.length > 0;
      const subToggle = subToggles[kind];
      if (subToggle) subToggle.disabled = !hasKind;
      const enabled = hasKind && (!subToggle || subToggle.checked);
      subToggle?.closest('label')?.classList.toggle('off', !enabled);
      const idField = kind === 'odh' ? 'sidewalkId' : 'pathId';
      let matched = 0;
      for (const feature of datasets[kind].features) {
        const p = feature.properties;
        const links = filterLinks(p.links);
        if (!links.length) continue;
        matched++;
        if (!enabled) continue;
        drawnTotal++;
        const indices = [...new Set(links.flatMap(link => link.lines))];
        const originsForWidth = links.length === 1 && Number(links[0].origins) > 0
          ? Number(links[0].origins)
          : p.origins;
        const logDemand = Math.log2(originsForWidth);
        const onClick = () => showCard(kind, feature, links, indices);
        const polyMap = kind === 'odh'
          ? odhPolys
          : kind === 'parks'
            ? (p.sourceLayer === 'sidewalks' ? odhPolys : dtsPolys)
            : dtsPolys;
        const source = polyMap.get(String(p[idField]));
        const zIndex = Z_INDEX[kind];
        if (source) {
          const baseFill = kind === 'odh' ? 0.36 : kind === 'parks' ? 0.42 : 0.44;
          const fillOpacity = Number((baseFill + Math.min(0.28, logDemand * 0.055)).toFixed(3));
          const strokeWidth = Number((kind === 'odh'
            ? 1.8 + Math.min(2.8, logDemand * 0.55)
            : 2.0 + Math.min(3.0, logDemand * 0.6)).toFixed(2));
          const strokeOpacity = kind === 'odh' ? 0.92 : 0.96;
          addPolygon(lines, feature.id, source.geometry, COLOR[kind],
            fillOpacity, strokeWidth, strokeOpacity, zIndex, onClick);
        } else {
          const width = 4 + Math.min(5, logDemand);
          const opacity = kind === 'odh' ? 0.92 : 0.94;
          for (const i of indices) {
            addLine(lines, feature.id + '-' + i, feature.geometry.coordinates[i],
              COLOR[kind], width, opacity, onClick, zIndex);
          }
        }
      }
      if (subCounts[kind]) subCounts[kind].textContent = matched;
    }
    total.textContent = drawnTotal;
  }

  function validateDataset(result, idField) {
    if (result.limitM !== WALK_LIMIT_M || result.district !== district
        || result.type !== 'FeatureCollection' || !Array.isArray(result.features)
        || result.features.some(f => f.geometry?.type !== 'MultiLineString'
          || !f.properties?.[idField]
          || !(Number.isFinite(Number(f.properties?.origins)) && Number(f.properties.origins) > 0)
          || !f.properties?.links?.length
          || f.properties.links.some(link =>
            !link.station || (link.direction !== 'to' && link.direction !== 'from')
            || !link.route?.length || !link.lines?.length
            || link.lines.some(i => !f.geometry.coordinates[i]?.length)))) {
      throw new Error('Неверные данные подходов к метро');
    }
    return result;
  }

  async function fetchJson(url, signal) {
    const response = await fetch(url, { cache: 'no-cache', signal });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return response.json();
  }

  async function load() {
    if (request || datasets || !visible) return;
    const controller = new AbortController();
    request = controller;
    retry.hidden = true;
    total.textContent = '…';
    toggle.disabled = true;
    try {
      const [dtsRaw, parksRaw, odhRaw] = await Promise.all([
        fetchJson('metro-dts/' + slug + '.geojson', controller.signal),
        fetchJson('metro-parks/' + slug + '.geojson', controller.signal),
        fetchJson('metro-odh/' + slug + '.geojson', controller.signal),
      ]);
      if (request !== controller) return;
      const dts = validateDataset(dtsRaw, 'pathId');
      const parks = validateDataset(parksRaw, 'pathId');
      const odh = validateDataset(odhRaw, 'sidewalkId');
      const stations = new Set([
        ...dts.features.flatMap(f => f.properties.links.map(link => link.station)),
        ...parks.features.flatMap(f => f.properties.links.map(link => link.station)),
        ...odh.features.flatMap(f => f.properties.links.map(link => link.station)),
      ]);
      stationSelect.replaceChildren(new Option('Все станции', ''));
      for (const name of [...stations].sort((a, b) => a.localeCompare(b, 'ru'))) {
        stationSelect.add(new Option(name, name));
      }
      for (const el of filterLabels) el.hidden = !stations.size;
      const distance = dts.limitM.toLocaleString('ru-RU') + ' м';
      note.textContent = stations.size
        ? 'До ' + distance + ' пешком от подъезда до метро или обратно. Подсвечены полигоны дворовых, парковых дорожек и тротуаров ОДХ АСУ ОДС: чем насыщеннее заливка и толще контур, тем больше подъездов связано с участком. Нажмите на участок, чтобы увидеть маршрут.'
        : 'В пределах ' + distance + ' по пешеходной сети подходов ДТС, парковых дорожек и тротуаров ОДХ к метро не найдено.';
      datasets = { dts, parks, odh };
      subToggles.dts.checked = dts.features.length > 0;
      subToggles.dts.disabled = !dts.features.length;
      if (subToggles.parks) {
        subToggles.parks.checked = parks.features.length > 0;
        subToggles.parks.disabled = !parks.features.length;
      }
      subToggles.odh.checked = odh.features.length > 0;
      subToggles.odh.disabled = !odh.features.length;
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
  subToggles.dts.addEventListener('change', draw);
  subToggles.parks?.addEventListener('change', draw);
  subToggles.odh.addEventListener('change', draw);
  stationSelect.addEventListener('change', draw);
  directionSelect.addEventListener('change', draw);
  return {
    clearSelection,
    setVisible(value) {
      visible = Boolean(value);
      root.hidden = !visible;
      if (visible) {
        load();
        renderLayerTotal();
      } else {
        request?.abort();
        request = null;
        toggle.checked = false;
        subToggles.dts.checked = !datasets || datasets.dts.features.length > 0;
        if (subToggles.parks) subToggles.parks.checked = !datasets || datasets.parks.features.length > 0;
        subToggles.odh.checked = !datasets || datasets.odh.features.length > 0;
        draw();
      }
    },
  };
};
