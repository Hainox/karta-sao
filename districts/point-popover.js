// Мини-карточка точки на карте района: окно у самой точки вместо левого меню.
// Карточка — это элемент #card: его наполняют прежние обработчики (точки
// въездных групп, площадки ДП/СП, тротуары), а окно даёт шапку с видом точки,
// компас направления кадра и привязку к месту на карте. На узком экране окно
// становится нижней панелью.
window.createPointPopover = function ({ map, card, mapElement }) {
  const KINDS = {
    entrance: { label: 'Въездная группа', color: '#e0a800' },
    path: { label: 'Пешеходная дорожка', color: '#e07b00' },
    dp: { label: 'Детская площадка', color: '#2e9e52' },
    sp: { label: 'Спортивная площадка', color: '#1f78b4' },
    park: { color: '#007b80', label: 'Парковая территория' },
    idn: { color: '#E63946', label: 'ИДН' },
    sign_1_17: { color: '#1D4ED8', label: 'Знак 1.17' },
    sidewalk: { label: 'Тротуар', color: '#7b4fc9' },
    door: { label: 'Входная группа', color: '#1d3c4f' },
  };
  const narrow = window.matchMedia('(max-width: 820px)');
  const shell = document.createElement('div');
  shell.className = 'pin-pop';
  shell.setAttribute('role', 'dialog');
  shell.setAttribute('aria-labelledby', 'pinTitle');
  shell.innerHTML = `<div class="pin-card">
      <header class="pin-head">
        <svg class="pin-dial" viewBox="0 0 48 48" aria-hidden="true">
          <circle cx="24" cy="24" r="21" class="pin-dial-ring"/>
          <path d="M24 3.5v4M24 40.5v4M3.5 24h4M40.5 24h4" class="pin-dial-ticks"/>
          <text x="24" y="14.2" class="pin-dial-n">С</text>
          <g class="pin-dial-needle"><path d="M24 9 L29.5 25 L24 22.4 L18.5 25 Z"/></g>
          <circle cx="24" cy="24" r="2.6" class="pin-dial-hub"/>
        </svg>
        <div class="pin-titles">
          <p class="pin-kind"></p>
          <h2 id="pinTitle"></h2>
          <p class="pin-sub"></p>
        </div>
        <button type="button" class="pin-close" aria-label="Закрыть карточку">
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/></svg>
        </button>
      </header>
      <div class="pin-body"></div>
    </div>
    <span class="pin-tail" aria-hidden="true"></span>`;
  const $ = (selector) => shell.querySelector(selector);
  // Закрытое окно ждёт в скрытом кармане: прежний код находит #card по id всегда.
  const parking = document.createElement('div');
  parking.hidden = true;
  document.body.append(parking);
  $('.pin-body').append(card);
  parking.append(shell);
  card.classList.add('pin-content');
  // Окно живёт поверх карты: клики, колесо и перетаскивание внутри него
  // не должны ставить точки, масштабировать или двигать карту.
  for (const type of ['click', 'dblclick', 'pointerdown', 'mousedown', 'touchstart', 'wheel', 'contextmenu']) {
    shell.addEventListener(type, (event) => event.stopPropagation(), { passive: type !== 'contextmenu' });
  }
  $('.pin-close').addEventListener('click', () => close());

  let marker = null;
  let holder = null;
  let anchor = null;
  let opened = false;

  function mount() {
    unmount();
    const sheet = narrow.matches;
    shell.classList.toggle('sheet', sheet);
    shell.classList.remove('below', 'sheet-top', 'edit-dock', 'dock-left');
    if (sheet) (mapElement || document.body).append(shell);
    holder = document.createElement('div');
    holder.className = 'pin-anchor';
    if (!sheet) holder.append(shell);
    // На телефоне якорь остаётся на карте, пока карточка стоит у края экрана.
    marker = new (window.saoMapApi || window.ymaps3).YMapMarker({ coordinates: anchor, zIndex: 5000 }, holder);
    map.addChild(marker);
  }

  function unmount() {
    parking.append(shell);
    if (marker) { try { map.removeChild(marker); } catch (_) { /* уже снят */ } marker = null; }
    holder = null;
  }

  /** Окно не вылезает за края карты: открывается туда, где больше места, высота
      подстраивается под это место, по горизонтали окно сдвигается внутрь карты. */
  function fit() {
    if (!opened || !holder) return;
    const sheet = shell.classList.contains('sheet');
    const box = (mapElement || document.body).getBoundingClientRect();
    const point = holder.getBoundingClientRect();
    const pointY = point.top;
    if (!sheet && shell.classList.contains('editing')) {
      const left = point.left - box.left;
      const right = box.right - point.left;
      const dock = Math.max(left, right) >= 344 + 12 + 100;
      shell.classList.toggle('edit-dock', dock);
      shell.classList.toggle('dock-left', dock && left > right);
      const parent = dock ? (mapElement || document.body) : holder;
      if (shell.parentElement !== parent) parent.append(shell);
      if (dock) {
        shell.style.setProperty('--maxh', Math.max(0, box.height - 24) + 'px');
        return;
      }
    }
    // В правке окно отходит от точки дальше: вокруг неё ручка поворота стрелки.
    const gap = shell.classList.contains('editing') ? 100 : 34;
    const above = pointY - box.top - gap;
    const below = box.bottom - pointY - gap;
    const natural = $('.pin-card').scrollHeight;
    if (sheet) {
      const top = below < Math.min(natural, 360) && above > below;
      shell.classList.toggle('sheet-top', top);
      shell.style.setProperty('--maxh', Math.max(0, Math.min(box.height * 0.72, top ? above : below)) + 'px');
      return;
    }
    const flip = above < Math.min(natural, 360) && below > above;
    shell.classList.toggle('below', flip);
    shell.style.setProperty('--maxh', Math.max(180, Math.min(560, flip ? below : above)) + 'px');
    shell.style.setProperty('--dx', '0px');
    const rect = shell.getBoundingClientRect();
    let dx = 0;
    if (rect.left < box.left + 10) dx = box.left + 10 - rect.left;
    else if (rect.right > box.right - 10) dx = box.right - 10 - rect.right;
    shell.style.setProperty('--dx', Math.round(dx) + 'px');
  }

  function setHeading(heading) {
    const dial = $('.pin-dial');
    const value = Number(heading);
    // У SVG нет свойства hidden — только атрибут.
    const none = heading == null || heading === '' || !Number.isFinite(value);
    dial.toggleAttribute('hidden', none);
    if (!none) {
      $('.pin-dial-needle').setAttribute('transform', `rotate(${((value % 360) + 360) % 360} 24 24)`);
      dial.setAttribute('aria-label', `Направление кадра ${Math.round(value)}°`);
    }
  }

  function open({ coordinates, kind, title, subtitle = '', heading = null, editing = false }) {
    const meta = KINDS[kind] || KINDS.entrance;
    shell.style.setProperty('--kind', meta.color);
    $('.pin-kind').textContent = meta.label;
    $('#pinTitle').textContent = title;
    $('.pin-sub').textContent = subtitle;
    $('.pin-sub').hidden = !subtitle;
    setHeading(heading);
    anchor = coordinates;
    opened = true;
    shell.classList.toggle('editing', editing);
    shell.style.removeProperty('--maxh');
    shell.classList.remove('dimmed');
    card.className = 'card open pin-content';
    mount();
    shell.classList.remove('enter');
    void shell.offsetWidth;
    shell.classList.add('enter');
    requestAnimationFrame(fit);
  }

  const closeHandlers = [];
  function close() {
    if (!opened) return;
    opened = false;
    unmount();
    closeHandlers.forEach((fn) => fn());
    if (card.classList.contains('open')) card.className = 'card pin-content';
  }

  // Прежние обработчики закрывают карточку, снимая класс open (Esc, удаление точки).
  new MutationObserver(() => {
    if (opened && !card.classList.contains('open')) close();
    else if (opened) requestAnimationFrame(fit);
  }).observe(card, { attributes: true, attributeFilter: ['class'], childList: true, subtree: true });
  narrow.addEventListener('change', () => { if (opened) { mount(); requestAnimationFrame(fit); } });
  if (mapElement) new ResizeObserver(() => { if (opened) requestAnimationFrame(fit); }).observe(mapElement);

  /** Пока точку тащат, окно прозрачно и не ловит мышь: видно, куда ставить. */
  function setDimmed(on) {
    shell.classList.toggle('dimmed', Boolean(on));
  }

  /** Точку перенесли — окно встаёт у её нового места. */
  function setAnchor(coordinates) {
    if (!opened || !Array.isArray(coordinates)) return;
    anchor = coordinates;
    if (marker) marker.update({ coordinates });
    requestAnimationFrame(fit);
  }

  return { open, close, setHeading, setDimmed, setAnchor, onClose: (fn) => closeHandlers.push(fn), reposition: () => requestAnimationFrame(fit), isOpen: () => opened };
};
