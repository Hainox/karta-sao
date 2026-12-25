(function () {
  'use strict';

  const API_BASE = '/api/object-photo-points/plitka';
  const DISTRICT_SLUGS = {
    'Аэропорт': 'aeroport', 'Беговой': 'begovoy', 'Бескудниковский': 'beskudnikovskiy',
    'Войковский': 'voykovskiy', 'Восточное Дегунино': 'vostochnoe-degunino',
    'Головинский': 'golovinskiy', 'Дмитровский': 'dmitrovskiy',
    'Западное Дегунино': 'zapadnoe-degunino', 'Коптево': 'koptevo',
    'Левобережный': 'levoberezhnyy', 'Молжаниновский': 'molzhaninovskiy',
    'Савеловский': 'savelovskiy', 'Сокол': 'sokol', 'Тимирязевский': 'timiryazevskiy',
    'Ховрино': 'hovrino', 'Хорошевский': 'horoshevskiy',
  };
  const STATE_LABELS = { empty: 'Без фото', pending: 'На проверке', rework: 'На доработке', accepted: 'Принято' };
  const PAV_LABELS = { none: 'Нет', pending: 'На проверке', confirmed: 'Подтверждено', dismissed: 'Отклонено' };

  const make = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const fmt = ts => ts ? new Date(ts).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
  const norm = s => String(s || '').toLowerCase().replaceAll('ё', 'е');

  function createThumbQueue(api, maxConcurrent = 2) {
    let active = 0;
    const queue = [];
    let destroyed = false;
    function pump() {
      while (!destroyed && active < maxConcurrent && queue.length) {
        const job = queue.shift();
        active++;
        job().finally(() => { active--; pump(); });
      }
    }
    return {
      enqueue(path, targetEl, label, onBlobUrl, openViewer) {
        queue.push(async () => {
          for (let attempt = 0; attempt < 3; attempt++) {
            if (destroyed) return;
            try {
              const r = await api.request(path);
              const blob = await r.blob();
              if (destroyed) return;
              const url = URL.createObjectURL(blob);
              onBlobUrl(url);
              const img = document.createElement('img');
              img.src = url;
              img.alt = label;
              targetEl.replaceChildren(img);
              if (openViewer) targetEl.onclick = () => openViewer(url, label);
              return;
            } catch {
              if (attempt < 2) await new Promise(res => setTimeout(res, 400 * (attempt + 1)));
            }
          }
          if (!destroyed) targetEl.textContent = 'Не загрузилось';
        });
        pump();
      },
      destroy() { destroyed = true; queue.length = 0; },
    };
  }

  window.initPlitkaReviewTab = function ({ root, api, openViewer }) {
    const state = {
      data: null,
      subtab: 'points', // points | pavement | issues | summary
      statusTab: 'pending', // pending | rework | accepted | all
      district: '',
      search: '',
      activePointId: null,
      detailNotice: '',
      listNotice: '',
      busy: false,
      urls: [],
      thumbQueue: null,
    };

    function clearMedia() {
      if (state.thumbQueue) { state.thumbQueue.destroy(); state.thumbQueue = null; }
      state.urls.forEach(URL.revokeObjectURL);
      state.urls = [];
    }

    async function fetchQueue() {
      const r = await api.request(`${API_BASE}/review/queue`, { cache: 'no-store' });
      state.data = await r.json();
    }

    async function load() {
      root.replaceChildren(make('div', 'pr-empty', 'Загружаем очередь плитки с карт районов…'));
      try {
        await fetchQueue();
        render();
      } catch (err) {
        root.replaceChildren(make('div', 'pr-empty error', 'Не удалось загрузить очередь плитки: ' + (err.message || err)));
      }
    }

    async function post(path, body) {
      const r = await api.request(`${API_BASE}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return r.json();
    }

    function filterPoints() {
      const pts = state.data?.points || [];
      const q = norm(state.search);
      return pts.filter(p => {
        if (state.district && p.district !== state.district) return false;
        if (q && !norm([p.id, p.address, p.odh_id, p.asu_id, p.district].join(' ')).includes(q)) return false;
        if (state.subtab === 'pavement') return p.missing;
        if (state.statusTab !== 'all' && p.review_status !== state.statusTab) return false;
        return true;
      });
    }

    function filterIssues() {
      const list = state.data?.issues || [];
      const q = norm(state.search);
      return list.filter(i => {
        if (state.district && i.district !== state.district) return false;
        if (q && !norm([i.point, i.address, i.kind, i.district, i.id].join(' ')).includes(q)) return false;
        return true;
      });
    }

    function decisionQueue() {
      const pts = filterPoints();
      if (state.subtab === 'pavement') {
        const unreviewed = pts.filter(p => p.pavement_status === 'pending');
        if (unreviewed.length) return unreviewed;
      }
      return pts;
    }

    function nextPointAfter(id) {
      const queue = decisionQueue();
      if (!queue.length) return null;
      const idx = queue.findIndex(p => p.id === id);
      if (idx < 0) return queue[0].id === id ? null : queue[0];
      const next = queue[(idx + 1) % queue.length];
      return next && next.id !== id ? next : null;
    }

    async function submitDecision(pointId, action) {
      if (state.busy) return;
      const nextBefore = nextPointAfter(pointId);
      state.busy = true;
      let next = null;
      try {
        await action();
        await fetchQueue();
        const queue = decisionQueue();
        next = (nextBefore && queue.find(p => p.id === nextBefore.id))
          || queue.find(p => p.id !== pointId)
          || null;
      } finally {
        state.busy = false;
      }
      if (next) {
        state.activePointId = next.id;
        state.detailNotice = `Решение по ${pointId} сохранено — открыта следующая точка.`;
        state.listNotice = '';
        render();
        window.scrollTo({ top: 0 });
      } else {
        state.activePointId = null;
        state.detailNotice = '';
        state.listNotice = `Решение по ${pointId} сохранено. В текущей очереди больше нет других точек.`;
        render();
        window.scrollTo({ top: 0 });
      }
    }

    function renderDetail(point) {
      clearMedia();
      state.thumbQueue = createThumbQueue(api, 2);
      const wrap = make('div', 'pr-detail');
      const head = make('div', 'pr-detail-head');
      const left = make('div');
      const back = make('button', 'secondary', '← К списку точек');
      back.type = 'button';
      back.onclick = () => { state.activePointId = null; state.detailNotice = ''; render(); };
      left.append(back);
      left.append(make('h3', '', `${point.id} · ${point.address || 'Без адреса'}`));
      left.append(make('div', 'meta', `${point.district} · ${point.surface || 'Плитка'}${point.photo_created ? ' · фото ' + fmt(point.photo_created) : ''}`));
      const right = make('div', 'pr-head-actions');
      const skipBtn = make('button', 'secondary', 'Пропустить →');
      skipBtn.type = 'button';
      const statusMsg = make('p', 'status', state.detailNotice || '');
      state.detailNotice = '';
      statusMsg.setAttribute('role', 'status');
      skipBtn.onclick = () => {
        if (state.busy) return;
        const next = nextPointAfter(point.id);
        if (next) {
          state.activePointId = next.id;
          state.detailNotice = '';
          render();
          window.scrollTo({ top: 0 });
        } else {
          statusMsg.textContent = 'Других точек в этой очереди нет.';
          statusMsg.classList.remove('error');
        }
      };
      right.append(skipBtn);
      const slug = DISTRICT_SLUGS[point.district];
      if (slug) {
        const mapLink = make('a', 'secondary', 'Точка на карте района →');
        mapLink.href = `${slug}.html?plitka=${encodeURIComponent(point.id)}`;
        mapLink.target = '_blank';
        mapLink.rel = 'noopener';
        right.append(mapLink);
      }
      head.append(left, right);
      wrap.append(head);

      wrap.append(statusMsg);

      // Фотографии точки
      const photoCard = make('div', 'pr-card');
      const pills = make('div', 'pr-pills');
      pills.append(make('span', 'pr-pill ' + point.review_status, STATE_LABELS[point.review_status] || point.review_status));
      pills.append(make('span', 'pr-pill src', 'Карта района'));
      if (point.photo_count) pills.append(make('span', 'pr-pill empty', `Фото: ${point.photo_count}`));
      photoCard.append(make('h4', '', 'Фотофиксация участка'), pills);
      if (point.review_reason) {
        photoCard.append(make('p', 'comment', 'Причина возврата: ' + point.review_reason));
      }
      if (point.photo_created) {
        const grid = make('div', 'pr-photos');
        const ids = point.photo_ids?.length ? point.photo_ids : ['legacy'];
        ids.forEach((pid, idx) => {
          const btn = make('button', 'pr-photo', 'Загрузка…');
          btn.type = 'button';
          grid.append(btn);
          const url = `${API_BASE}/points/${encodeURIComponent(point.id)}/photos/${encodeURIComponent(pid)}`;
          state.thumbQueue.enqueue(url, btn, `${point.id} · фото ${idx + 1}`, u => state.urls.push(u), openViewer);
        });
        photoCard.append(grid);

        const actions = make('div', 'pr-review-actions');
        const acceptBtn = make('button', 'primary', 'Принять фото');
        acceptBtn.type = 'button';
        acceptBtn.disabled = state.busy;
        const reworkToggle = make('button', 'danger', 'Вернуть на доработку');
        reworkToggle.type = 'button';
        const rejectBox = make('div', 'pr-reject-box');
        rejectBox.hidden = true;
        const reasonSel = make('select');
        reasonSel.append(new Option('Выберите типовую причину…', ''));
        (state.data?.reasons || []).forEach(r => reasonSel.append(new Option(r, r)));
        const reasonText = make('textarea');
        reasonText.placeholder = 'Комментарий / причина возврата (от 3 знаков)…';
        reasonSel.onchange = () => { if (reasonSel.value) reasonText.value = reasonSel.value; };
        const sendRework = make('button', 'danger', 'Отправить на доработку');
        sendRework.type = 'button';
        acceptBtn.onclick = async () => {
          if (state.busy) return;
          acceptBtn.disabled = reworkToggle.disabled = sendRework.disabled = true;
          statusMsg.classList.remove('error');
          statusMsg.textContent = 'Сохраняем…';
          try {
            await submitDecision(point.id, () => post(`/points/${encodeURIComponent(point.id)}/review/photo`, { status: 'accepted', photoCreated: point.photo_created }));
          } catch (err) {
            statusMsg.textContent = err.message || 'Ошибка сохранения';
            statusMsg.classList.add('error');
            acceptBtn.disabled = reworkToggle.disabled = sendRework.disabled = false;
          }
        };
        sendRework.onclick = async () => {
          if (state.busy) return;
          const reason = reasonText.value.trim();
          if (reason.length < 3) { statusMsg.textContent = 'Укажите причину возврата (от 3 знаков).'; statusMsg.classList.add('error'); return; }
          acceptBtn.disabled = reworkToggle.disabled = sendRework.disabled = true;
          statusMsg.classList.remove('error');
          statusMsg.textContent = 'Отправляем на доработку…';
          try {
            await submitDecision(point.id, () => post(`/points/${encodeURIComponent(point.id)}/review/photo`, { status: 'rework', reason, photoCreated: point.photo_created }));
          } catch (err) {
            statusMsg.textContent = err.message || 'Ошибка сохранения';
            statusMsg.classList.add('error');
            acceptBtn.disabled = reworkToggle.disabled = sendRework.disabled = false;
          }
        };
        reworkToggle.onclick = () => { rejectBox.hidden = !rejectBox.hidden; };
        rejectBox.append(reasonSel, reasonText, sendRework);
        actions.append(acceptBtn, reworkToggle);
        photoCard.append(actions, rejectBox);
      } else {
        photoCard.append(make('p', 'status', 'Фотография ещё не загружена.'));
      }
      wrap.append(photoCard);

      // Отметка «Нет плитки»
      if (point.missing) {
        const pCard = make('div', 'pr-card');
        pCard.append(make('h4', '', `Отметка «Нет плитки» · ${PAV_LABELS[point.pavement_status] || point.pavement_status}`));
        if (point.pavement_reason) pCard.append(make('p', 'comment', point.pavement_reason));
        const pActions = make('div', 'pr-review-actions');
        const confirmBtn = make('button', 'primary', 'Подтвердить «Нет плитки»');
        confirmBtn.type = 'button';
        const dismissBtn = make('button', 'danger', 'Отклонить отметку');
        dismissBtn.type = 'button';
        const dBox = make('div', 'pr-reject-box'); dBox.hidden = true;
        const dText = make('textarea'); dText.placeholder = 'Причина отклонения отметки «Нет плитки» (от 3 знаков)…';
        const dSend = make('button', 'danger', 'Подтвердить отклонение'); dSend.type = 'button';
        confirmBtn.onclick = async () => {
          if (state.busy) return;
          confirmBtn.disabled = dismissBtn.disabled = dSend.disabled = true;
          statusMsg.classList.remove('error');
          statusMsg.textContent = 'Сохраняем…';
          try {
            await submitDecision(point.id, () => post(`/points/${encodeURIComponent(point.id)}/review/pavement`, { status: 'confirmed', revision: point.flag_revision }));
          } catch (err) {
            statusMsg.textContent = err.message || 'Ошибка сохранения';
            statusMsg.classList.add('error');
            confirmBtn.disabled = dismissBtn.disabled = dSend.disabled = false;
          }
        };
        dSend.onclick = async () => {
          if (state.busy) return;
          const reason = dText.value.trim();
          if (reason.length < 3) { statusMsg.textContent = 'Укажите причину отклонения.'; statusMsg.classList.add('error'); return; }
          confirmBtn.disabled = dismissBtn.disabled = dSend.disabled = true;
          statusMsg.classList.remove('error');
          statusMsg.textContent = 'Сохраняем…';
          try {
            await submitDecision(point.id, () => post(`/points/${encodeURIComponent(point.id)}/review/pavement`, { status: 'dismissed', reason, revision: point.flag_revision }));
          } catch (err) {
            statusMsg.textContent = err.message || 'Ошибка сохранения';
            statusMsg.classList.add('error');
            confirmBtn.disabled = dismissBtn.disabled = dSend.disabled = false;
          }
        };
        dismissBtn.onclick = () => { dBox.hidden = !dBox.hidden; };
        dBox.append(dText, dSend);
        pActions.append(confirmBtn, dismissBtn);
        pCard.append(pActions, dBox);
        wrap.append(pCard);
      }

      // Нарушения по точке
      const pIssues = (state.data?.issues || []).filter(i => i.point === point.id);
      if (pIssues.length) {
        const iCard = make('div', 'pr-card');
        iCard.append(make('h4', '', `Нарушения на участке (${pIssues.length})`));
        pIssues.forEach(iss => {
          const row = make('div', 'pr-card');
          const ipills = make('div', 'pr-pills');
          ipills.append(make('span', 'pr-pill ' + (iss.closed ? 'accepted' : 'issue'), iss.closed ? 'Устранено' : 'Открыто'));
          ipills.append(make('span', 'meta', `№${iss.id} · ${fmt(iss.created)}`));
          row.append(ipills, make('strong', '', iss.kind));
          const iphotos = make('div', 'pr-photos');
          const pids = iss.photo_ids?.length ? iss.photo_ids : (iss.photo_created ? ['legacy'] : []);
          pids.forEach((pid, idx) => {
            const btn = make('button', 'pr-photo', 'Загрузка…');
            btn.type = 'button';
            iphotos.append(btn);
            const url = `${API_BASE}/points/${encodeURIComponent(point.id)}/issues/${encodeURIComponent(iss.id)}/photos/${encodeURIComponent(pid)}`;
            state.thumbQueue.enqueue(url, btn, `Нарушение №${iss.id} · фото ${idx + 1}`, u => state.urls.push(u), openViewer);
          });
          if (pids.length) row.append(iphotos);
          const toggle = make('button', iss.closed ? 'secondary' : 'primary', iss.closed ? 'Вернуть в открытые' : 'Отметить устранённым');
          toggle.type = 'button';
          toggle.onclick = async () => {
            try {
              await post(`/points/${encodeURIComponent(point.id)}/review/issues/${encodeURIComponent(iss.id)}/status`, { closed: !iss.closed });
              await load();
            } catch (err) { statusMsg.textContent = err.message; statusMsg.classList.add('error'); }
          };
          row.append(toggle);
          iCard.append(row);
        });
        wrap.append(iCard);
      }

      root.replaceChildren(wrap);
    }

    function render() {
      if (!state.data) return;
      if (state.activePointId) {
        const pt = (state.data.points || []).find(p => p.id === state.activePointId);
        if (pt) return renderDetail(pt);
        state.activePointId = null;
      }
      clearMedia();
      state.thumbQueue = createThumbQueue(api, 2);

      const c = state.data.counts || {};
      const wrap = make('div', 'pr-wrap');

      const head = make('div', 'pr-head');
      const hLeft = make('div');
      hLeft.append(make('h2', '', 'Тротуары ОДХ (Плитка) · приёмка с карт районов'));
      hLeft.append(make('p', '', 'Здесь отображаются только снимки, отметки «Нет плитки» и нарушения, отправленные с карт районов. Отдельная карта принимается в отдельном кабинете.'));
      const hActions = make('div', 'pr-head-actions');
      const exportBtn = make('button', 'secondary', 'Excel: свод по фото');
      exportBtn.type = 'button';
      exportBtn.onclick = async () => {
        exportBtn.disabled = true;
        const prevText = exportBtn.textContent;
        exportBtn.textContent = 'Готовим свод…';
        try {
          const r = await api.request(`${API_BASE}/review/report.xlsx`);
          const blob = await r.blob();
          const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow' }).format(new Date());
          const cd = r.headers.get('content-disposition') || '';
          const mUtf = cd.match(/filename\*=UTF-8''([^;]+)/i);
          const mAsc = cd.match(/filename="([^"]+)"/);
          const name = mUtf ? decodeURIComponent(mUtf[1]) : (mAsc ? mAsc[1] : `Svod_foto_plitka_karty_raionov_SAO_${day}.xlsx`);
          const href = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = href;
          a.download = name;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(href), 1500);
        } catch (err) {
          alert('Не удалось скачать свод Excel: ' + (err.message || err));
        } finally {
          exportBtn.disabled = false;
          exportBtn.textContent = prevText;
        }
      };
      const exportPptxBtn = make('button', 'secondary', state.district ? `Презентация: ${state.district} (.pptx)` : 'Презентация нарушений (.pptx)');
      exportPptxBtn.type = 'button';
      exportPptxBtn.onclick = async () => {
        exportPptxBtn.disabled = true;
        const prevText = exportPptxBtn.textContent;
        exportPptxBtn.textContent = 'Готовим .pptx…';
        try {
          const qs = state.district ? `?district=${encodeURIComponent(state.district)}` : '';
          const r = await api.request(`${API_BASE}/review/issues.pptx${qs}`);
          const blob = await r.blob();
          const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow' }).format(new Date());
          const cd = r.headers.get('content-disposition') || '';
          const mUtf = cd.match(/filename\*=UTF-8''([^;]+)/i);
          const mAsc = cd.match(/filename="([^"]+)"/);
          const name = mUtf ? decodeURIComponent(mUtf[1]) : (mAsc ? mAsc[1] : `Narusheniya_plitka_karty_raionov_SAO_${day}.pptx`);
          const href = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = href;
          a.download = name;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(href), 1500);
        } catch (err) {
          alert('Не удалось сформировать презентацию: ' + (err.message || err));
        } finally {
          exportPptxBtn.disabled = false;
          exportPptxBtn.textContent = prevText;
        }
      };
      const refreshBtn = make('button', 'primary', '↻ Обновить');
      refreshBtn.type = 'button';
      refreshBtn.onclick = load;
      const extLink = make('a', 'secondary', 'Кабинет отдельной карты ↗');
      extLink.href = 'https://obhod-sao.ru/api/plitka/review/';
      extLink.target = '_blank';
      extLink.rel = 'noopener';
      hActions.append(exportBtn, exportPptxBtn, refreshBtn, extLink);
      head.append(hLeft, hActions);
      wrap.append(head);

      if (state.listNotice) {
        const noteEl = make('p', 'status', state.listNotice);
        noteEl.setAttribute('role', 'status');
        wrap.append(noteEl);
        state.listNotice = '';
      }

      const subtabs = make('div', 'pr-subtabs');
      [
        ['points', 'Точки съёмки', null],
        ['pavement', 'Нет плитки', c.missing || 0],
        ['issues', 'Нарушения', c.issues_open || 0],
        ['summary', 'Сводка по районам', null],
      ].forEach(([id, label, badge]) => {
        const b = make('button', 'pr-subtab' + (state.subtab === id ? ' active' : ''), label);
        b.type = 'button';
        if (badge !== null) b.append(make('span', 'pr-badge' + (id === 'issues' && badge ? ' warn' : ''), String(badge)));
        b.onclick = () => { state.subtab = id; render(); };
        subtabs.append(b);
      });
      wrap.append(subtabs);

      const countsEl = make('div', 'pr-counts');
      [
        ['pending', c.pending || 0, 'на проверке'],
        ['rework', c.rework || 0, 'на доработке'],
        ['accepted', c.accepted || 0, 'принято'],
        ['issues', c.issues_open || 0, 'нарушений открыто'],
        ['missing', c.missing || 0, 'нет плитки'],
      ].forEach(([cls, val, lbl]) => {
        const box = make('div', 'pr-count ' + cls);
        box.append(make('strong', '', Number(val).toLocaleString('ru-RU')), make('span', '', lbl));
        countsEl.append(box);
      });
      wrap.append(countsEl);

      if (state.subtab !== 'summary') {
        const toolbar = make('div', 'pr-toolbar');
        const dLabel = make('label', '', 'Район');
        const dSel = make('select');
        dSel.append(new Option('Все районы САО', ''));
        Object.keys(DISTRICT_SLUGS).sort((a, b) => a.localeCompare(b, 'ru')).forEach(d => dSel.append(new Option(d, d)));
        dSel.value = state.district;
        dSel.onchange = () => { state.district = dSel.value; render(); };
        dLabel.append(dSel);
        const sLabel = make('label', 'grow', 'Поиск');
        const sInp = make('input');
        sInp.type = 'search';
        sInp.placeholder = 'ID точки, адрес или нарушение';
        sInp.value = state.search;
        sInp.oninput = () => { state.search = sInp.value; render(); };
        sLabel.append(sInp);
        toolbar.append(dLabel, sLabel);
        if (state.subtab === 'points') {
          const chips = make('div', 'pr-chips');
          [['pending', 'На проверке'], ['rework', 'На доработке'], ['accepted', 'Принято'], ['all', 'Все']].forEach(([t, lbl]) => {
            const cb = make('button', 'tab' + (state.statusTab === t ? ' active' : ''), lbl);
            cb.type = 'button';
            cb.onclick = () => { state.statusTab = t; render(); };
            chips.append(cb);
          });
          toolbar.append(chips);
        }
        wrap.append(toolbar);
      }

      if (state.subtab === 'summary') {
        const tw = make('div', 'pr-table-wrap');
        const tbl = make('table', 'pr-table');
        const thead = make('thead');
        const htr = make('tr');
        ['Район', 'Всего (с карт)', 'На проверке', 'Принято', 'Доработка', 'Нет плитки', 'Наруш. откр.', 'Наруш. закр.'].forEach(h => htr.append(make('th', '', h)));
        thead.append(htr);
        const tbody = make('tbody');
        const tot = { total: 0, pending: 0, accepted: 0, rework: 0, missing: 0, issues_open: 0, issues_closed: 0 };
        (state.data.summary || []).forEach(row => {
          const tr = make('tr');
          [row.district, row.total, row.pending, row.accepted, row.rework, row.missing, row.issues_open, row.issues_closed].forEach(v => tr.append(make('td', '', String(v))));
          Object.keys(tot).forEach(k => { tot[k] += row[k] || 0; });
          tbody.append(tr);
        });
        const ftr = make('tr', 'total');
        ['Итого · Карты районов', tot.total, tot.pending, tot.accepted, tot.rework, tot.missing, tot.issues_open, tot.issues_closed].forEach(v => ftr.append(make('td', '', String(v))));
        tbody.append(ftr);
        tbl.append(thead, tbody);
        tw.append(tbl);
        wrap.append(tw);
      } else if (state.subtab === 'issues') {
        const issues = filterIssues();
        if (!issues.length) {
          wrap.append(make('div', 'pr-empty', 'Нарушений с карт районов по выбранным фильтрам пока нет.'));
        } else {
          const list = make('div', 'pr-list');
          issues.forEach(iss => {
            const card = make('div', 'pr-card');
            const pills = make('div', 'pr-pills');
            pills.append(make('span', 'pr-pill ' + (iss.closed ? 'accepted' : 'issue'), iss.closed ? 'Устранено' : 'Открыто'));
            pills.append(make('span', 'pr-pill src', 'Карта района'));
            pills.append(make('span', 'meta', `№${iss.id} · ${iss.point} · ${iss.district} · ${fmt(iss.created)}`));
            card.append(pills, make('strong', '', iss.kind));
            if (iss.address) card.append(make('div', 'meta', iss.address));
            const pids = iss.photo_ids?.length ? iss.photo_ids : (iss.photo_created ? ['legacy'] : []);
            if (pids.length) {
              const pgrid = make('div', 'pr-photos');
              pids.forEach((pid, idx) => {
                const btn = make('button', 'pr-photo', 'Загрузка…');
                btn.type = 'button';
                pgrid.append(btn);
                const url = `${API_BASE}/points/${encodeURIComponent(iss.point)}/issues/${encodeURIComponent(iss.id)}/photos/${encodeURIComponent(pid)}`;
                state.thumbQueue.enqueue(url, btn, `Нарушение №${iss.id} · фото ${idx + 1}`, u => state.urls.push(u), openViewer);
              });
              card.append(pgrid);
            }
            const actions = make('div', 'pr-review-actions');
            const openPt = make('button', 'secondary', 'Открыть точку →');
            openPt.type = 'button';
            openPt.onclick = () => { state.activePointId = iss.point; render(); };
            const toggle = make('button', iss.closed ? 'secondary' : 'primary', iss.closed ? 'Вернуть в открытые' : 'Отметить устранённым');
            toggle.type = 'button';
            toggle.onclick = async () => {
              await post(`/points/${encodeURIComponent(iss.point)}/review/issues/${encodeURIComponent(iss.id)}/status`, { closed: !iss.closed });
              await load();
            };
            actions.append(openPt, toggle);
            card.append(actions);
            list.append(card);
          });
          wrap.append(list);
        }
      } else {
        const pts = filterPoints();
        if (!pts.length) {
          wrap.append(make('div', 'pr-empty', state.subtab === 'pavement'
            ? 'Отметок «Нет плитки» с карт районов пока нет.'
            : 'Точек плитки с карт районов по выбранным фильтрам пока нет.'));
        } else {
          const list = make('div', 'pr-list');
          pts.forEach(p => {
            const btn = make('button', 'pr-row');
            btn.type = 'button';
            const left = make('div');
            const pills = make('div', 'pr-pills');
            pills.append(make('span', 'pr-pill ' + p.review_status, STATE_LABELS[p.review_status] || p.review_status));
            pills.append(make('span', 'pr-pill src', 'Карта района'));
            if (p.missing) pills.append(make('span', 'pr-pill missing', 'Нет плитки'));
            if (p.issues_open) pills.append(make('span', 'pr-pill issue', `Наруш.: ${p.issues_open}`));
            left.append(pills, make('strong', '', `${p.id} · ${p.address || 'Без адреса'}`));
            left.append(make('div', 'meta', `${p.district} · ${p.surface || 'Плитка'}${p.photo_count ? ' · фото: ' + p.photo_count : ''}${p.photo_created ? ' · ' + fmt(p.photo_created) : ''}`));
            btn.append(left, make('span', 'open', 'Открыть →'));
            btn.onclick = () => { state.activePointId = p.id; render(); };
            list.append(btn);
          });
          wrap.append(list);
        }
      }

      root.replaceChildren(wrap);
    }

    return { load, clear: clearMedia };
  };
})();
