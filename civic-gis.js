/* ==========================================================================
   Городской атлас САО · Civic GIS Runtime
   1. Светлая / вечерняя тёмная тема с единым хранением (sao-atlas-theme).
   2. Фирменные векторные пиктограммы для слоёв благоустройства (UI-кит САО).
   3. Сворачиваемая мобильная шторка карт (<= 820px) с полноэкранным режимом.
   ========================================================================== */
(function () {
  'use strict';

  const THEME_KEY = 'sao-atlas-theme';
  const MOON_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
  const SUN_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';
  const CHEV_UP_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m18 15-6-6-6 6"/></svg>';
  const LAYERS_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 2 7l10 5 10-5-10-5z"/><path d="m2 12 10 5 10-5"/><path d="m2 17 10 5 10-5"/></svg>';

  // Векторные пиктограммы объектов городской среды (UI-кит Городского атласа САО)
  const LAYER_ICONS = {
    boundary: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="3" stroke-dasharray="4 3"/></svg>',
    yards: '<svg viewBox="0 0 24 24"><path d="M3 20h18M5 20V8l7-4 7 4v12"/><path d="M9 12h2M13 12h2M9 16h2M13 16h2"/></svg>',
    sections: '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="8" rx="1.5"/><rect x="3" y="13" width="8" height="8" rx="1.5"/><rect x="13" y="13" width="8" height="8" rx="1.5"/></svg>',
    dp: '<svg viewBox="0 0 24 24"><path d="M5 19V7l4-2v14"/><path d="M9 9c3.5 0 5.5 6.5 10 10"/><path d="M3 19h18M5 11h4M5 15h4"/></svg>',
    sp: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M4.6 9h14.8M4.6 15h14.8M12 4a13 13 0 0 1 0 16M12 4a13 13 0 0 0 0 16"/></svg>',
    parking: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="3.5"/><path d="M9.5 16.5v-9h3.4a2.8 2.8 0 0 1 0 5.6H9.5"/></svg>',
    paths: '<svg viewBox="0 0 24 24"><path d="M6 20c0-5 12-5 12-10 0-3-3-5-6-6"/><circle cx="6" cy="20" r="1.5" fill="currentColor"/><circle cx="12" cy="4" r="1.5" fill="currentColor"/></svg>',
    sidewalks: '<svg viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M3.5 14.5h17M9.5 4.5v5M14.5 9.5v5M9.5 14.5v5"/></svg>',
    driveways: '<svg viewBox="0 0 24 24"><path d="M7 20 10 4M17 20 14 4M12 6v2M12 11v2M12 16v2"/></svg>',
    odh: '<svg viewBox="0 0 24 24"><path d="M5 20 9 4M19 20 15 4M12 5v3M12 11v3M12 17v2"/></svg>',
    metro: '<svg viewBox="0 0 24 24"><path d="M4 18 8 6l4 7 4-7 4 12"/><path d="M3 18h4M17 18h4"/></svg>',
    urns: '<svg viewBox="0 0 24 24"><path d="M5 7h14M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/><path d="M7 7l1 12a1.5 1.5 0 0 0 1.5 1.4h5A1.5 1.5 0 0 0 16 19l1-12"/><path d="M10.5 11v5M13.5 11v5"/></svg>',
    mno: '<svg viewBox="0 0 24 24"><rect x="4" y="8" width="16" height="11" rx="2"/><path d="M3 8h18M8 5h8M9 12v4M15 12v4"/></svg>',
    smm: '<svg viewBox="0 0 24 24"><path d="M3 15V7h11v8H3zM14 10h4l3 3v2h-7"/><circle cx="7.5" cy="17.5" r="2"/><circle cx="17.5" cy="17.5" r="2"/></svg>',
    shoot: '<svg viewBox="0 0 24 24"><path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h2l1.4-2h4.2l1.4 2h2A2.5 2.5 0 0 1 20 8.5v9A2.5 2.5 0 0 1 17.5 20h-11A2.5 2.5 0 0 1 4 17.5v-9z"/><circle cx="12" cy="13" r="3.2"/></svg>',
    parks: '<svg viewBox="0 0 24 24"><path d="M12 3 6.5 11h3.2L5.5 17h13l-4.2-6h3.2L12 3z"/><path d="M12 17v4"/></svg>',
    stairs: '<svg viewBox="0 0 24 24"><path d="M4 19h5v-4h5v-4h5V7h1"/></svg>',
    plitka: '<svg viewBox="0 0 24 24"><path d="M12 3 21 8.5 12 14 3 8.5 12 3z"/><path d="m3 13 9 5.5 9-5.5"/><path d="M7.5 5.75 16.5 11.25M16.5 5.75 7.5 11.25"/></svg>'
  };

  function safeStorageGet(key) {
    try { return localStorage.getItem(key); } catch (_) { return null; }
  }
  function safeStorageSet(key, value) {
    try { localStorage.setItem(key, value); } catch (_) { /* ignore private mode */ }
  }

  function currentTheme() {
    const saved = safeStorageGet(THEME_KEY);
    return saved === 'dark' ? 'dark' : 'light';
  }

  function applyTheme(theme) {
    const resolved = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = resolved;
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.setAttribute('content', resolved === 'dark' ? 'dark light' : 'light');
    document.querySelectorAll('.cg-theme-toggle').forEach(syncToggleButton);
  }

  function syncToggleButton(btn) {
    const isDark = document.documentElement.dataset.theme === 'dark';
    btn.setAttribute('aria-pressed', String(isDark));
    btn.setAttribute('aria-label', isDark ? 'Переключить на светлую тему' : 'Включить вечерний тёмный режим');
    btn.title = isDark ? 'Светлая тема' : 'Вечерний режим';
    btn.innerHTML = (isDark ? SUN_SVG : MOON_SVG)
      + '<span class="cg-theme-label">' + (isDark ? 'День' : 'Вечер') + '</span>';
  }

  function toggleTheme() {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    safeStorageSet(THEME_KEY, next);
    applyTheme(next);
  }

  // Применяем сохранённую тему сразу, до отрисовки
  applyTheme(currentTheme());

  function createToggleButton(onDark, wide) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cg-theme-toggle' + (onDark ? ' cg-on-dark' : '') + (wide ? ' cg-theme-wide' : '');
    syncToggleButton(btn);
    btn.addEventListener('click', toggleTheme);
    return btn;
  }

  function mountThemeToggle() {
    if (document.querySelector('.cg-theme-toggle')) return true;

    const slots = [
      { sel: '.topbar-inner', onDark: false, wide: true },
      { sel: '.topbar .session', onDark: true, wide: false, prepend: true },
      { sel: '.topbar .top-actions', onDark: true, wide: false },
      { sel: '.top .top-actions', onDark: true, wide: false },
      { sel: '.pa-session', onDark: true, wide: false },
      { sel: '.topbar-actions', onDark: false, wide: false },
      { sel: '.sidebar .brand', onDark: false, wide: false },
      { sel: 'header.top .account-options', onDark: true, wide: true, prepend: true },
      { sel: '.topbar', onDark: false, wide: false },
      { sel: 'body > header', onDark: false, wide: false },
    ];

    for (const slot of slots) {
      const host = document.querySelector(slot.sel);
      if (!host) continue;
      // На страницах с тёмной шапкой принудительно даём контрастный стиль кнопки
      const isDarkHeader = slot.onDark || Boolean(host.closest('.cg-hero-topbar, body.cg-page-review .topbar, body.cg-page-tpu .topbar, body.cg-page-tpu-review .topbar, body.cg-page-cabinet .top, body.cg-page-dpsp .top, .pa-topbar'));
      const btn = createToggleButton(isDarkHeader, slot.wide);
      if (slot.prepend) host.prepend(btn);
      else host.append(btn);
      return true;
    }

    // Если динамическое приложение (object-maps/index.html) ещё монтирует шапку
    if (document.querySelector('script[type="module"]') && !document.querySelector('header, .sidebar')) {
      return false;
    }

    const floating = createToggleButton(false, false);
    floating.classList.add('cg-floating');
    document.body.append(floating);
    return true;
  }

  function iconKeyForRow(row) {
    const input = row.querySelector('input[type="checkbox"]');
    const dataKey = (input && (input.dataset.key || input.dataset.layer || input.id)) || '';
    if (LAYER_ICONS[dataKey]) return dataKey;
    if (dataKey === 'metro_dts') return 'metro';
    if (dataKey === 'smm_storage') return 'smm';
    if (dataKey === 'shootLayerToggle') return 'shoot';

    const labelEl = row.querySelector('.label') || row;
    const text = (labelEl.textContent || '').toLowerCase();
    if (text.includes('граница')) return 'boundary';
    if (text.includes('дворов') && text.includes('дорож')) return 'paths';
    if (text.includes('дворов')) return 'yards';
    if (text.includes('участк')) return 'sections';
    if (text.includes('детск')) return 'dp';
    if (text.includes('спортив')) return 'sp';
    if (text.includes('парков') && text.includes('территор')) return 'parks';
    if (text.includes('парков') && text.includes('дорож')) return 'parks';
    if (text.includes('автопарк') || text.includes('парковк')) return 'parking';
    if (text.includes('тропинк')) return 'paths';
    if (text.includes('плитк')) return 'plitka';
    if (text.includes('лестниц')) return 'stairs';
    if (text.includes('тротуар')) return 'sidewalks';
    if (text.includes('проезд')) return 'driveways';
    if (text.includes('метро') || text.includes('проходимост')) return 'metro';
    if (text.includes('одх')) return 'odh';
    if (text.includes('урн')) return 'urns';
    if (text.includes('накопления отходов') || text.includes('мно')) return 'mno';
    if (text.includes('смм')) return 'smm';
    if (text.includes('въездн') || text.includes('точк')) return 'shoot';
    return null;
  }

  function enhanceLayerIcons(root) {
    const scope = root || document;
    const rows = scope.querySelectorAll('.layer-row, .layer-toggle');
    rows.forEach(row => {
      const swatch = row.querySelector('.swatch, .layer-swatch');
      if (!swatch || swatch.classList.contains('cg-layer-icon') || swatch.querySelector('svg')) return;
      const key = iconKeyForRow(row);
      if (!key || !LAYER_ICONS[key]) return;
      const inlineBg = swatch.style.background || swatch.style.backgroundColor || '';
      const colorMatch = inlineBg.match(/#[0-9a-fA-F]{3,8}|rgba?\([^)]+\)/);
      const swatchColor = colorMatch ? colorMatch[0] : getComputedStyle(swatch).backgroundColor;
      if (swatchColor && swatchColor !== 'rgba(0, 0, 0, 0)' && swatchColor !== 'transparent') {
        swatch.style.setProperty('--cg-swatch-color', swatchColor);
      }
      swatch.classList.add('cg-layer-icon');
      swatch.setAttribute('aria-hidden', 'true');
      swatch.innerHTML = LAYER_ICONS[key];
    });
  }

  function initMobileSheet() {
    if (!document.body.hasAttribute('data-cg-map-sheet')) return;
    const sidebar = document.querySelector('.sidebar, main.layout > aside, main.app > aside');
    if (!sidebar || sidebar.querySelector('.cg-sheet-handle')) return;

    const handle = document.createElement('button');
    handle.type = 'button';
    handle.className = 'cg-sheet-handle';
    handle.setAttribute('aria-expanded', 'true');
    handle.setAttribute('aria-label', 'Свернуть панель и развернуть карту на весь экран');
    handle.innerHTML =
      '<span class="cg-sheet-handle-pill" aria-hidden="true"></span>'
      + '<span class="cg-sheet-handle-label">' + LAYERS_SVG + '<span>Карта на весь экран</span></span>'
      + '<span class="cg-sheet-handle-chev" aria-hidden="true">' + CHEV_UP_SVG + '</span>';

    const fab = document.createElement('button');
    fab.type = 'button';
    fab.className = 'cg-sheet-fab';
    fab.setAttribute('aria-label', 'Открыть панель слоёв и фильтров');
    fab.innerHTML = LAYERS_SVG + '<span>Слои и панель</span>';

    function setCollapsed(collapsed) {
      document.body.classList.toggle('cg-sheet-collapsed', collapsed);
      handle.setAttribute('aria-expanded', String(!collapsed));
      requestAnimationFrame(() => {
        window.dispatchEvent(new Event('resize'));
      });
    }

    handle.addEventListener('click', () => setCollapsed(true));
    fab.addEventListener('click', () => setCollapsed(false));

    // Жест смахивания вверх на мобильной ручке сворачивает панель к карте
    let startY = 0;
    let startT = 0;
    handle.addEventListener('touchstart', e => {
      if (e.touches.length !== 1) return;
      startY = e.touches[0].clientY;
      startT = Date.now();
    }, { passive: true });
    handle.addEventListener('touchend', e => {
      if (!startT || !e.changedTouches.length) return;
      const dy = startY - e.changedTouches[0].clientY;
      const dt = Math.max(1, Date.now() - startT);
      startT = 0;
      if (dy > 36 || (dy > 18 && dy / dt > 0.14)) {
        setCollapsed(true);
      }
    }, { passive: true });

    sidebar.prepend(handle);
    document.body.append(fab);
  }

  function boot() {
    const mounted = mountThemeToggle();
    enhanceLayerIcons(document);
    initMobileSheet();

    // Наблюдаем за динамически добавляемыми слоями (manifest.json / SPA-шапки)
    const observer = new MutationObserver(() => {
      if (!mounted) mountThemeToggle();
      enhanceLayerIcons(document);
    });
    observer.observe(document.body, { childList: true, subtree: true });

    // Отслеживаем навигацию с клавиатуры в кабинете приёмки (0 мс на горячих клавишах)
    let kbdTimer = 0;
    document.addEventListener('keydown', e => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = e.target && e.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      document.body.classList.add('cg-kbd-nav');
      clearTimeout(kbdTimer);
      kbdTimer = setTimeout(() => document.body.classList.remove('cg-kbd-nav'), 450);
    }, { passive: true });

    window.addEventListener('storage', e => {
      if (e.key === THEME_KEY) applyTheme(e.newValue);
    });
  }

  window.SaoCivicTheme = {
    get: currentTheme,
    set: theme => { safeStorageSet(THEME_KEY, theme === 'dark' ? 'dark' : 'light'); applyTheme(theme); },
    toggle: toggleTheme,
    enhanceLayerIcons,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
