// Типовые причины возврата фото по виду объекта; прежняя история не меняется.
//   ReviewReasons.attach(textarea, { scope: "yard-paths" });
(function () {
  'use strict';
  // Только типовые замечания текущего объекта. Общая история возвратов
  // не подходит для ранжирования разных видов оцифровки.
  const COMMON = [
    'Неудовлетворительное санитарное состояние — выполните уборку и повторите фото',
    'Не тот объект или адрес — сфотографируйте назначенный объект',
    'Некачественное фото — переснимите чётко, без размытия, засветов и затемнения',
    'Объект не попал в кадр целиком — нужен обзорный снимок',
    'Объект перекрыт машинами, людьми или другими препятствиями',
    'Фото неактуальное или повторное — сделайте новый снимок',
    'Фото перевёрнуто или завалено — исправьте ракурс',
  ];
  const WINTER = [
    'Не очищено от снега — выполните очистку и повторите фото',
    'Наличие наледи — устраните наледь и повторите фото',
    'Наличие мусора — уберите мусор и повторите фото',
  ];
  const DIRECTION = 'Неверное направление съёмки — переснимите по стрелке на карте';
  const PATH = [
    'Не видна дорожка по всей ширине и длине обследуемого участка',
    'Снята только часть покрытия — необходим обзорный кадр дорожки',
    DIRECTION, ...WINTER,
  ];
  const PARKING = [
    'Фото должно быть сделано с противоположного тротуара, напротив парковки',
    'Не видны парковочные карманы или границы парковочной зоны',
    'Не видно состояние парковочного покрытия',
    'Не видна парковочная разметка, если она предусмотрена',
    ...WINTER,
  ];
  const SCOPES = {
    entrances: [
      'Не видна въездная группа целиком, включая проезд',
      'Не видны подходы или примыкание проезда к дороге',
      'Не видно состояние покрытия въезда',
      ...WINTER,
    ],
    playgrounds: [
      'Не видна площадка целиком — нужен общий план',
      'Не видны игровые или спортивные элементы площадки',
      'Не видно состояние покрытия площадки',
      'Фото не соответствует назначенной детской или спортивной площадке',
      ...WINTER,
    ],
    sidewalks: [
      'Не виден тротуар по всей ширине и длине обследуемого участка',
      'Снят проезд вместо тротуара — сфотографируйте назначенный тротуар',
      'Не видно состояние покрытия и подходов к тротуару',
      DIRECTION, ...WINTER,
    ],
    'odh-sidewalks': [
      'Не виден тротуар вдоль объекта дорожного хозяйства целиком',
      'Снята проезжая часть вместо тротуара',
      'Не видно состояние покрытия тротуара и примыканий',
      DIRECTION, ...WINTER,
    ],
    'yard-paths': [
      'Снят соседний объект вместо назначенной дворовой дорожки',
      ...PATH,
    ],
    stairs: [
      'Лестница снята не целиком — покажите весь лестничный марш',
      'Не видны все ступени, верхняя и нижняя площадки или подходы',
      'Ступени закрыты снегом — очистите лестницу и повторите фото',
      'На ступенях или подходах имеется наледь — устраните и переснимите',
      'Лестница загрязнена — очистите ступени и подходы от мусора',
      'Неверный ракурс — снимите лестницу обзорно, чтобы можно было оценить её состояние',
    ],
    parks: [
      'Снят соседний участок вместо назначенной точки парковой территории',
      'Не виден обзор обследуемого участка парка и его благоустройства',
      'Не видно состояние дорожек и прилегающей территории',
      DIRECTION, ...WINTER,
    ],
    tpu: [
      'Не виден назначенный участок ТПУ — нужен обзорный снимок',
      'Не видны пешеходные подходы и зона прохода',
      'Не видно состояние покрытия территории ТПУ',
      ...WINTER,
    ],
    parking: PARKING,
    pocket: PARKING,
    stop: [
      'Остановка не попала в кадр целиком',
      'Не видно состояние посадочной площадки и подходов',
      'Не виден остановочный павильон или указатель остановки',
      ...WINTER,
    ],
    pp: [
      'Пешеходный переход не попал в кадр целиком',
      'Не видны подходы к пешеходному переходу',
      'Не видна разметка или состояние покрытия перехода',
      ...WINTER,
    ],
    entrance: [
      'Не виден вход в подъезд целиком',
      'Не видны входная площадка и подходы к подъезду',
      'Не видно состояние ступеней или входного покрытия',
      'Не виден номер подъезда, если он предусмотрен',
      ...WINTER,
    ],
  };
  function forScope(scope) {
    const specific = Object.hasOwn(SCOPES, scope) ? SCOPES[scope] : [];
    return [...new Set([COMMON[0], ...specific, ...COMMON.slice(1)])]
      .map(text => ({text, count: 0}));
  }
  const DEFAULTS = forScope('general');

  /** Ставит список над полем комментария. Выбор дописывает причину в поле, текст можно поправить. */
  const historyCache = new Map();
  const attachments = new WeakMap();
  let hintSequence = 0;
  const keyOf = text => String(text).toLowerCase().replace(/ё/g,'е').replace(/\s+/g,' ').replace(/[\s.!,;:]+$/u,'').trim();
  function history(scope, load) {
    const old = historyCache.get(scope);
    if (old && Date.now()-old.at < 15000) return old.promise;
    const promise = Promise.resolve().then(() => load(scope)).catch(() => { if(historyCache.get(scope)?.promise===promise)historyCache.delete(scope); return []; });
    historyCache.set(scope,{at:Date.now(),promise});
    return promise;
  }
  function attach(textarea, { scope = "general", load, onSubmit, onCancel, enabled = () => true } = {}) {
    if (!textarea || textarea.previousElementSibling?.classList.contains('review-reason-picker')) return;
    const select = document.createElement('select');
    let locked = false, heldChoice = '';
    attachments.set(textarea, { select, enabled });
    // С момента начала ввода номера причин не меняются из-за позднего ответа API.
    const lockOrder = () => { locked = true; };
    select.addEventListener('focus', lockOrder);
    textarea.addEventListener('focus', lockOrder);
    select.className = 'review-reason-picker';
    select.setAttribute('aria-label', 'Частые причины возврата');
    select.style.cssText = 'display:block;width:100%;margin:0 0 6px;padding:8px 9px;border:1px solid #cbd8cf;border-radius:8px;background:#fff;color:inherit;font:inherit;font-size:13px';
    const head = new Option('Частые причины — выберите, текст можно дополнить…', '');
    select.append(head);
    const hint = document.createElement('small');
    hint.className = 'review-reason-hotkeys';
    hint.id = 'review-reason-keys-' + (++hintSequence);
    hint.textContent = '1–9 — выбрать причину · Alt+↓ — раскрыть список · Tab — свой комментарий' + (onSubmit ? ' · Ctrl+Enter — отправить' : '') + (onCancel ? ' · Esc — отменить' : '') + '. Цифры в комментарии вводятся как обычно.';
    hint.style.cssText = 'display:block;margin:0 0 6px;font-size:12px;line-height:1.45;color:#526c61';
    select.setAttribute('aria-describedby', hint.id);
    textarea.before(hint, select);
    function populate(list) {
      if (locked) return;
      const current = select.value;
      const used = new Set();
      select.replaceChildren(head);
      const learned = document.createElement('optgroup'); learned.label = 'Часто используемые в этой оцифровке';
      for (const row of Array.isArray(list)?list:[]) {
        const text = String(row?.text || '').trim(), count=Number(row?.count)||0, key=keyOf(text);
        if (!key || count<2 || used.has(key)) continue;
        used.add(key); learned.append(new Option(text+' · '+count+' раз(а)', text));
      }
      if(learned.childElementCount)select.append(learned);
      const standard = document.createElement('optgroup');standard.label='Типовые причины';
      for(const {text} of forScope(scope)){
        const key=keyOf(text);if(used.has(key))continue;used.add(key);standard.append(new Option(text,text));
      }
      select.append(standard);
      [...select.options].filter(option => option.value).slice(0, 9).forEach((option, index) => { option.text = (index + 1) + ' — ' + option.text; });
      if(current&&[...select.options].some(o=>o.value===current))select.value=current;
    }
    populate([]);
    if(typeof load==='function'){
      const refresh=()=>history(scope,load).then(list=>{if(select.isConnected)populate(list);});
      refresh();select.addEventListener('focus',refresh);
    }
    function keys(event) {
      if (event.defaultPrevented || event.isComposing || !enabled() || textarea.disabled || select.disabled) return;
      if (heldChoice === event.code && event.repeat) { event.preventDefault(); return; }
      if (!event.repeat) heldChoice = '';
      if (event.code === 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey && onCancel) {
        event.preventDefault(); event.stopPropagation(); if (!event.repeat) onCancel(); return;
      }
      if (['Enter', 'NumpadEnter'].includes(event.code) && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && onSubmit) {
        event.preventDefault(); event.stopPropagation();
        if (event.repeat) return;
        if (!textarea.value.trim()) { textarea.focus(); return; }
        onSubmit(); return;
      }
      if (event.target !== select || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const digit = /^(Digit|Numpad)[1-9]$/.test(event.code) ? Number(event.code.at(-1)) : 0;
      if (!digit || (event.code.startsWith('Numpad') && event.key !== String(digit))) return;
      const option = [...select.options].filter(option => option.value)[digit - 1];
      if (!option) return;
      event.preventDefault(); event.stopPropagation();
      if (event.repeat) return;
      heldChoice = event.code; select.value = option.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    for (const control of [select, textarea]) {
      control.addEventListener('keydown', keys);
      control.addEventListener('keyup', event => { if (event.code === heldChoice) heldChoice = ''; });
    }
    select.addEventListener('change', () => {
      const text = select.value;
      select.value = '';
      if (!text) return;
      const current = textarea.value.trim();
      if (!current.toLowerCase().includes(text.toLowerCase())) textarea.value = current ? `${current}; ${text}` : text;
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      textarea.focus();
    });
  }

  function focus(textarea) {
    const attached = attachments.get(textarea);
    if (attached?.select.isConnected && !attached.select.disabled && attached.enabled()) attached.select.focus();
    else textarea?.focus();
  }

  window.ReviewReasons = { attach, focus, defaults: DEFAULTS, forScope };
}());
