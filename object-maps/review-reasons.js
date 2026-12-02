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
  const keyOf = text => String(text).toLowerCase().replace(/ё/g,'е').replace(/\s+/g,' ').replace(/[\s.!,;:]+$/u,'').trim();
  function history(scope, load) {
    const old = historyCache.get(scope);
    if (old && Date.now()-old.at < 15000) return old.promise;
    const promise = Promise.resolve().then(() => load(scope)).catch(() => { if(historyCache.get(scope)?.promise===promise)historyCache.delete(scope); return []; });
    historyCache.set(scope,{at:Date.now(),promise});
    return promise;
  }
  function attach(textarea, { scope = "general", load } = {}) {
    if (!textarea || textarea.previousElementSibling?.classList.contains('review-reason-picker')) return;
    const select = document.createElement('select');
    select.className = 'review-reason-picker';
    select.setAttribute('aria-label', 'Частые причины возврата');
    select.style.cssText = 'display:block;width:100%;margin:0 0 6px;padding:8px 9px;border:1px solid #cbd8cf;border-radius:8px;background:#fff;color:inherit;font:inherit;font-size:13px';
    const head = new Option('Частые причины — выберите, текст можно дополнить…', '');
    select.append(head);
    textarea.before(select);
    function populate(list) {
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
      select.append(standard);if(current&&[...select.options].some(o=>o.value===current))select.value=current;
    }
    populate([]);
    if(typeof load==='function'){
      const refresh=()=>history(scope,load).then(list=>{if(select.isConnected)populate(list);});
      refresh();select.addEventListener('focus',refresh);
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

  window.ReviewReasons = { attach, defaults: DEFAULTS, forScope };
}());
