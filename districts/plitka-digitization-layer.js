// Слой «Оцифровка Тротуаров ОДХ (Плитка)» на всех 16 районных картах САО (канал district_map).
// Работа на картах районов идёт независимо и параллельно с отдельным кабинетом (/api/plitka/, канал separate_map):
// фото, статусы, отметки «Есть / Нет плитки» и нарушения хранятся в своём контуре district_map
// и принимаются во вкладке «Тротуары ОДХ (Плитка)» кабинета приёмки районных карт (districts/review.html#plitka).
window.initPlitkaDigitizationLayer = function ({
  container, map, card, district, apiRequest, centerSelection, popover, getUser, arrowSvg, featureStyle, editor,
}) {
  const LAYER_NAME = 'Оцифровка Тротуаров ОДХ (Плитка)';
  const BASE = '/object-photo-points/plitka';
  const REVIEW_CABINET_URL = 'review.html#plitka';
  const COLOR = '#c7631b';
  const RING = '#7d3808';
  const DEFAULT_KINDS = Object.freeze([
    'Наличие локальных подтоплений',
    'Просадки',
    'Клавишность',
    'Вспучивание покрытия',
    'Применение крупногабаритной и большегрузной техники на плиточном покрытии (самосвалы, фронтальные погрузчики)',
    'Плиточное покрытие зачищено полностью от снега и льда',
    'Невыполнение уборки валов, снежных масс, образованных на пешеходных переходах в ходе зачистки',
    'Наличие незаполненных межплиточных швов',
  ]);
  const SAO_DISTRICTS = new Set([
    'аэропорт',
    'беговой',
    'бескудниковский',
    'войковский',
    'восточное дегунино',
    'головинский',
    'дмитровский',
    'западное дегунино',
    'коптево',
    'левобережный',
    'молжаниновский',
    'савеловский',
    'сокол',
    'тимирязевский',
    'ховрино',
    'хорошевский',
  ]);
  const norm = v => String(v || '').trim().toLowerCase().replaceAll('ё', 'е');
  const isSaoDistrict = SAO_DISTRICTS.has(norm(district));

  const STATUS_LABELS = {
    empty: 'Нет фото',
    pending: 'На проверке',
    accepted: 'Принято',
    rework: 'На доработке',
  };
  const PAVEMENT_LABELS = {
    none: '',
    pending: 'Нет плитки · на проверке',
    confirmed: 'Нет плитки · подтверждено',
    dismissed: 'Нет плитки · отклонено',
  };
  const STATE_COLORS = {
    rework: ['#d7193f', '#8f1227'],
    pending: ['#2a6fdb', '#1b4f9c'],
    accepted: ['#0c7a5a', '#075842'],
  };

  if (!isSaoDistrict) {
    return { setVisible() {} };
  }

  const node = (tag, text, className) => {
    const el = document.createElement(tag);
    if (text != null && text !== '') el.textContent = text;
    if (className) el.className = className;
    return el;
  };
  const when = ts => ts
    ? new Date(ts).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', dateStyle: 'short', timeStyle: 'short' })
    : '';
  const isPref = () => getUser?.()?.role === 'prefecture_admin';
  const isDistrictUser = () => getUser?.()?.role === 'district_editor' && norm(getUser?.()?.district) === norm(district);
  const allowed = () => isPref() || isDistrictUser();
  const makeUuid = () => {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };

  async function prepareJpeg(file) {
    const source = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = source;
      try {
        await img.decode();
      } catch {
        throw Object.assign(new Error('Не удалось прочитать фото. Выберите JPEG, PNG или WEBP.'), { userMessage: true });
      }
      const maxDim = Math.max(img.naturalWidth || 1, img.naturalHeight || 1);
      const scale = Math.min(1, 1920 / maxDim);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.86));
      if (!blob || blob.size > 8 * 1024 * 1024) {
        throw Object.assign(new Error('Не удалось сжать фото до 8 МБ.'), { userMessage: true });
      }
      return blob;
    } catch (err) {
      throw new Error(err?.userMessage ? err.message : 'Не удалось прочитать фото. Выберите JPEG, PNG или WEBP.');
    } finally {
      URL.revokeObjectURL(source);
    }
  }

  function openFullscreenPhoto(src, title) {
    const viewer = document.getElementById('photoViewer');
    const full = document.getElementById('pvImage');
    if (!viewer || !full) return;
    full.src = src;
    full.style.removeProperty('--pa');
    const stage = document.getElementById('pvStage');
    if (stage) stage.classList.remove('side');
    const tools = document.getElementById('pvTools');
    if (tools) tools.replaceChildren();
    const name = document.getElementById('pvName');
    if (name) name.textContent = title || '';
    if (!viewer.open) viewer.showModal();
  }

  // Разметка слоя в левой панели «Точки съёмки»
  const section = node('div');
  section.id = 'plitkaDigitizationLayer';
  section.hidden = true;
  const label = node('label', '', 'layer-row off');
  const checkbox = node('input');
  checkbox.type = 'checkbox';
  const swatch = node('span', '', 'swatch');
  swatch.style.background = COLOR;
  const count = node('span', '—', 'count');
  label.append(checkbox, swatch, node('span', LAYER_NAME, 'label'), count);

  const hint = node('div', 'Выберите точку плиточного тротуара ОДХ: фото, «Есть / Нет плитки» и фиксация нарушений.', 'shoot-hint');
  hint.setAttribute('role', 'status');

  const listBox = node('details', '', 'shoot-list-box');
  listBox.hidden = true;
  const listControls = node('div', '', 'plitka-list-controls');
  const search = node('input');
  search.type = 'search';
  search.placeholder = 'Поиск: PL-ID, улица или ОДХ';
  search.setAttribute('aria-label', 'Поиск точки плитки ОДХ');
  const filterSelect = node('select');
  filterSelect.setAttribute('aria-label', 'Фильтр статуса точек плитки');
  for (const [val, text] of [
    ['all', 'Все точки'],
    ['work', 'В работе и на доработке'],
    ['rework', 'На доработке'],
    ['pending', 'На проверке'],
    ['accepted', 'Принято'],
    ['missing', 'Нет плитки'],
  ]) {
    filterSelect.append(new Option(text, val));
  }
  const filterRow = node('div', '', 'plitka-filter-row');
  const refreshBtn = node('button', '↻ Обновить', 'hud-btn plitka-refresh-btn');
  refreshBtn.type = 'button';
  refreshBtn.title = 'Обновить статусы точек и приёмки';
  filterRow.append(filterSelect, refreshBtn);
  listControls.append(search, filterRow);
  const rows = node('div', '', 'shoot-list');
  const more = node('button', 'Показать ещё', 'hud-btn');
  more.type = 'button';
  more.hidden = true;
  listBox.append(node('summary', 'Список точек · ' + LAYER_NAME), listControls, rows, more);
  section.append(label, hint, listBox);
  container.after(section);

  let points = [];
  let surfaceFeatures = [];
  let kinds = [...DEFAULT_KINDS];
  let maxPhotos = 10;
  let markers = new Map();
  let surfaceOverlays = [];
  let request = null;
  let limit = 80;
  let active = null;
  let linkedPoint = new URLSearchParams(location.search).get('plitka');

  function revokeUrls(urls) {
    if (!urls) return;
    for (const url of urls) {
      try { URL.revokeObjectURL(url); } catch (_) {}
    }
    urls.length = 0;
  }

  function clearSelection() {
    if (!active) return;
    active.aborted = true;
    revokeUrls(active.urls);
    revokeUrls(active.pointDrafts.map(d => d.url));
    revokeUrls(active.issueDrafts.map(d => d.url));
    active = null;
  }
  popover.onClose?.(clearSelection);
  new MutationObserver(() => {
    if (active && !card.contains(active.content)) clearSelection();
  }).observe(card, { childList: true });

  function updateSummaryHint() {
    const rework = points.filter(p => p.state === 'rework').length;
    const pending = points.filter(p => p.state === 'pending').length;
    const accepted = points.filter(p => p.state === 'accepted').length;
    const todo = points.length - rework - pending - accepted;
    hint.textContent = `Точек: ${points.length} · в работе ${todo} · проверка ${pending} · принято ${accepted}` + (rework ? ` · доработка ${rework}` : '');
  }

  function paintMark(view) {
    const { element, dot, point } = view;
    const st = point.state || 'empty';
    const [bg, ring] = STATE_COLORS[st] || (point.missing ? ['#a83d13', '#6a2b14'] : [COLOR, RING]);
    element.dataset.photoState = st;
    element.dataset.missing = String(Boolean(point.missing));
    dot.style.background = bg;
    dot.style.boxShadow = '0 0 0 2px ' + ring;
    dot.textContent = st === 'rework' || point.missing ? '!' : '';
    const extra = point.missing ? ' · Нет плитки' : '';
    element.title = `${LAYER_NAME} · ${point.id} · ${point.address} · ${STATUS_LABELS[st] || st}${extra}`;
    element.setAttribute('aria-label', element.title);
  }

  function upsertPoint(updated) {
    points = points.map(p => (p.id === updated.id ? { ...p, ...updated } : p));
    const view = markers.get(updated.id);
    if (view) {
      view.point = points.find(p => p.id === updated.id);
      paintMark(view);
    }
    updateSummaryHint();
    renderList();
  }

  function draw() {
    for (const overlay of surfaceOverlays) {
      try { map.removeChild(overlay); } catch (_) {}
    }
    surfaceOverlays = [];
    for (const view of markers.values()) {
      try { map.removeChild(view.marker); } catch (_) {}
    }
    markers.clear();
    if (!checkbox.checked || !allowed()) return;

    const api = window.saoMapApi || window.ymaps3;
    const { YMapFeature, YMapMarker } = api;

    surfaceFeatures.forEach((feature, index) => {
      if (!feature?.geometry) return;
      const style = featureStyle
        ? { ...featureStyle('#f6a339', 0.36, false, { color: '#b95b13', width: 1.4 }), interactive: false, cursor: 'default' }
        : { fill: '#f6a339', fillOpacity: 0.36, stroke: [{ color: '#b95b13', width: 1.4, opacity: 0.9 }], interactive: false, cursor: 'default' };
      const child = new YMapFeature({
        id: 'plitka-surface:' + index,
        geometry: feature.geometry,
        style,
      });
      surfaceOverlays.push(child);
      map.addChild(child);
    });

    for (const point of points) {
      const element = node('button', '', 'shoot-marker plitka-shoot');
      element.type = 'button';
      element.dataset.plitkaId = point.id;
      const dot = node('span', '', 'shoot-dot');
      dot.style.cssText = 'left:-9px;top:-9px;width:18px;height:18px;border-color:#fff;color:#fff;font:800 11px/14px sans-serif;text-align:center';
      element.append(dot);
      if (point.azimuth != null && Number.isFinite(Number(point.azimuth)) && arrowSvg) {
        element.append(arrowSvg(Number(point.azimuth), COLOR, RING));
      }
      element.addEventListener('click', event => {
        event.stopPropagation();
        openPoint(point);
      });
      const marker = new YMapMarker({ coordinates: [Number(point.lon), Number(point.lat)], zIndex: 43 }, element);
      map.addChild(marker);
      const view = { marker, element, dot, point };
      markers.set(point.id, view);
      paintMark(view);
    }
    window.spreadStackedPoints?.(points.map(p => ({
      lng: Number(p.lon),
      lat: Number(p.lat),
      heading: p.azimuth,
      element: markers.get(p.id)?.element,
    })));
  }

  function matchesFilter(point) {
    const f = filterSelect.value;
    if (f === 'work' && !['empty', 'rework'].includes(point.state)) return false;
    if (f === 'rework' && point.state !== 'rework') return false;
    if (f === 'pending' && point.state !== 'pending') return false;
    if (f === 'accepted' && point.state !== 'accepted') return false;
    if (f === 'missing' && !point.missing) return false;
    const q = norm(search.value);
    if (!q) return true;
    return [point.id, point.address, point.odh_id, point.asu_id, point.surface]
      .some(v => norm(v).includes(q));
  }

  function renderList() {
    const matched = points.filter(matchesFilter);
    rows.replaceChildren();
    for (const point of matched.slice(0, limit)) {
      const st = point.state || 'empty';
      const row = node('button', '', 'shoot-item');
      row.type = 'button';
      row.dataset.state = st;
      row.dataset.plitkaId = point.id;
      row.append(
        node('b', point.id),
        node('span', point.address),
        node('span', STATUS_LABELS[st] || st, 'chip'),
      );
      if (point.missing || point.issues_open > 0) {
        const flagsRow = node('span', '', 'plitka-item-flags');
        if (point.missing) flagsRow.append(node('span', 'Нет плитки', 'plitka-mini-tag'));
        if (point.issues_open > 0) flagsRow.append(node('span', `Наруш.: ${point.issues_open}`, 'plitka-mini-tag issue'));
        row.append(flagsRow);
      }
      if (st === 'rework' && point.reason) {
        row.append(node('span', 'Доработка: ' + point.reason, 'shoot-return-note'));
      }
      row.addEventListener('click', () => openPoint(point, 19));
      rows.append(row);
    }
    if (!matched.length) {
      rows.append(node('p', 'Точек по фильтру нет.', 'pin-note'));
    }
    more.hidden = matched.length <= limit;
  }

  function openPoint(point, zoom, { notice = '', isError = false, recenter = true } = {}) {
    if (!allowed() || !checkbox.checked) return;
    clearSelection();
    editor?.clear?.();
    const live = points.find(p => p.id === point.id) || point;
    if (recenter) centerSelection([Number(live.lon), Number(live.lat)], zoom || 19);
    popover.open({
      coordinates: [Number(live.lon), Number(live.lat)],
      kind: 'sidewalk',
      title: live.address || live.id,
      subtitle: `${live.id} · ${LAYER_NAME}`,
      heading: live.azimuth,
      editing: false,
    });

    const content = node('div');
    const session = {
      content,
      point: live,
      aborted: false,
      working: false,
      tileMissing: Boolean(live.missing),
      pointDrafts: [],
      issueDrafts: [],
      pointAttempt: null,
      issueAttempt: null,
      issuesGen: 0,
      sessionIssues: [],
      urls: [],
    };
    active = session;

    // 1. Основные сведения
    const facts = node('dl', '', 'pin-facts');
    for (const [k, v] of [
      ['Статус', STATUS_LABELS[live.state] || live.state],
      ['ID точки', live.id],
      ['ОДХ ID', live.odh_id],
      ['АСУ ОДС', live.asu_id],
      ['Покрытие', live.surface],
      ['Направление', live.azimuth != null ? `${live.azimuth}°` : '—'],
    ]) {
      if (v === undefined || v === null || v === '') continue;
      facts.append(node('dt', k), node('dd', String(v)));
    }
    content.append(facts);

    const idRow = node('div', '', 'pin-actions');
    const copyBtn = node('button', 'Копировать ID ' + live.id);
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(live.id);
        copyBtn.textContent = 'ID скопирован';
      } catch {
        copyBtn.textContent = live.id;
      }
    });
    idRow.append(copyBtn);
    content.append(idRow);

    if (live.state === 'rework') {
      const rw = node('p', '', 'pin-return');
      rw.append(node('strong', 'Вернули на доработку: '), document.createTextNode(live.reason || 'Переснимите участок.'));
      content.append(rw);
    }

    // 2. Раздел «Есть / Нет плитки» и фото участка
    const photoSec = node('section', '', 'pin-section');
    const photoHead = node('h3', 'Плитка и фото участка');
    const statusPill = node('span', STATUS_LABELS[live.state] || live.state, 'slot-pill ' + (live.state || 'empty'));
    photoHead.append(statusPill);
    photoSec.append(photoHead);

    const canSubmit = isPref() || (isDistrictUser() && ['empty', 'rework'].includes(live.state || 'empty'));

    const tileChoice = node('div', '', 'plitka-choice');
    tileChoice.setAttribute('role', 'radiogroup');
    tileChoice.setAttribute('aria-label', 'Наличие плитки');
    const tileYesBtn = node('button', '✓ Есть плитка');
    tileYesBtn.type = 'button';
    const tileNoBtn = node('button', 'Нет плитки', 'is-missing');
    tileNoBtn.type = 'button';
    tileChoice.append(tileYesBtn, tileNoBtn);
    photoSec.append(tileChoice);

    const tileHint = node('p', '', 'pin-note');
    photoSec.append(tileHint);

    if (live.missing && live.pavement_status && live.pavement_status !== 'none') {
      const pNote = node('p', PAVEMENT_LABELS[live.pavement_status] + (live.pavement_reason ? ': ' + live.pavement_reason : ''), 'pin-note');
      photoSec.append(pNote);
    }

    // Текущие сохранённые фото точки
    const savedGrid = node('div', '', 'plitka-thumb-grid');
    savedGrid.hidden = true;
    const savedLabel = node('p', '', 'pin-note');
    savedLabel.hidden = true;
    photoSec.append(savedLabel, savedGrid);

    const draftGrid = node('div', '', 'plitka-thumb-grid');
    draftGrid.hidden = true;
    const draftCount = node('span', `0 / ${maxPhotos}`, 'plitka-meta-pill');
    const feedback = node('p', notice, 'pin-note' + (isError ? ' bad' : ''));
    feedback.setAttribute('role', 'status');

    function renderDraftThumbs(gridEl, arr, countEl) {
      gridEl.replaceChildren();
      gridEl.hidden = !arr.length;
      if (countEl) countEl.textContent = `${arr.length} / ${maxPhotos}`;
      arr.forEach((it, idx) => {
        const box = node('div', '', 'plitka-thumb');
        const img = node('img');
        img.src = it.url;
        img.alt = `Фото ${idx + 1}`;
        img.addEventListener('click', () => openFullscreenPhoto(it.url, `${live.id} · предпросмотр фото ${idx + 1}`));
        const rm = node('button', '×', 'plitka-thumb-rm');
        rm.type = 'button';
        rm.setAttribute('aria-label', `Убрать фото ${idx + 1}`);
        rm.disabled = session.working;
        rm.addEventListener('click', () => {
          const [removed] = arr.splice(idx, 1);
          if (removed) URL.revokeObjectURL(removed.url);
          if (arr === session.pointDrafts) session.pointAttempt = null;
          if (arr === session.issueDrafts) session.issueAttempt = null;
          syncControls();
        });
        box.append(img, rm);
        gridEl.append(box);
      });
    }

    async function addFiles(fileList, targetArr, statusEl) {
      const files = [...(fileList || [])];
      if (!files.length || session.working) return;
      const left = maxPhotos - targetArr.length;
      if (left <= 0) {
        statusEl.textContent = `Достигнут лимит: ${maxPhotos} фото.`;
        return;
      }
      session.working = true;
      syncControls();
      statusEl.textContent = 'Подготовка фото…';
      try {
        for (const f of files.slice(0, left)) {
          const blob = await prepareJpeg(f);
          if (session.aborted) return;
          targetArr.push({ blob, url: URL.createObjectURL(blob) });
        }
        if (targetArr === session.pointDrafts) session.pointAttempt = null;
        if (targetArr === session.issueDrafts) session.issueAttempt = null;
        statusEl.textContent = files.length > left
          ? `Добавлено ${left} из ${files.length} (лимит ${maxPhotos} фото).`
          : '';
      } catch (err) {
        statusEl.textContent = err.message;
      } finally {
        session.working = false;
        if (!session.aborted) syncControls();
      }
    }

    function makeFileButton(text, { capture = false, multiple = false, onFiles }) {
      const wrap = node('label', text, 'plitka-file-btn');
      const input = node('input');
      input.type = 'file';
      input.accept = 'image/*';
      if (capture) input.setAttribute('capture', 'environment');
      if (multiple) input.multiple = true;
      input.addEventListener('change', () => {
        const picked = input.files;
        onFiles(picked).finally(() => { input.value = ''; });
      });
      wrap.append(input);
      return { wrap, input };
    }

    let uploadBar = null;
    let submitBtn = null;
    const pointFileInputs = [];
    if (canSubmit) {
      const draftHead = node('div', '', 'pin-actions');
      draftHead.append(node('strong', 'Новые фото объекта'), draftCount);
      const cam = makeFileButton('Снять фото', { capture: true, onFiles: fl => addFiles(fl, session.pointDrafts, feedback) });
      const gal = makeFileButton('Из галереи', { multiple: true, onFiles: fl => addFiles(fl, session.pointDrafts, feedback) });
      pointFileInputs.push(cam, gal);
      uploadBar = node('div', '', 'plitka-upload-bar');
      uploadBar.append(cam.wrap, gal.wrap);

      submitBtn = node('button', 'Отправить на проверку', 'primary');
      submitBtn.type = 'button';
      submitBtn.addEventListener('click', async () => {
        if (session.working) return;
        if (session.issueDrafts.length) {
          feedback.textContent = 'Сначала сохраните или отмените черновик нарушения, чтобы не потерять фото.';
          feedback.classList.add('bad');
          return;
        }
        if (!session.tileMissing && !session.pointDrafts.length) {
          feedback.textContent = 'Прикрепите хотя бы одно фото объекта или выберите «Нет плитки».';
          feedback.classList.add('bad');
          return;
        }
        feedback.classList.remove('bad');
        session.working = true;
        syncControls();
        try {
          let batchId = '';
          if (session.pointDrafts.length) {
            if (!session.pointAttempt) {
              session.pointAttempt = { batchId: makeUuid(), uploadedCount: 0 };
            }
            const attempt = session.pointAttempt;
            batchId = attempt.batchId;
            for (let i = attempt.uploadedCount; i < session.pointDrafts.length; i++) {
              feedback.textContent = `Загрузка фото ${i + 1} из ${session.pointDrafts.length}…`;
              await apiRequest(`${BASE}/points/${encodeURIComponent(live.id)}/submissions/${encodeURIComponent(batchId)}/photo`, {
                method: 'POST',
                headers: { 'Content-Type': 'image/jpeg' },
                body: session.pointDrafts[i].blob,
              });
              attempt.uploadedCount = i + 1;
            }
          }
          feedback.textContent = 'Сохраняем точку…';
          const resp = await apiRequest(`${BASE}/points/${encodeURIComponent(live.id)}/submissions/complete`, {
            method: 'POST',
            body: JSON.stringify({
              missing: session.tileMissing,
              revision: live.revision || 0,
              batchId: batchId || undefined,
              expectedPhotoVersion: live.photo_created ?? null,
            }),
          });
          const data = await resp.json();
          session.pointAttempt = null;
          if (checkbox.checked && allowed()) upsertPoint(data.point);
          if (session.aborted) return;
          openPoint(data.point, zoom, {
            notice: data.point.missing
              ? 'Отметка «Нет плитки» отправлена в кабинет приёмки.'
              : 'Фотографии отправлены в кабинет приёмки.',
            recenter: false,
          });
        } catch (err) {
          if (session.aborted) return;
          if (/черновик|устарел|обновил|изменил|проверк|принят/i.test(err.message)) {
            session.pointAttempt = null;
          }
          feedback.textContent = err.message;
          feedback.classList.add('bad');
          if (/обновил|изменил|проверк|принят/i.test(err.message)) {
            void load({ keepOpenId: live.id, notice: err.message, isError: true, recenter: false });
          }
        } finally {
          session.working = false;
          if (!session.aborted) syncControls();
        }
      });

      const submitRow = node('div', '', 'pin-actions');
      submitRow.append(submitBtn);
      photoSec.append(draftHead, draftGrid, uploadBar, submitRow, feedback);
    } else {
      const lockNote = node('p', live.state === 'accepted'
        ? 'Точка принята префектурой и зачтена району.'
        : 'Точка отправлена на проверку префектуре. Повторная загрузка откроется, если вернут на доработку.', 'pin-note');
      photoSec.append(lockNote, feedback);
    }

    tileYesBtn.addEventListener('click', () => {
      if (!canSubmit || session.working) return;
      session.tileMissing = false;
      syncControls();
    });
    tileNoBtn.addEventListener('click', () => {
      if (!canSubmit || session.working) return;
      session.tileMissing = true;
      syncControls();
    });
    content.append(photoSec);

    async function fetchPhotoBlobWithRetry(path, isAlive) {
      let lastErr;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (!isAlive()) return null;
        try {
          const r = await apiRequest(path);
          return await r.blob();
        } catch (err) {
          lastErr = err;
          if (/401|403|404|Войдите|Не найдено|Доступ/i.test(err?.message || '') || attempt === 2) throw err;
          await new Promise(res => setTimeout(res, 400 * (attempt + 1)));
        }
      }
      throw lastErr;
    }

    async function loadThumbQueue(tasks, isAlive, maxConcurrent = 2) {
      let cursor = 0;
      const runWorker = async () => {
        while (cursor < tasks.length && isAlive()) {
          const task = tasks[cursor++];
          try {
            const blob = await fetchPhotoBlobWithRetry(task.path, isAlive);
            if (!blob || !isAlive() || !task.slot.isConnected) continue;
            const url = URL.createObjectURL(blob);
            session.urls.push(url);
            const img = node('img');
            img.src = url;
            img.alt = task.alt;
            img.addEventListener('click', () => openFullscreenPhoto(url, task.title));
            task.slot.replaceChildren(img);
          } catch (_) {
            if (isAlive() && task.slot.isConnected) {
              task.slot.classList.add('is-failed');
              task.slot.textContent = 'Не загрузилось';
            }
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(maxConcurrent, tasks.length) }, runWorker));
    }

    // Загружаем сохранённые фото точки (ограниченная параллельность для мобильного LTE)
    if (live.photo_created) {
      savedLabel.hidden = false;
      savedLabel.textContent = `Сохранённые фото (${live.photo_count || 1} шт., ${when(live.photo_created)}):`;
      apiRequest(`${BASE}/points/${encodeURIComponent(live.id)}/photos`)
        .then(r => r.json())
        .then(({ items = [] }) => {
          if (session.aborted || !items.length || !savedGrid.isConnected) return;
          savedGrid.hidden = false;
          const tasks = items.map((it, idx) => {
            const slot = node('div', '', 'plitka-thumb');
            savedGrid.append(slot);
            return {
              slot,
              path: `${BASE}/points/${encodeURIComponent(live.id)}/photos/${encodeURIComponent(it.id)}`,
              alt: `${live.id} · фото ${idx + 1}`,
              title: `${live.id} · ${live.address} · фото ${idx + 1}`,
            };
          });
          void loadThumbQueue(tasks, () => !session.aborted);
        })
        .catch(() => {
          if (!session.aborted) savedLabel.textContent = 'Не удалось загрузить превью сохранённых фото.';
        });
    }

    // 3. Раздел «Фиксация нарушений» (8 видов нарушений + 1–10 фото)
    const issueSec = node('section', '', 'pin-section');
    const issueHead = node('h3', 'Нарушения на участке');
    const issueBadge = node('span', '', 'plitka-meta-pill');
    const syncIssueBadge = () => {
      issueBadge.hidden = !(live.issues_total > 0);
      if (live.issues_total > 0) {
        issueBadge.textContent = `откр. ${live.issues_open} / всего ${live.issues_total}`;
      }
    };
    syncIssueBadge();
    issueHead.append(issueBadge);
    issueSec.append(issueHead);

    const sessionIssuesBox = node('div');
    issueSec.append(sessionIssuesBox);

    const openIssueBtn = node('button', '+ Зафиксировать нарушение');
    openIssueBtn.type = 'button';
    const openIssueRow = node('div', '', 'pin-actions');
    openIssueRow.append(openIssueBtn);
    issueSec.append(openIssueRow);

    const issueForm = node('div', '', 'plitka-issue-form');
    issueForm.hidden = true;
    const kindField = node('label', 'Вид нарушения', 'field');
    const kindSelect = node('select');
    kindSelect.setAttribute('aria-label', 'Вид нарушения');
    for (const k of kinds) kindSelect.append(new Option(k, k));
    kindField.append(kindSelect);

    const issDraftCount = node('span', `0 / ${maxPhotos}`, 'plitka-meta-pill');
    const issPhotoHead = node('div', '', 'pin-actions');
    issPhotoHead.append(node('strong', 'Фото нарушения (1–10 шт.) *'), issDraftCount);
    const issDraftGrid = node('div', '', 'plitka-thumb-grid');
    issDraftGrid.hidden = true;
    const issStatus = node('p', '', 'pin-note');
    issStatus.setAttribute('role', 'status');

    const issCam = makeFileButton('Снять фото', { capture: true, onFiles: fl => addFiles(fl, session.issueDrafts, issStatus) });
    const issGal = makeFileButton('Из галереи', { multiple: true, onFiles: fl => addFiles(fl, session.issueDrafts, issStatus) });
    const issBar = node('div', '', 'plitka-upload-bar');
    issBar.append(issCam.wrap, issGal.wrap);

    const saveIssueBtn = node('button', 'Сохранить нарушение', 'primary');
    saveIssueBtn.type = 'button';
    const cancelIssueBtn = node('button', 'Отмена');
    cancelIssueBtn.type = 'button';
    const issBtns = node('div', '', 'pin-actions');
    issBtns.append(saveIssueBtn, cancelIssueBtn);

    issueForm.append(kindField, issPhotoHead, issDraftGrid, issBar, issStatus, issBtns);
    issueSec.append(issueForm);

    kindSelect.addEventListener('change', () => {
      session.issueAttempt = null;
    });
    openIssueBtn.addEventListener('click', () => {
      if (session.working) return;
      issueForm.hidden = false;
      openIssueRow.hidden = true;
      issStatus.textContent = '';
    });
    cancelIssueBtn.addEventListener('click', () => {
      if (session.working) return;
      revokeUrls(session.issueDrafts.map(d => d.url));
      session.issueDrafts.length = 0;
      session.issueAttempt = null;
      issueForm.hidden = true;
      openIssueRow.hidden = false;
      issStatus.textContent = '';
      syncControls();
    });
    saveIssueBtn.addEventListener('click', async () => {
      if (session.working) return;
      if (!session.issueDrafts.length) {
        issStatus.textContent = 'Прикрепите хотя бы одно фото нарушения.';
        issStatus.classList.add('bad');
        return;
      }
      issStatus.classList.remove('bad');
      session.working = true;
      syncControls();
      try {
        const selectedKind = kindSelect.value;
        if (!session.issueAttempt || session.issueAttempt.kind !== selectedKind) {
          session.issueAttempt = { kind: selectedKind, draftId: makeUuid(), requestId: makeUuid(), uploadedCount: 0 };
        }
        const attempt = session.issueAttempt;
        for (let i = attempt.uploadedCount; i < session.issueDrafts.length; i++) {
          issStatus.textContent = `Загрузка фото нарушения ${i + 1} из ${session.issueDrafts.length}…`;
          await apiRequest(`${BASE}/points/${encodeURIComponent(live.id)}/issues/${encodeURIComponent(attempt.draftId)}/photo`, {
            method: 'POST',
            headers: { 'Content-Type': 'image/jpeg' },
            body: session.issueDrafts[i].blob,
          });
          attempt.uploadedCount = i + 1;
        }
        issStatus.textContent = 'Сохраняем нарушение…';
        const resp = await apiRequest(`${BASE}/points/${encodeURIComponent(live.id)}/issues`, {
          method: 'POST',
          body: JSON.stringify({
            kind: selectedKind,
            requestId: attempt.requestId,
            draftId: attempt.draftId,
          }),
        });
        const payload = await resp.json();
        const { issue } = payload;
        session.issueAttempt = null;
        if (payload.point) {
          Object.assign(live, payload.point);
          if (checkbox.checked && allowed()) upsertPoint(payload.point);
        } else {
          live.issues_total = (live.issues_total || 0) + 1;
          live.issues_open = (live.issues_open || 0) + 1;
          if (checkbox.checked && allowed()) upsertPoint(live);
        }
        if (session.aborted) return;
        revokeUrls(session.issueDrafts.map(d => d.url));
        session.issueDrafts.length = 0;
        session.sessionIssues.push(issue);
        syncIssueBadge();
        sessionIssuesBox.append(node('div', `✓ Зафиксировано №${issue.id}: ${issue.kind} (${issue.photo_count} фото)`, 'plitka-saved-chip'));
        issueForm.hidden = true;
        openIssueRow.hidden = false;
        openIssueBtn.textContent = '+ Ещё нарушение';
        issStatus.textContent = '';
        if (isPref()) void loadPrefIssues();
      } catch (err) {
        if (session.aborted) return;
        if (/прикрепите хотя бы одно фото|запрос уже обработан/i.test(err.message)) {
          session.issueAttempt = null;
        }
        issStatus.textContent = err.message;
        issStatus.classList.add('bad');
      } finally {
        session.working = false;
        if (!session.aborted) syncControls();
      }
    });

    const prefIssuesStatus = node('p', '', 'pin-note');
    prefIssuesStatus.setAttribute('role', 'status');
    const prefIssuesList = node('div', '', 'plitka-issue-list');
    issueSec.append(prefIssuesStatus, prefIssuesList);

    async function loadPrefIssues() {
      if (!isPref()) return;
      const gen = ++session.issuesGen;
      try {
        const { items = [] } = await (await apiRequest(`${BASE}/points/${encodeURIComponent(live.id)}/issues`)).json();
        if (session.aborted || gen !== session.issuesGen || !prefIssuesList.isConnected) return;
        prefIssuesList.replaceChildren();
        const issueThumbTasks = [];
        for (const iss of items) {
          const box = node('div', '', 'plitka-issue-card');
          box.append(
            node('strong', `№${iss.id} · ${iss.kind}`),
            node('p', `${when(iss.created)} · ${iss.closed ? 'Устранено ' + when(iss.closed) : 'Открыто'}`, 'pin-note'),
          );
          if (iss.note) box.append(node('p', iss.note, 'pin-note'));
          const pids = iss.photo_ids?.length ? iss.photo_ids : (iss.photo_created ? ['legacy'] : []);
          if (pids.length) {
            const g = node('div', '', 'plitka-thumb-grid');
            box.append(g);
            pids.forEach((pid, idx) => {
              const slot = node('div', '', 'plitka-thumb');
              g.append(slot);
              issueThumbTasks.push({
                slot,
                path: `${BASE}/points/${encodeURIComponent(live.id)}/issues/${iss.id}/photos/${encodeURIComponent(pid)}`,
                alt: `Нарушение №${iss.id} · фото ${idx + 1}`,
                title: `Нарушение №${iss.id} · ${iss.kind} · фото ${idx + 1}`,
              });
            });
          }
          const toggle = node('button', iss.closed ? 'Вернуть в работу' : 'Устранено', iss.closed ? '' : 'primary');
          toggle.type = 'button';
          toggle.addEventListener('click', async () => {
            toggle.disabled = true;
            prefIssuesStatus.classList.remove('bad');
            prefIssuesStatus.textContent = 'Сохраняем статус нарушения…';
            try {
              const resp = await apiRequest(`${BASE}/points/${encodeURIComponent(live.id)}/review/issues/${iss.id}/status`, {
                method: 'POST',
                body: JSON.stringify({ closed: !iss.closed }),
              });
              const payload = await resp.json();
              if (payload.point) {
                Object.assign(live, payload.point);
                if (checkbox.checked && allowed()) upsertPoint(payload.point);
              } else {
                live.issues_open = Math.max(0, (live.issues_open || 0) + (iss.closed ? 1 : -1));
                if (checkbox.checked && allowed()) upsertPoint(live);
              }
              if (session.aborted) return;
              syncIssueBadge();
              prefIssuesStatus.textContent = iss.closed
                ? `Нарушение №${iss.id} возвращено в работу.`
                : `Нарушение №${iss.id} отмечено как устранённое.`;
              await loadPrefIssues();
            } catch (err) {
              if (session.aborted) return;
              prefIssuesStatus.textContent = err.message;
              prefIssuesStatus.classList.add('bad');
              toggle.disabled = false;
            }
          });
          const act = node('div', '', 'pin-actions');
          act.append(toggle);
          box.append(act);
          prefIssuesList.append(box);
        }
        if (issueThumbTasks.length) {
          void loadThumbQueue(issueThumbTasks, () => !session.aborted && gen === session.issuesGen);
        }
      } catch (_) {}
    }
    if (isPref()) void loadPrefIssues();
    content.append(issueSec);

    // 4. Раздел «Приёмка префектуры» (канал district_map, кабинет districts/review.html#plitka)
    if (isPref()) {
      const revSec = node('section', '', 'pin-section');
      revSec.append(node('h3', 'Приёмка префектуры'));
      const cabLink = node('a', 'Открыть кабинет приёмки плитки →', 'plitka-review-link');
      cabLink.href = REVIEW_CABINET_URL;
      cabLink.target = '_blank';
      cabLink.rel = 'noopener';
      revSec.append(cabLink);

      const revStatus = node('p', '', 'pin-note');
      revStatus.setAttribute('role', 'status');

      if (live.photo_created) {
        const revBox = node('div', '', 'plitka-review-box');
        const reasonInput = node('textarea');
        reasonInput.placeholder = 'Причина возврата на доработку (от 3 знаков)';
        reasonInput.maxLength = 1000;
        const acceptBtn = node('button', '✓ Принять фото', 'primary');
        acceptBtn.type = 'button';
        const reworkBtn = node('button', 'На доработку', 'danger');
        reworkBtn.type = 'button';
        const runPhotoReview = async decision => {
          const reason = reasonInput.value.trim();
          if (decision === 'rework' && reason.length < 3) {
            revStatus.textContent = 'Укажите причину возврата на доработку (от 3 знаков).';
            revStatus.classList.add('bad');
            reasonInput.focus();
            return;
          }
          acceptBtn.disabled = reworkBtn.disabled = true;
          revStatus.classList.remove('bad');
          revStatus.textContent = 'Сохраняем решение…';
          try {
            const resp = await apiRequest(`${BASE}/points/${encodeURIComponent(live.id)}/review/photo`, {
              method: 'POST',
              body: JSON.stringify({ status: decision, reason, photoCreated: live.photo_created }),
            });
            const { point: saved } = await resp.json();
            if (checkbox.checked && allowed()) upsertPoint(saved);
            if (session.aborted) return;
            openPoint(saved, zoom, {
              notice: decision === 'accepted' ? 'Фото принято.' : 'Фото возвращено на доработку.',
              recenter: false,
            });
          } catch (err) {
            if (session.aborted) return;
            revStatus.textContent = err.message;
            revStatus.classList.add('bad');
            acceptBtn.disabled = reworkBtn.disabled = false;
            if (/обновил|изменил/i.test(err.message)) {
              void load({ keepOpenId: live.id, notice: err.message, isError: true, recenter: false });
            }
          }
        };
        acceptBtn.addEventListener('click', () => runPhotoReview('accepted'));
        reworkBtn.addEventListener('click', () => runPhotoReview('rework'));
        const row = node('div', '', 'pin-actions');
        row.append(acceptBtn, reworkBtn);
        revBox.append(reasonInput, row);
        revSec.append(revBox);
      }

      if (live.missing) {
        const flagBox = node('div', '', 'plitka-review-box');
        flagBox.append(node('strong', `Проверка отметки «Нет плитки» (${PAVEMENT_LABELS[live.pavement_status] || 'на проверке'})`));
        const fReason = node('textarea');
        fReason.placeholder = 'Причина отклонения отметки (если плитка есть)';
        fReason.maxLength = 1000;
        const confirmBtn = node('button', 'Подтвердить: нет плитки', 'primary');
        confirmBtn.type = 'button';
        const dismissBtn = node('button', 'Отклонить отметку', 'danger');
        dismissBtn.type = 'button';
        const runFlagReview = async decision => {
          const reason = fReason.value.trim();
          if (decision === 'dismissed' && reason.length < 3) {
            revStatus.textContent = 'Укажите причину отклонения отметки (от 3 знаков).';
            revStatus.classList.add('bad');
            fReason.focus();
            return;
          }
          confirmBtn.disabled = dismissBtn.disabled = true;
          revStatus.classList.remove('bad');
          revStatus.textContent = 'Сохраняем решение…';
          try {
            const resp = await apiRequest(`${BASE}/points/${encodeURIComponent(live.id)}/review/pavement`, {
              method: 'POST',
              body: JSON.stringify({ status: decision, reason, revision: live.revision }),
            });
            const { point: saved } = await resp.json();
            if (checkbox.checked && allowed()) upsertPoint(saved);
            if (session.aborted) return;
            openPoint(saved, zoom, {
              notice: decision === 'confirmed' ? 'Отметка «Нет плитки» подтверждена.' : 'Отметка «Нет плитки» отклонена.',
              recenter: false,
            });
          } catch (err) {
            if (session.aborted) return;
            revStatus.textContent = err.message;
            revStatus.classList.add('bad');
            confirmBtn.disabled = dismissBtn.disabled = false;
            if (/обновил|изменил|снята/i.test(err.message)) {
              void load({ keepOpenId: live.id, notice: err.message, isError: true, recenter: false });
            }
          }
        };
        confirmBtn.addEventListener('click', () => runFlagReview('confirmed'));
        dismissBtn.addEventListener('click', () => runFlagReview('dismissed'));
        const row = node('div', '', 'pin-actions');
        row.append(confirmBtn, dismissBtn);
        flagBox.append(fReason, row);
        revSec.append(flagBox);
      }

      revSec.append(revStatus);
      content.append(revSec);
    }

    function syncControls() {
      tileYesBtn.classList.toggle('on', !session.tileMissing);
      tileYesBtn.setAttribute('aria-checked', String(!session.tileMissing));
      tileNoBtn.classList.toggle('on', session.tileMissing);
      tileNoBtn.setAttribute('aria-checked', String(session.tileMissing));
      tileYesBtn.disabled = !canSubmit || session.working;
      tileNoBtn.disabled = !canSubmit || session.working;
      tileHint.textContent = session.tileMissing
        ? 'Если плитки фактически нет — фото по желанию. Нажмите «Отправить на проверку», отметка сразу попадёт в кабинет приёмки.'
        : `Прикрепите от 1 до ${maxPhotos} фото плиточного участка с разных ракурсов.`;
      if (submitBtn) submitBtn.disabled = session.working;
      for (const f of pointFileInputs) {
        f.input.disabled = session.working;
        f.wrap.classList.toggle('disabled', session.working);
      }
      issCam.input.disabled = issGal.input.disabled = session.working;
      issCam.wrap.classList.toggle('disabled', session.working);
      issGal.wrap.classList.toggle('disabled', session.working);
      openIssueBtn.disabled = saveIssueBtn.disabled = cancelIssueBtn.disabled = kindSelect.disabled = session.working;
      renderDraftThumbs(draftGrid, session.pointDrafts, draftCount);
      renderDraftThumbs(issDraftGrid, session.issueDrafts, issDraftCount);
    }

    syncControls();
    card.replaceChildren(content);
  }

  function stop() {
    request?.abort();
    request = null;
    if (active && card.contains(active.content)) popover.close();
    clearSelection();
    for (const overlay of surfaceOverlays) {
      try { map.removeChild(overlay); } catch (_) {}
    }
    surfaceOverlays = [];
    for (const view of markers.values()) {
      try { map.removeChild(view.marker); } catch (_) {}
    }
    markers.clear();
    listBox.hidden = true;
    rows.replaceChildren();
    more.hidden = true;
  }

  async function load({ keepOpenId = null, notice = '', isError = false, recenter = true } = {}) {
    label.classList.toggle('off', !checkbox.checked);
    stop();
    if (!checkbox.checked || !allowed()) return;
    const controller = new AbortController();
    request = controller;
    refreshBtn.disabled = true;
    hint.textContent = 'Загружаем точки плитки ОДХ…';
    try {
      const query = isPref() ? '?district=' + encodeURIComponent(district) : '';
      const response = await apiRequest(BASE + '/points' + query, { signal: controller.signal });
      const payload = await response.json();
      if (request !== controller || !allowed() || !checkbox.checked) return;
      points = Array.isArray(payload.points) ? payload.points : [];
      surfaceFeatures = Array.isArray(payload.surface?.features) ? payload.surface.features : [];
      if (Array.isArray(payload.kinds) && payload.kinds.length) kinds = payload.kinds;
      if (Number.isInteger(payload.maxPhotos) && payload.maxPhotos > 0) maxPhotos = payload.maxPhotos;
      count.textContent = points.length.toLocaleString('ru-RU');
      limit = 80;
      listBox.hidden = false;
      updateSummaryHint();
      draw();
      renderList();
      const targetId = keepOpenId || linkedPoint;
      if (targetId) {
        const fromDeepLink = targetId === linkedPoint;
        if (fromDeepLink) linkedPoint = null;
        const target = points.find(p => p.id === targetId);
        if (target) openPoint(target, 19, { notice, isError, recenter });
        else if (fromDeepLink) hint.textContent = `Точка ${targetId} не найдена в этом районе.`;
      }
    } catch (err) {
      if (request !== controller || controller.signal.aborted) return;
      hint.textContent = 'Слой плитки не загружен: ' + err.message;
      checkbox.checked = false;
      label.classList.add('off');
    } finally {
      if (request === controller) request = null;
      refreshBtn.disabled = false;
    }
  }

  checkbox.addEventListener('change', () => { void load(); });
  refreshBtn.addEventListener('click', () => { if (checkbox.checked && allowed()) void load({ keepOpenId: active?.point?.id || null }); });
  search.addEventListener('input', () => { limit = 80; renderList(); });
  filterSelect.addEventListener('change', () => { limit = 80; renderList(); });
  more.addEventListener('click', () => { limit += 80; renderList(); });

  return {
    setVisible(on) {
      section.hidden = !on || !allowed();
      if (!section.hidden && linkedPoint && !checkbox.checked) {
        checkbox.checked = true;
        void load();
      }
      if (section.hidden) {
        stop();
        checkbox.checked = false;
        label.classList.add('off');
        listBox.open = false;
        search.value = '';
        filterSelect.value = 'all';
        points = [];
        surfaceFeatures = [];
        count.textContent = '—';
        hint.textContent = 'Выберите точку плиточного тротуара ОДХ: фото, «Есть / Нет плитки» и фиксация нарушений.';
        if (linkedPoint && !getUser?.()) {
          const shootHintEl = document.getElementById('shootHint');
          if (shootHintEl) {
            shootHintEl.textContent = `Точка ${linkedPoint} (${LAYER_NAME}): войдите как район или префектура, чтобы открыть карточку.`;
          }
        }
      }
    },
  };
};
