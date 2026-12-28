// Закрытый слой «Оцифровка ИДН и знаков 1.17» на всех 16 картах районов САО.
// Для исполнителей API выдаёт только объекты их ГБУ.
// Данные не публикуются в GitHub Pages: загружаются через защищённый API фотослужбы.
// Формат: 1 объект = 1 фотослот без азимута (по образцу «Оцифровки Лестниц»).
window.initIdnSignsLayer = function ({
  container, map, card, district, apiRequest, centerSelection, popover, getUser, preparePointPhoto, editor, isPicking,
}) {
  const BASE = '/object-photo-points/idn-signs';
  const LAYER_TITLE = 'Оцифровка ИДН и знаков 1.17';
  const OVERVIEW_MAX_ZOOM = 18;
  const SEARCH_DEBOUNCE_MS = 150;
  const ALLOWED_ASU_PREFIX = 'https://reestr-ogh.mos.ru/';

  const STATUS_LABELS = {
    empty: 'Нет фото',
    pending: 'На проверке',
    accepted: 'Принято',
    rework: 'На доработке',
  };
  const STATUS_COLORS = {
    empty: '#64748b',
    pending: '#2a6fdb',
    accepted: '#0c7a5a',
    rework: '#d7193f',
  };
  const HOLDER_COLORS = { gbu: '#0c7a5a', avd: '#7c3aed' };
  const PAIR_COLORS = { paired: '#059669', unpaired: '#dc2626' };
  const MATERIAL_COLORS = {
    'Пластик': '#E63946',
    'Резина': '#EA580C',
    'Металл': '#0891B2',
    'Асфальт / АБП': '#9333EA',
    'Не указан': '#DB2777',
  };
  const SIGN_COLORS = {
    'Знак 1.17 (обычный)': '#1D4ED8',
    'Знак 1.17 (на жёлтом фоне)': '#EAB308',
    'Знак 1.17 (ТПУ)': '#0284C7',
  };

  const node = (tag, text, className) => {
    const el = document.createElement(tag);
    if (text != null && text !== '') el.textContent = text;
    if (className) el.className = className;
    return el;
  };
  const svgEl = (tag, attrs) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs || {})) el.setAttribute(key, String(value));
    return el;
  };
  const button = (text, onClick, className) => {
    const el = node('button', text, className);
    el.type = 'button';
    el.addEventListener('click', onClick);
    return el;
  };
  const isPrefecture = () => getUser?.()?.role === 'prefecture_admin';
  const canView = () => {
    const user = getUser?.();
    return isPrefecture() || (user?.role === 'district_editor' && user.district === district);
  };
  let visibleUser = '';
  const safeAsuUrl = (value) => (typeof value === 'string' && value.startsWith(ALLOWED_ASU_PREFIX) ? value : '');
  const formatNum = (value, digits = 2) => (typeof value === 'number' && Number.isFinite(value)
    ? value.toLocaleString('ru-RU', { maximumFractionDigits: digits })
    : '');
  const formatWhen = (value) => (value
    ? new Date(value).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    : '');
  const formatCoords = (coords) => (Array.isArray(coords) && coords.length === 2 && coords.every(Number.isFinite)
    ? `${coords[1].toFixed(6)}, ${coords[0].toFixed(6)}`
    : '');
  const yandexLink = (coords) => `https://yandex.ru/maps/?pt=${encodeURIComponent(`${coords[0]},${coords[1]}`)}&z=18&l=map`;

  const root = node('div');
  root.id = 'idnSignsDigitizationLayer';
  root.hidden = true;

  const mainRow = node('label', '', 'layer-row off');
  const mainToggle = node('input');
  mainToggle.type = 'checkbox';
  const mainSwatch = node('span', '', 'swatch');
  mainSwatch.style.background = 'linear-gradient(135deg, #1D4ED8 0 50%, #E63946 50% 100%)';
  const mainCount = node('span', '—', 'count');
  mainRow.append(mainToggle, mainSwatch, node('span', LAYER_TITLE, 'label'), mainCount);

  const controls = node('div', '', 'idn-controls');
  controls.hidden = true;

  function makeBumpIconSvg(stripeColor, borderColor = '#ffffff') {
    // Фирменная иконка физического ИДН: полосатый профиль «лежачего полицейского»
    // с тёмным основанием и контрастными наклонными полосами цвета материала/режима.
    const svg = svgEl('svg', { viewBox: '0 0 28 16', 'aria-hidden': 'true' });
    svg.append(svgEl('rect', {
      x: '1.2', y: '2.2', width: '25.6', height: '11.6', rx: '5.8',
      fill: '#1e293b', stroke: borderColor, 'stroke-width': '1.6',
    }));
    // Наклонные световозвращающие полосы ИДН
    svg.append(svgEl('polygon', { points: '5.5,3.5 9.6,3.5 7.4,12.5 3.6,12.5', fill: stripeColor }));
    svg.append(svgEl('polygon', { points: '12.6,3.5 16.8,3.5 14.6,12.5 10.4,12.5', fill: stripeColor }));
    svg.append(svgEl('polygon', { points: '19.8,3.5 23.8,3.5 22.0,12.5 17.6,12.5', fill: stripeColor }));
    // Блик сверху — даёт объём выпуклой неровности
    svg.append(svgEl('path', {
      d: 'M6 4.4 H22', stroke: '#ffffff', 'stroke-opacity': '0.32', 'stroke-width': '1', 'stroke-linecap': 'round',
    }));
    return svg;
  }

  function makeSign117Svg({ borderColor, shieldColor = null, accentRing = null }) {
    // Дорожный знак ГОСТ 1.17 «Искусственная неровность»:
    // красный треугольник на белом фоне с чёрным силуэтом бугра (+ жёлтый/ТПУ щит при наличии) и стойка.
    const svg = svgEl('svg', { viewBox: '0 0 28 28', 'aria-hidden': 'true' });
    // Стойка знака
    svg.append(svgEl('rect', { x: '12.7', y: '21.5', width: '2.6', height: '5.2', rx: '1', fill: '#334155', stroke: '#ffffff', 'stroke-width': '0.7' }));
    if (shieldColor) {
      svg.append(svgEl('rect', {
        x: '2.2', y: '1.4', width: '23.6', height: '21.4', rx: '3.4',
        fill: shieldColor, stroke: accentRing || '#1e293b', 'stroke-width': '1.3',
      }));
    }
    svg.append(svgEl('polygon', {
      points: '14,3.1 24.4,21.2 3.6,21.2',
      fill: '#ffffff',
      stroke: borderColor,
      'stroke-width': '2.6',
      'stroke-linejoin': 'round',
    }));
    // Силуэт искусственной неровности по ГОСТ 1.17 (дорожная линия + выпуклый бугор)
    svg.append(svgEl('path', {
      d: 'M7.7 18.6 H10.2 C11.4 18.6 12.1 14.3 14 14.3 C15.9 14.3 16.6 18.6 17.8 18.6 H20.3 V19.6 H7.7 Z',
      fill: '#0f172a',
    }));
    return svg;
  }

  const subs = node('div', '', 'idn-subs');
  const idnRow = node('label', '', 'layer-row');
  const idnToggle = node('input');
  idnToggle.type = 'checkbox';
  idnToggle.checked = true;
  const idnSwatch = node('span', '', 'idn-swatch-idn');
  idnSwatch.append(makeBumpIconSvg('#E63946', '#1e293b'));
  const idnCount = node('span', '0', 'count');
  idnRow.append(idnToggle, idnSwatch, node('span', 'ИДН (контуры и значки)', 'label'), idnCount);

  const signRow = node('label', '', 'layer-row');
  const signToggle = node('input');
  signToggle.type = 'checkbox';
  signToggle.checked = true;
  const signSwatch = node('span', '', 'idn-swatch-tri');
  signSwatch.append(makeSign117Svg({ borderColor: '#DC2626' }));
  const signCount = node('span', '0', 'count');
  signRow.append(signToggle, signSwatch, node('span', 'Знаки 1.17 (ГОСТ)', 'label'), signCount);
  subs.append(idnRow, signRow);

  const filterGrid = node('div', '', 'idn-filter-grid');
  function makeSelect(labelText, options, ariaLabel) {
    const label = node('label', labelText, 'idn-filter');
    const select = node('select');
    select.setAttribute('aria-label', ariaLabel || labelText);
    for (const [value, text] of options) select.append(new Option(text, value));
    label.append(select);
    filterGrid.append(label);
    return select;
  }

  const colorSelect = makeSelect('Раскраска', [
    ['type', 'Тип и материал'],
    ['status', 'Статус фото'],
    ['holder', 'Балансодержатель'],
    ['pair', 'Сверка пар ≤ 100 м'],
  ]);
  const holderSelect = makeSelect('Балансодержатель', [
    ['', 'Все'],
    ['gbu', 'ГБУ Жилищник'],
    ['avd', 'АвД САО'],
    ['mismatch', 'Расхождения с границей'],
  ]);
  const pairSelect = makeSelect('Парность ≤ 100 м', [
    ['', 'Все'],
    ['paired', 'С парой ≤ 100 м'],
    ['unpaired', 'Без пары > 100 м'],
  ]);
  const statusSelect = makeSelect('Статус фото', [
    ['', 'Все'],
    ['empty', 'Нет фото'],
    ['pending', 'На проверке'],
    ['accepted', 'Принято'],
    ['rework', 'На доработке'],
  ]);
  const subtypeSelect = makeSelect('Подтип / материал', [['', 'Все']]);

  const searchLabel = node('label', 'Поиск', 'idn-filter');
  const searchInput = node('input');
  searchInput.type = 'search';
  searchInput.placeholder = 'ID АСУ, название ОДХ или примечание';
  searchInput.setAttribute('aria-label', 'Поиск ИДН и знаков 1.17');
  searchLabel.append(searchInput);
  filterGrid.append(searchLabel);

  const summary = node('div', '', 'idn-summary');
  const legend = node('div', '', 'idn-legend');
  const hint = node('div', 'Один объект — один фотослот. Выберите ИДН или знак на карте.', 'shoot-hint');
  hint.setAttribute('role', 'status');

  const actionsRow = node('div', '', 'idn-actions');
  const exportBtn = button('Скачать GeoJSON', () => exportFilteredGeoJson(), 'hud-btn');
  const reloadBtn = button('Обновить', () => void load(), 'hud-btn');
  actionsRow.append(exportBtn, reloadBtn);

  const listBox = node('details', '', 'shoot-list-box idn-list-box');
  const listSummary = node('summary', 'Список объектов');
  const listRows = node('div', '', 'shoot-list');
  listBox.append(listSummary, listRows);

  controls.append(subs, filterGrid, summary, legend, actionsRow, hint, listBox);
  root.append(mainRow, controls);
  container.after(root);

  let points = [];
  const visuals = new Map();
  const photoAngles = new Map();
  let zoomListener = null;
  let searchTimer = null;
  let currentZoom = Number(map.zoom) || 13;
  let overviewShown = currentZoom < OVERVIEW_MAX_ZOOM;
  let request = null;
  let active = null;
  let selectedId = null;
  let linkTarget = new URLSearchParams(location.search).get('idnSign');

  const api = () => window.saoMapApi || window.ymaps3;
  const slotOf = (point) => point.slots[0];
  const photoStatusOf = (point) => slotOf(point).status || 'empty';
  const framePath = (point) => `${BASE}/district/frames/${encodeURIComponent(slotOf(point).id)}`;
  const isAvd = (point) => point.holderGroup === 'АвД САО' || point.balanceHolder === 'АвД САО';

  function colorFor(point) {
    const scheme = colorSelect.value;
    if (scheme === 'status') {
      const s = photoStatusOf(point);
      return { fill: STATUS_COLORS[s] || STATUS_COLORS.empty, stroke: '#0f172a' };
    }
    if (scheme === 'holder') {
      return { fill: isAvd(point) ? HOLDER_COLORS.avd : HOLDER_COLORS.gbu, stroke: '#0f172a' };
    }
    if (scheme === 'pair') {
      return { fill: point.hasPair100m ? PAIR_COLORS.paired : PAIR_COLORS.unpaired, stroke: '#0f172a' };
    }
    const status = photoStatusOf(point);
    const stroke = status === 'empty' ? (point.stroke || '#0f172a') : (STATUS_COLORS[status] || '#0f172a');
    if (point.kind === 'idn') {
      return { fill: MATERIAL_COLORS[point.material] || point.color || '#E63946', stroke };
    }
    return { fill: SIGN_COLORS[point.subtype] || point.color || '#1D4ED8', stroke };
  }

  function matchesFilters(point) {
    if (point.kind === 'idn' && !idnToggle.checked) return false;
    if (point.kind === 'sign_1_17' && !signToggle.checked) return false;
    const holder = holderSelect.value;
    if (holder === 'gbu' && isAvd(point)) return false;
    if (holder === 'avd' && !isAvd(point)) return false;
    if (holder === 'mismatch' && !point.balanceMismatch && !point.outsideBoundary) return false;
    const pair = pairSelect.value;
    if (pair === 'paired' && !point.hasPair100m) return false;
    if (pair === 'unpaired' && point.hasPair100m) return false;
    const status = statusSelect.value;
    if (status && photoStatusOf(point) !== status) return false;
    const subtype = subtypeSelect.value;
    if (subtype && point.subtype !== subtype) return false;
    const q = searchInput.value.trim().toLocaleLowerCase('ru-RU').replaceAll('ё', 'е');
    if (q) {
      const haystack = [point.id, point.asuId, point.odhName, point.odhId, point.balanceHolder, point.note, point.subtype, point.material]
        .filter(Boolean).join(' ').toLocaleLowerCase('ru-RU').replaceAll('ё', 'е');
      if (!haystack.includes(q)) return false;
    }
    return true;
  }

  function filteredPoints() {
    return points.filter(matchesFilters);
  }

  function updateSubtypeOptions() {
    const prev = subtypeSelect.value;
    const counts = new Map();
    for (const p of points) {
      const key = p.subtype || (p.kind === 'idn' ? 'ИДН' : 'Знак 1.17');
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const entries = [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0], 'ru'));
    subtypeSelect.replaceChildren(new Option('Все', ''), ...entries.map(([key, n]) => new Option(`${key} (${n})`, key)));
    if (counts.has(prev)) subtypeSelect.value = prev;
  }

  function renderLegend(visiblePoints) {
    legend.replaceChildren();
    const scheme = colorSelect.value;
    const items = scheme === 'status' ? [
      ['Нет фото', STATUS_COLORS.empty, false],
      ['На проверке', STATUS_COLORS.pending, false],
      ['Принято', STATUS_COLORS.accepted, false],
      ['На доработке', STATUS_COLORS.rework, false],
    ] : scheme === 'holder' ? [
      ['ГБУ Жилищник', HOLDER_COLORS.gbu, false],
      ['АвД САО', HOLDER_COLORS.avd, false],
    ] : scheme === 'pair' ? [
      ['Есть пара ≤ 100 м', PAIR_COLORS.paired, false],
      ['Без пары > 100 м', PAIR_COLORS.unpaired, false],
    ] : [
      ['Знак обычный', SIGN_COLORS['Знак 1.17 (обычный)'], true],
      ['Знак жёлтый', SIGN_COLORS['Знак 1.17 (на жёлтом фоне)'], true],
      ['Знак ТПУ', SIGN_COLORS['Знак 1.17 (ТПУ)'], true],
      ['ИДН пластик', MATERIAL_COLORS['Пластик'], false],
      ['ИДН резина', MATERIAL_COLORS['Резина'], false],
      ['ИДН металл', MATERIAL_COLORS['Металл'], false],
      ['ИДН асфальт', MATERIAL_COLORS['Асфальт / АБП'], false],
      ['ИДН без материала', MATERIAL_COLORS['Не указан'], false],
    ];
    for (const [text, color, isTri] of items) {
      const chip = node('span', '', 'idn-legend-item');
      const dot = node('span', '', 'idn-legend-dot' + (isTri ? ' triangle' : ''));
      dot.style.background = color;
      chip.append(dot, node('span', text));
      legend.append(chip);
    }
    if (!visiblePoints.length && points.length) {
      legend.append(node('span', 'По выбранным фильтрам ничего не найдено.'));
    }
  }

  function removeChildSafe(child) {
    if (!child) return;
    try { map.removeChild(child); } catch (_) { /* уже снят */ }
  }

  function clearMapObjects() {
    for (const v of visuals.values()) {
      removeChildSafe(v.polyFeature);
      removeChildSafe(v.dotMarker);
      removeChildSafe(v.signMarker);
    }
    visuals.clear();
  }

  function detachZoomListener() {
    if (zoomListener) {
      removeChildSafe(zoomListener);
      zoomListener = null;
    }
  }

  function makeStatusPip(status) {
    if (!status || status === 'empty') return null;
    const pip = node('span', '', 'idn-status-pip');
    pip.style.background = STATUS_COLORS[status] || STATUS_COLORS.empty;
    pip.title = STATUS_LABELS[status] || status;
    return pip;
  }

  function buildSignVisual(point) {
    const { fill, stroke } = colorFor(point);
    const status = photoStatusOf(point);
    const el = node('button', '', 'idn-sign-marker' + (point.id === selectedId ? ' is-selected' : ''));
    el.type = 'button';
    el.dataset.idnSignId = point.id;
    el.dataset.photoState = status;
    const label = `${point.subtype || 'Знак 1.17'} · ID ${point.asuId} · ${point.odhName || district} · ${STATUS_LABELS[status]}`;
    el.title = label;
    el.setAttribute('aria-label', label);

    const isTypeScheme = colorSelect.value === 'type';
    const isYellowShield = point.yellowBg || point.subtype === 'Знак 1.17 (на жёлтом фоне)';
    const isTpuShield = point.subtype === 'Знак 1.17 (ТПУ)';
    const borderColor = isTypeScheme ? '#DC2626' : fill;
    const shieldColor = isTypeScheme
      ? (isYellowShield ? '#FACC15' : isTpuShield ? '#38BDF8' : null)
      : (isYellowShield ? '#FEF08A' : null);
    const accentRing = status !== 'empty' ? STATUS_COLORS[status] : stroke;
    el.append(makeSign117Svg({ borderColor, shieldColor, accentRing }));

    const pip = makeStatusPip(status);
    if (pip) el.append(pip);
    el.addEventListener('click', (event) => {
      event.stopPropagation();
      openCard(point);
    });
    return { marker: new (api().YMapMarker)({ coordinates: point.coordinates, zIndex: point.id === selectedId ? 58 : 48 }, el), el };
  }

  function buildIdnDotVisual(point) {
    const { fill } = colorFor(point);
    const status = photoStatusOf(point);
    const el = node('button', '', 'idn-dot-marker' + (point.id === selectedId ? ' is-selected' : ''));
    el.type = 'button';
    el.dataset.idnSignId = point.id;
    el.dataset.photoState = status;
    const label = `${point.subtype || 'ИДН'} · ID ${point.asuId} · ${point.odhName || district} · ${STATUS_LABELS[status]}`;
    el.title = label;
    el.setAttribute('aria-label', label);
    const ring = status === 'empty' ? '#ffffff' : (STATUS_COLORS[status] || '#ffffff');
    el.append(makeBumpIconSvg(fill, ring));
    const pip = makeStatusPip(status);
    if (pip) el.append(pip);
    el.addEventListener('click', (event) => {
      event.stopPropagation();
      openCard(point);
    });
    return { marker: new (api().YMapMarker)({ coordinates: point.coordinates, zIndex: point.id === selectedId ? 56 : 44 }, el), el };
  }

  function buildIdnPolygon(point) {
    if (!point.geometry) return null;
    const { fill, stroke } = colorFor(point);
    const isSel = point.id === selectedId;
    return new (api().YMapFeature)({
      id: 'idn-poly:' + point.id,
      geometry: point.geometry,
      style: {
        fill,
        fillOpacity: isSel ? 0.9 : 0.78,
        stroke: [{ color: isSel ? '#0d827c' : stroke, width: isSel ? 3.5 : photoStatusOf(point) === 'empty' ? 2 : 2.8, opacity: 0.98 }],
        zIndex: isSel ? 46 : 35,
        interactive: true,
        cursor: 'pointer',
      },
      onClick: () => openCard(point),
    });
  }

  function buildListRow(point) {
    const status = photoStatusOf(point);
    const row = node('button', '', 'shoot-item idn-item' + (point.id === selectedId ? ' is-selected' : ''));
    row.type = 'button';
    row.dataset.idnSignId = point.id;
    row.dataset.state = status;
    row.append(
      node('b', point.asuId),
      node('span', `${point.kind === 'idn' ? 'ИДН' : 'Знак 1.17'} · ${point.odhName || 'Без названия ОДХ'}`, 'idn-item-title'),
      node('span', STATUS_LABELS[status], 'chip'),
    );
    if (point.outsideBoundary) row.append(node('span', 'вне границ', 'idn-badge danger'));
    if (point.balanceMismatch) row.append(node('span', 'баланс ≠ район', 'idn-badge warn'));
    if (status === 'rework' && slotOf(point).comment) {
      row.append(node('span', 'Доработка: ' + slotOf(point).comment, 'shoot-return-note'));
    }
    row.addEventListener('click', () => openCard(point));
    return row;
  }

  function spreadMarkers() {
    if (typeof window.spreadStackedPoints !== 'function') return;
    const mounted = [];
    for (const v of visuals.values()) {
      const [lng, lat] = v.point.coordinates;
      if (v.signEl) mounted.push({ lng, lat, heading: NaN, element: v.signEl });
      if (v.dotEl && overviewShown) mounted.push({ lng, lat, heading: NaN, element: v.dotEl });
    }
    window.spreadStackedPoints(mounted, { radiusPx: 14, nearM: 3 });
  }

  function mountVisual(point) {
    const entry = { point, polyFeature: null, dotMarker: null, dotEl: null, signMarker: null, signEl: null, listRow: null };
    if (point.kind === 'idn') {
      entry.polyFeature = buildIdnPolygon(point);
      if (entry.polyFeature) map.addChild(entry.polyFeature);
      const dot = buildIdnDotVisual(point);
      entry.dotMarker = dot.marker;
      entry.dotEl = dot.el;
      if (overviewShown) map.addChild(entry.dotMarker);
    } else {
      const sign = buildSignVisual(point);
      entry.signMarker = sign.marker;
      entry.signEl = sign.el;
      map.addChild(entry.signMarker);
    }
    entry.listRow = buildListRow(point);
    visuals.set(point.id, entry);
    return entry;
  }

  function refreshSingleVisual(pointId) {
    const point = points.find((p) => p.id === pointId);
    const existing = visuals.get(pointId);
    if (!point || !existing) {
      if (mainToggle.checked && canView()) renderAll();
      return;
    }
    if (!matchesFilters(point)) {
      renderAll();
      return;
    }
    removeChildSafe(existing.polyFeature);
    removeChildSafe(existing.dotMarker);
    removeChildSafe(existing.signMarker);
    const oldRow = existing.listRow;
    const fresh = mountVisual(point);
    if (oldRow?.parentElement) oldRow.replaceWith(fresh.listRow);
    spreadMarkers();
  }

  function setSelected(nextId) {
    const prevId = selectedId;
    if (prevId === nextId) return;
    selectedId = nextId;
    if (prevId && visuals.has(prevId)) refreshSingleVisual(prevId);
    if (nextId && visuals.has(nextId)) refreshSingleVisual(nextId);
  }

  function syncOverviewVisibility(zoom) {
    const z = Number(zoom);
    if (!Number.isFinite(z)) return;
    currentZoom = z;
    const shouldShow = z < OVERVIEW_MAX_ZOOM;
    if (shouldShow === overviewShown) return;
    overviewShown = shouldShow;
    for (const v of visuals.values()) {
      if (!v.dotMarker) continue;
      try {
        if (shouldShow) map.addChild(v.dotMarker);
        else map.removeChild(v.dotMarker);
      } catch (_) { /* уже добавлен/снят */ }
    }
    spreadMarkers();
  }

  function attachZoomListener() {
    detachZoomListener();
    zoomListener = new (api().YMapListener)({
      onUpdate: ({ location }) => {
        if (location && Number.isFinite(Number(location.zoom))) syncOverviewVisibility(location.zoom);
      },
    });
    map.addChild(zoomListener);
  }

  function renderAll() {
    clearMapObjects();
    if (!mainToggle.checked || !canView()) return;
    const visiblePoints = filteredPoints();
    const idnVisible = visiblePoints.filter((p) => p.kind === 'idn');
    const signVisible = visiblePoints.filter((p) => p.kind === 'sign_1_17');
    idnRow.classList.toggle('off', !idnToggle.checked);
    signRow.classList.toggle('off', !signToggle.checked);
    idnCount.textContent = points.filter((p) => p.kind === 'idn').length.toLocaleString('ru-RU');
    signCount.textContent = points.filter((p) => p.kind === 'sign_1_17').length.toLocaleString('ru-RU');
    mainCount.textContent = points.length.toLocaleString('ru-RU');
    summary.textContent = `Показано: ${visiblePoints.length.toLocaleString('ru-RU')} (ИДН: ${idnVisible.length.toLocaleString('ru-RU')}, знаков: ${signVisible.length.toLocaleString('ru-RU')})`;
    renderLegend(visiblePoints);

    listSummary.textContent = `Список объектов (${visiblePoints.length.toLocaleString('ru-RU')})`;
    listRows.replaceChildren();
    for (const point of visiblePoints) {
      const entry = mountVisual(point);
      listRows.append(entry.listRow);
    }
    if (!visiblePoints.length) listRows.textContent = 'Объекты не найдены.';
    spreadMarkers();
  }

  function clearActive() {
    if (active?.copyTimers) active.copyTimers.forEach((t) => clearTimeout(t));
    if (active?.photoUrl) URL.revokeObjectURL(active.photoUrl);
    active = null;
    setSelected(null);
  }
  popover.onClose?.(clearActive);
  new MutationObserver(() => {
    if (active && !card.contains(active.content)) clearActive();
  }).observe(card, { childList: true });

  function addFact(dl, labelText, value) {
    if (value == null || value === '') return null;
    const dd = node('dd', String(value));
    dl.append(node('dt', labelText), dd);
    return dd;
  }

  function copyText(btn, value, originalLabel, doneLabel, current) {
    const restore = () => {
      btn.textContent = doneLabel;
      const timer = setTimeout(() => {
        if (btn.isConnected) btn.textContent = originalLabel;
      }, 2000);
      current?.copyTimers?.push(timer);
    };
    const fallback = () => {
      const input = node('input');
      input.value = value;
      input.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
      document.body.append(input);
      input.select();
      const ok = document.execCommand('copy');
      input.remove();
      if (ok) restore();
      else btn.textContent = 'Не скопировалось';
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(value).then(restore).catch(fallback);
    } else {
      fallback();
    }
  }

  function applyPhotoAngle(photoId, delta) {
    const prev = photoAngles.get(photoId) || 0;
    const next = delta == null ? 0 : (((prev + delta) % 360) + 360) % 360;
    photoAngles.set(photoId, next);
    document.querySelectorAll(`[data-idn-photo="${CSS.escape(photoId)}"]`).forEach((img) => {
      img.style.setProperty('--idn-angle', next + 'deg');
      const stage = img.closest('.idn-photo-stage, .idn-dialog-stage');
      if (stage) stage.classList.toggle('side', next % 180 !== 0);
    });
  }

  function makeRotationTools(photoId) {
    const bar = node('div', '', 'idn-photo-tools');
    for (const [text, delta] of [['↶ Влево', -90], ['↷ Вправо', 90], ['Сброс', null]]) {
      bar.append(button(text, () => applyPhotoAngle(photoId, delta)));
    }
    return bar;
  }

  function openPhotoModal(src, photoId, title) {
    const dialog = node('dialog', '', 'idn-photo-dialog');
    dialog.setAttribute('aria-label', title || 'Фото объекта');
    const stage = node('div', '', 'idn-dialog-stage');
    const large = node('img');
    large.dataset.idnPhoto = photoId;
    large.src = src;
    large.alt = title || 'Фото объекта';
    stage.append(large);
    const bar = node('div', '', 'idn-dialog-bar');
    bar.append(makeRotationTools(photoId), button('Закрыть', () => dialog.close()));
    dialog.append(stage, bar);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
    applyPhotoAngle(photoId, 0);
  }

  function openPairedObject(pairId) {
    const found = points.find((p) => p.asuId === pairId || p.id === pairId);
    if (!found) {
      hint.textContent = `Парный объект ID ${pairId} находится в другом районе.`;
      return;
    }
    if (!matchesFilters(found)) {
      if (found.kind === 'idn') idnToggle.checked = true;
      if (found.kind === 'sign_1_17') signToggle.checked = true;
      holderSelect.value = '';
      pairSelect.value = '';
      statusSelect.value = '';
      subtypeSelect.value = '';
      searchInput.value = '';
      renderAll();
    }
    openCard(found);
  }

  function openCard(point) {
    if (!canView() || !mainToggle.checked || isPicking?.()) return;
    clearActive();
    editor?.clear();
    setSelected(point.id);
    centerSelection(point.coordinates, 18);
    const isIdn = point.kind === 'idn';
    const title = `${isIdn ? 'ИДН' : 'Знак 1.17'} · ID ${point.asuId}`;
    popover.open({
      coordinates: point.coordinates,
      kind: isIdn ? 'idn' : 'sign_1_17',
      title,
      subtitle: `${point.subtype || (isIdn ? 'ИДН' : 'Знак 1.17')} · ${point.district}`,
      editing: false,
    });

    const content = node('section', '', 'pin-section');
    const current = { content, photoUrl: null, pointId: point.id, copyTimers: [] };

    const badges = node('div', '', 'idn-card-badges');
    if (point.outsideBoundary) {
      badges.append(node('span', `Вне границ САО → ${point.nearestDistrict || point.district}`, 'idn-badge danger'));
    }
    if (point.balanceMismatch) {
      badges.append(node('span', `Расхождение баланса (${point.balanceHolder})`, 'idn-badge warn'));
    }
    if (point.geomCheck && point.geomCheck !== 'ОК') {
      badges.append(node('span', point.geomCheck, 'idn-badge info'));
    }
    if (badges.childElementCount) content.append(badges);

    const facts = node('dl', '', 'pin-facts');
    addFact(facts, 'Тип / подтип', point.subtype || (isIdn ? 'ИДН' : 'Знак 1.17'));
    if (isIdn) addFact(facts, 'Материал', point.material);
    addFact(facts, 'ОДХ', point.odhName ? `${point.odhName}${point.odhId ? ` (ID ${point.odhId})` : ''}` : (point.odhId ? `ID ${point.odhId}` : ''));
    if (point.balanceMismatch) addFact(facts, 'Район по геометрии', point.sourceDistrict);
    addFact(facts, 'Балансодержатель', point.balanceHolder);
    if (point.outsideBoundary) addFact(facts, 'Район в выгрузке', point.sourceDistrict);
    addFact(facts, 'Статус АСУ ОДС', point.status);
    addFact(facts, 'Ось / сторона', [point.axis, point.side].filter(Boolean).join(' · '));
    addFact(facts, 'Расположение', point.placement);
    if (isIdn) {
      const areaVal = point.areaMskM2 ?? point.areaCoordXlsM2 ?? point.areaUtmM2;
      if (areaVal != null) addFact(facts, 'Площадь', `${formatNum(areaVal, 2)} м²`);
      if (point.lengthM != null) addFact(facts, 'Длина', `${formatNum(point.lengthM, 2)} м`);
      if (point.startM != null || point.endM != null) addFact(facts, 'Участок по оси', `${formatNum(point.startM, 2)}–${formatNum(point.endM, 2)} м`);
      addFact(facts, 'В площади ОДХ', point.inOdhArea);
    } else {
      addFact(facts, 'ГОСТ', point.gostName);
      addFact(facts, 'Установка', point.installType);
      if (point.heightM != null) addFact(facts, 'Высота', `${formatNum(point.heightM, 2)} м`);
      if (point.areaM2 != null) addFact(facts, 'Площадь знака', `${formatNum(point.areaM2, 2)} м²`);
      if (point.axisPosM != null) addFact(facts, 'Позиция по оси', `${formatNum(point.axisPosM, 2)} м`);
      addFact(facts, 'Жёлтый фон', point.yellowBg ? 'Да' : 'Нет');
    }
    const pairText = point.pairStatus
      + (point.nearestPairId ? ` · пара ID ${point.nearestPairId}` : '')
      + (point.nearestPairM != null ? ` (${formatNum(point.nearestPairM, 1)} м)` : '');
    const pairCell = addFact(facts, 'Парность ≤ 100 м', pairText);
    if (pairCell && point.nearestPairId && points.some((p) => p.asuId === point.nearestPairId || p.id === point.nearestPairId)) {
      pairCell.append(document.createElement('br'), button('Открыть пару →', () => openPairedObject(point.nearestPairId), 'idn-pair-btn'));
    }
    if (point.startDate) addFact(facts, 'Действует с', point.startDate);
    if (point.signDate) addFact(facts, 'Подписано', point.signDate);
    addFact(facts, 'Координаты', formatCoords(point.coordinates));
    addFact(facts, 'Примечание', point.note);
    content.append(facts);

    const links = node('div', '', 'idn-card-links');
    const copyId = button('Копировать ID', () => copyText(copyId, point.asuId, 'Копировать ID', 'ID скопирован', current));
    const copyCoords = button('Копировать координаты', () => copyText(copyCoords, formatCoords(point.coordinates), 'Копировать координаты', 'Скопировано', current));
    links.append(copyId, copyCoords);
    const yLink = node('a', 'Яндекс.Карты ↗');
    yLink.href = yandexLink(point.coordinates);
    yLink.target = '_blank';
    yLink.rel = 'noopener noreferrer';
    links.append(yLink);
    const asuHref = safeAsuUrl(point.asuUrl);
    if (asuHref) {
      const asuLink = node('a', 'АСУ ОДС ↗');
      asuLink.href = asuHref;
      asuLink.target = '_blank';
      asuLink.rel = 'noopener noreferrer';
      links.append(asuLink);
    }
    content.append(links);

    content.append(node('h3', 'Фотослот'));
    const photoPanel = node('div');
    content.append(photoPanel);
    card.replaceChildren(content);

    active = current;
    renderPhotoSlot(point, photoPanel, current);
  }

  function applySlotUpdate(pointId, patch) {
    const live = points.find((p) => p.id === pointId);
    if (live) Object.assign(slotOf(live), patch);
    refreshSingleVisual(pointId);
    return live;
  }

  function renderPhotoSlot(point, panel, current) {
    if (active !== current || !canView()) return;
    if (current.photoUrl) {
      URL.revokeObjectURL(current.photoUrl);
      current.photoUrl = null;
    }
    panel.replaceChildren();
    const slot = slotOf(point);
    const status = slot.status || 'empty';
    const statusPill = node('span', STATUS_LABELS[status] || status, `slot-pill ${status}`);
    const message = node('p', '', 'pin-note');
    message.setAttribute('role', 'status');
    panel.append(statusPill);

    const metaParts = [];
    if (slot.uploadedAt) metaParts.push('Загружено ' + formatWhen(slot.uploadedAt));
    if (status === 'accepted' && slot.reviewedAt) metaParts.push('принято ' + formatWhen(slot.reviewedAt));
    if (status === 'rework' && slot.reviewedAt) metaParts.push('отклонено ' + formatWhen(slot.reviewedAt));
    if (metaParts.length) panel.append(node('p', metaParts.join(' · '), 'idn-photo-meta'));
    panel.append(message);

    if (status === 'rework' && slot.comment) {
      const box = node('p', '', 'pin-return');
      box.append(node('strong', 'Вернули на доработку: '), document.createTextNode(slot.comment));
      panel.append(box);
    }

    if (slot.photoId) {
      const holder = node('div');
      panel.append(holder);
      const photoId = slot.photoId;
      apiRequest(`${framePath(point)}/photos/${encodeURIComponent(photoId)}`)
        .then((res) => res.blob())
        .then((blob) => {
          if (active !== current || !holder.isConnected) return;
          current.photoUrl = URL.createObjectURL(blob);
          const stage = node('div', '', 'idn-photo-stage');
          const img = node('img', '', 'idn-photo-preview');
          img.dataset.idnPhoto = photoId;
          img.src = current.photoUrl;
          img.alt = `Фото ${point.label}`;
          img.addEventListener('click', () => openPhotoModal(current.photoUrl, photoId, point.label));
          stage.append(img);
          holder.append(stage, makeRotationTools(photoId));
          applyPhotoAngle(photoId, 0);
        })
        .catch(() => {
          if (holder.isConnected) holder.textContent = 'Не удалось открыть фото.';
        });
    }

    const actions = node('div', '', 'idn-photo-actions');
    if (['empty', 'rework'].includes(status)) {
      const input = node('input');
      input.type = 'file';
      input.accept = 'image/jpeg,image/png,image/webp';
      input.hidden = true;
      const uploadBtn = button('Загрузить фото', () => input.click(), 'primary');
      input.addEventListener('change', async () => {
        const fileRaw = input.files?.[0];
        if (!fileRaw || active !== current || !canView()) return;
        uploadBtn.disabled = true;
        message.textContent = 'Отправляем фото…';
        try {
          const file = await preparePointPhoto(fileRaw);
          if (!canView() || active !== current) return;
          const res = await apiRequest(`${framePath(point)}/photo`, {
            method: 'PUT',
            headers: {
              'Content-Type': file.type,
              'X-Photo-Filename': encodeURIComponent(file.name),
            },
            body: file,
          });
          const { photo } = await res.json();
          const live = applySlotUpdate(point.id, {
            status: photo.status,
            photoId: photo.id,
            comment: '',
            uploadedAt: photo.uploaded_at || new Date().toISOString(),
            reviewedAt: null,
          });
          if (active === current && live) renderPhotoSlot(live, panel, current);
        } catch (err) {
          if (active === current) message.textContent = 'Фото не отправлено: ' + err.message;
        } finally {
          uploadBtn.disabled = false;
          input.value = '';
        }
      });
      actions.append(input, uploadBtn);
    }

    if (isPrefecture() && status === 'pending' && slot.photoId) {
      const acceptBtn = button('Принять фото', async () => {
        acceptBtn.disabled = true;
        rejectToggle.disabled = true;
        message.textContent = 'Сохраняем решение…';
        try {
          const res = await apiRequest(`${framePath(point)}/photos/${encodeURIComponent(slot.photoId)}/review`, {
            method: 'POST',
            body: JSON.stringify({ decision: 'accepted', comment: '' }),
          });
          const { photo } = await res.json();
          const live = applySlotUpdate(point.id, {
            status: photo.status,
            comment: '',
            reviewedAt: photo.reviewed_at || new Date().toISOString(),
          });
          if (active === current && live) renderPhotoSlot(live, panel, current);
        } catch (err) {
          if (active === current) message.textContent = 'Решение не сохранено: ' + err.message;
          acceptBtn.disabled = false;
          rejectToggle.disabled = false;
        }
      }, 'primary');
      const rejectToggle = button('Отклонить…', () => openRejectForm(point, panel, current, message), 'danger');
      actions.append(acceptBtn, rejectToggle);
    }

    if (isPrefecture() && slot.photoId && ['pending', 'accepted', 'rework'].includes(status)) {
      actions.append(button('Убрать фото…', () => openArchiveForm(point, panel, current, message)));
    }
    if (actions.childElementCount) panel.append(actions);
  }

  function openRejectForm(point, panel, current, message) {
    if (panel.querySelector('.idn-inline-form')) return;
    const slot = slotOf(point);
    const form = node('form', '', 'idn-inline-form');
    const comment = node('textarea');
    comment.placeholder = 'Что не так и что исправить (до 2 000 символов)';
    comment.maxLength = 2000;
    comment.required = true;
    const send = node('button', 'Отправить на доработку', 'danger');
    send.type = 'submit';
    const cancel = button('Отмена', () => form.remove());
    const row = node('div', '', 'row');
    row.append(send, cancel);
    form.append(comment, row);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const text = comment.value.trim();
      if (!text) return;
      send.disabled = true;
      cancel.disabled = true;
      message.textContent = 'Отправляем на доработку…';
      try {
        const res = await apiRequest(`${framePath(point)}/photos/${encodeURIComponent(slot.photoId)}/review`, {
          method: 'POST',
          body: JSON.stringify({ decision: 'rejected', comment: text }),
        });
        const data = await res.json().catch(() => ({}));
        const live = applySlotUpdate(point.id, {
          status: 'rework',
          comment: text,
          reviewedAt: data?.photo?.reviewed_at || new Date().toISOString(),
        });
        if (active === current && live) renderPhotoSlot(live, panel, current);
      } catch (err) {
        if (active === current) message.textContent = 'Не удалось отправить на доработку: ' + err.message;
        send.disabled = false;
        cancel.disabled = false;
      }
    });
    panel.append(form);
    comment.focus();
  }

  function openArchiveForm(point, panel, current, message) {
    if (panel.querySelector('.idn-inline-form')) return;
    const slot = slotOf(point);
    const form = node('form', '', 'idn-inline-form');
    const reason = node('textarea');
    reason.placeholder = 'Причина снятия фото (до 2 000 символов)';
    reason.value = 'Фото перепутано';
    reason.maxLength = 2000;
    reason.required = true;
    const send = node('button', 'Снять фото', 'danger');
    send.type = 'submit';
    const cancel = button('Отмена', () => form.remove());
    const row = node('div', '', 'row');
    row.append(send, cancel);
    form.append(reason, row);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const text = reason.value.trim();
      if (!text) return;
      send.disabled = true;
      cancel.disabled = true;
      message.textContent = 'Снимаем фото…';
      try {
        await apiRequest(`${framePath(point)}/photos/${encodeURIComponent(slot.photoId)}/archive`, {
          method: 'POST',
          body: JSON.stringify({ reason: text }),
        });
        const live = applySlotUpdate(point.id, {
          status: 'empty',
          photoId: null,
          comment: '',
          uploadedAt: null,
          reviewedAt: null,
        });
        if (active === current && live) renderPhotoSlot(live, panel, current);
      } catch (err) {
        if (active === current) message.textContent = 'Не удалось снять фото: ' + err.message;
        send.disabled = false;
        cancel.disabled = false;
      }
    });
    panel.append(form);
    reason.focus();
  }

  function exportFilteredGeoJson() {
    if (!isPrefecture()) return;
    const items = filteredPoints();
    const fc = {
      type: 'FeatureCollection',
      name: `idn_signs_${district}`,
      features: items.map((point) => ({
        type: 'Feature',
        geometry: point.kind === 'idn' && point.geometry
          ? point.geometry
          : { type: 'Point', coordinates: point.coordinates },
        properties: {
          id: point.id,
          kind: point.kind,
          asu_id: point.asuId,
          subtype: point.subtype,
          material: point.material || null,
          district: point.district,
          source_district: point.sourceDistrict,
          outside_boundary: point.outsideBoundary,
          balance_holder: point.balanceHolder,
          holder_group: point.holderGroup,
          balance_mismatch: point.balanceMismatch,
          odh_id: point.odhId,
          odh_name: point.odhName,
          has_pair_100m: point.hasPair100m,
          nearest_pair_id: point.nearestPairId,
          nearest_pair_m: point.nearestPairM,
          geom_check: point.geomCheck,
          photo_state: photoStatusOf(point),
          asu_url: safeAsuUrl(point.asuUrl),
        },
      })),
    };
    const blob = new Blob([JSON.stringify(fc, null, 2)], { type: 'application/geo+json' });
    const a = node('a');
    a.href = URL.createObjectURL(blob);
    a.download = `idn-signs-${district}.geojson`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    hint.textContent = `Выгружено объектов: ${items.length.toLocaleString('ru-RU')} (GeoJSON).`;
  }

  function stop() {
    clearTimeout(searchTimer);
    searchTimer = null;
    request?.abort();
    request = null;
    detachZoomListener();
    if (active && card.contains(active.content)) popover.close();
    clearActive();
    clearMapObjects();
    points = [];
    summary.textContent = '';
    legend.replaceChildren();
    listRows.replaceChildren();
    listSummary.textContent = 'Список объектов';
    mainCount.textContent = '—';
    idnCount.textContent = '0';
    signCount.textContent = '0';
  }

  async function load() {
    stop();
    const on = mainToggle.checked;
    mainRow.classList.toggle('off', !on);
    controls.hidden = !on;
    if (!on || !canView()) return;
    const controller = new AbortController();
    request = controller;
    hint.textContent = 'Загружаем ИДН и знаки 1.17…';
    try {
      const res = await apiRequest(`${BASE}?district=${encodeURIComponent(district)}`, { signal: controller.signal });
      const data = await res.json();
      if (request !== controller || !canView() || !mainToggle.checked) return;
      points = Array.isArray(data.points) ? data.points : [];
      currentZoom = Number(map.zoom) || 13;
      overviewShown = currentZoom < OVERVIEW_MAX_ZOOM;
      updateSubtypeOptions();
      attachZoomListener();
      renderAll();
      hint.textContent = `Всего в районе: ${points.length.toLocaleString('ru-RU')}. При зуме ≥ 18 показываются чистые контуры ИДН.`;
      if (linkTarget) {
        const needle = linkTarget;
        linkTarget = null;
        const found = points.find((p) => p.id === needle || p.asuId === needle || slotOf(p)?.id === needle);
        if (found) openCard(found);
        else hint.textContent = 'Объект из ссылки не найден в этом районе.';
      }
    } catch (err) {
      if (request !== controller || controller.signal.aborted) return;
      hint.textContent = 'Не удалось загрузить ИДН и знаки 1.17: ' + err.message;
      mainToggle.checked = false;
      mainRow.classList.add('off');
      controls.hidden = true;
    } finally {
      if (request === controller) request = null;
    }
  }

  mainToggle.addEventListener('change', () => void load());
  for (const el of [idnToggle, signToggle, colorSelect, holderSelect, pairSelect, statusSelect, subtypeSelect]) {
    el.addEventListener('change', renderAll);
  }
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderAll, SEARCH_DEBOUNCE_MS);
  });

  return {
    setVisible(on) {
      const user = on && canView() ? getUser() : null;
      const identity = user ? JSON.stringify([user.role, user.district, user.id, user.login]) : '';
      const changed = visibleUser !== identity;
      visibleUser = identity;
      root.hidden = !user;
      if (changed || root.hidden) {
        stop();
        mainToggle.checked = false;
        mainRow.classList.add('off');
        controls.hidden = true;
        searchInput.value = '';
        holderSelect.value = '';
        colorSelect.value = 'type';
        updateSubtypeOptions();
        photoAngles.clear();
        document.querySelectorAll('dialog.idn-photo-dialog[open]').forEach(dialog => dialog.close());
      }
      if (!user) return;
      exportBtn.hidden = !isPrefecture();
      holderSelect.parentElement.hidden = !isPrefecture();
      colorSelect.querySelector('option[value="holder"]').disabled = !isPrefecture();
      if (linkTarget && !mainToggle.checked) {
        mainToggle.checked = true;
        void load();
      }
    },
  };
};
