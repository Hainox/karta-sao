import express from 'express';

// Все 16 районов САО имеют слой «Оцифровка Тротуаров ОДХ (Плитка)» на своих картах районов (канал district_map).
// Отдельный кабинет (/api/plitka/) и его приёмка (/api/plitka/review/) работают параллельно в независимом канале separate_map.
// Мост фотослужбы проксирует исключительно канал district_map в сервис sao-plitka.
export const PLITKA_DISTRICT_MAP_DISTRICTS = Object.freeze([
  'Аэропорт',
  'Беговой',
  'Бескудниковский',
  'Войковский',
  'Восточное Дегунино',
  'Головинский',
  'Дмитровский',
  'Западное Дегунино',
  'Коптево',
  'Левобережный',
  'Молжаниновский',
  'Савеловский',
  'Сокол',
  'Тимирязевский',
  'Ховрино',
  'Хорошевский',
]);

const normalizeDistrict = value => typeof value === 'string'
  ? value.trim().toLowerCase().replaceAll('ё', 'е')
  : '';

const CANONICAL_DISTRICTS = new Map(
  PLITKA_DISTRICT_MAP_DISTRICTS.map(name => [normalizeDistrict(name), name]),
);

export function canonicalPlitkaDistrict(value) {
  return CANONICAL_DISTRICTS.get(normalizeDistrict(value)) || '';
}

const POINT_ID_RE = /^PL-\d{4}$/;
const UUID_RE = /^[a-f0-9-]{36}$/;
const PHOTO_ID_RE = /^(?:legacy|[1-9]\d*)$/;
const ISSUE_NUM_RE = /^[1-9]\d*$/;

export function createPlitkaBridgeRouter({
  authenticate,
  baseUrl = process.env.PLITKA_SERVICE_URL || 'http://sao-plitka:8796',
  bridgeToken = process.env.PLITKA_BRIDGE_TOKEN || '',
  fetchImpl = fetch,
  timeoutMs = 30000,
  uploadTimeoutMs = 90000,
} = {}) {
  const router = express.Router();
  const root = String(baseUrl || '').replace(/\/+$/, '');
  const token = String(bridgeToken || '').trim();
  const rawJpeg = express.raw({ type: 'image/jpeg', limit: '8mb', inflate: false });
  const parseJson = express.json({ limit: '16kb' });

  router.use(authenticate, (req, res, next) => {
    res.set({
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    if (!token || !root) {
      return res.status(503).json({ error: 'Синхронизация со слоем плитки не настроена на сервере.' });
    }
    if (req.user.role === 'prefecture_admin') {
      req.plitkaRole = 'prefecture_admin';
      req.plitkaDistrict = '';
      req.plitkaActor = req.user.display_name || req.user.email || 'ПРЕФЕКТУРА';
      return next();
    }
    if (req.user.role === 'district_editor') {
      const own = canonicalPlitkaDistrict(req.user.district);
      if (!own) {
        return res.status(403).json({ error: 'Неизвестный район САО для слоя оцифровки плитки.' });
      }
      req.plitkaRole = 'district_editor';
      req.plitkaDistrict = own;
      req.plitkaActor = own;
      return next();
    }
    return res.status(403).json({ error: 'Нет доступа к слою оцифровки плитки.' });
  });

  const prefectureOnly = (req, res, next) => {
    if (req.plitkaRole !== 'prefecture_admin') {
      return res.status(403).json({ error: 'Действие доступно только префектуре.' });
    }
    next();
  };

  router.param('pointId', (_req, res, next, pointId) => {
    if (!POINT_ID_RE.test(pointId)) {
      return res.status(400).json({ error: 'Некорректный ID точки плитки.' });
    }
    next();
  });

  function upstreamHeaders(req, extra = {}) {
    const headers = {
      'X-Plitka-Bridge-Token': token,
      'X-Plitka-Role': req.plitkaRole,
      'X-Plitka-Actor': encodeURIComponent(req.plitkaActor),
      ...extra,
    };
    if (req.plitkaDistrict) {
      headers['X-Plitka-District'] = encodeURIComponent(req.plitkaDistrict);
    }
    return headers;
  }

  async function forward(req, res, { method = 'GET', path, body, contentType, binary = false, upload = false }) {
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(upload ? uploadTimeoutMs : timeoutMs)
      : undefined;
    let upstream;
    let buf = null;
    let text = '';
    try {
      upstream = await fetchImpl(`${root}/bridge${path}`, {
        method,
        headers: upstreamHeaders(req, contentType ? { 'Content-Type': contentType } : {}),
        body,
        cache: 'no-store',
        ...(signal ? { signal } : {}),
      });
      if (binary && upstream.ok) {
        buf = Buffer.from(await upstream.arrayBuffer());
      } else {
        text = await upstream.text();
      }
    } catch (error) {
      const isTimeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      return res.status(isTimeout ? 504 : 502).json({
        error: isTimeout
          ? 'Превышено время ожидания службы плитки. Повторите попытку.'
          : 'Служба оцифровки плитки временно недоступна. Повторите попытку.',
      });
    }

    if (binary && upstream.ok) {
      res.set('Content-Type', upstream.headers.get('content-type') || 'image/jpeg');
      const disposition = upstream.headers.get('content-disposition');
      if (disposition) res.set('Content-Disposition', disposition);
      return res.status(upstream.status).send(buf);
    }

    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }
    if (payload && typeof payload === 'object') {
      if (!upstream.ok && !payload.error) {
        payload = { ...payload, error: payload.message || 'Ошибка службы оцифровки плитки.' };
      }
      return res.status(upstream.status).json(payload);
    }
    return res.status(upstream.ok ? 502 : upstream.status).json({
      error: 'Служба оцифровки плитки вернула некорректный ответ.',
    });
  }

  router.get('/review/queue', prefectureOnly, async (req, res) => {
    await forward(req, res, { path: '/review/queue' });
  });

  router.get('/review/report.xlsx', prefectureOnly, async (req, res) => {
    const rawDistrict = typeof req.query.district === 'string' ? req.query.district.trim() : '';
    if (rawDistrict) {
      const canonical = canonicalPlitkaDistrict(rawDistrict);
      if (!canonical) {
        return res.status(400).json({ error: 'Неизвестный район САО.' });
      }
      return forward(req, res, { path: `/review/report.xlsx?district=${encodeURIComponent(canonical)}`, binary: true });
    }
    await forward(req, res, { path: '/review/report.xlsx', binary: true });
  });

  router.get('/review/issues.pptx', prefectureOnly, async (req, res) => {
    const params = new URLSearchParams();
    const rawDistrict = typeof req.query.district === 'string' ? req.query.district.trim() : '';
    if (rawDistrict) {
      const canonical = canonicalPlitkaDistrict(rawDistrict);
      if (!canonical) {
        return res.status(400).json({ error: 'Неизвестный район САО.' });
      }
      params.set('district', canonical);
    }
    if (req.query.onlyOpen === '1' || req.query.onlyOpen === 'true') {
      params.set('onlyOpen', '1');
    }
    const qs = params.toString();
    await forward(req, res, {
      path: qs ? `/review/issues.pptx?${qs}` : '/review/issues.pptx',
      binary: true,
      upload: true,
    });
  });

  router.get('/points', async (req, res) => {
    const requested = typeof req.query.district === 'string' ? req.query.district.trim() : '';
    let targetDistrict = '';
    if (req.plitkaRole === 'district_editor') {
      if (requested && canonicalPlitkaDistrict(requested) !== req.plitkaDistrict) {
        return res.status(403).json({ error: 'Нет доступа к точкам чужого района.' });
      }
      targetDistrict = req.plitkaDistrict;
    } else {
      targetDistrict = canonicalPlitkaDistrict(requested);
      if (!targetDistrict) {
        return res.status(403).json({ error: 'Укажите район САО для слоя оцифровки плитки.' });
      }
    }
    await forward(req, res, { path: `/districts/${encodeURIComponent(targetDistrict)}/points` });
  });

  router.get('/points/:pointId/photos', async (req, res) => {
    await forward(req, res, { path: `/points/${encodeURIComponent(req.params.pointId)}/photos` });
  });

  router.get('/points/:pointId/photos/:photoId', async (req, res) => {
    if (!PHOTO_ID_RE.test(req.params.photoId)) {
      return res.status(404).json({ error: 'Фото не найдено.' });
    }
    await forward(req, res, {
      path: `/points/${encodeURIComponent(req.params.pointId)}/photos/${encodeURIComponent(req.params.photoId)}`,
      binary: true,
    });
  });

  router.post('/points/:pointId/submissions/:batchId/photo', rawJpeg, async (req, res) => {
    if (!UUID_RE.test(req.params.batchId)) {
      return res.status(400).json({ error: 'Неверный идентификатор пакета фото.' });
    }
    if (!Buffer.isBuffer(req.body) || !req.body.length) {
      return res.status(400).json({ error: 'Передайте фотографию в формате JPEG.' });
    }
    await forward(req, res, {
      method: 'POST',
      path: `/points/${encodeURIComponent(req.params.pointId)}/submissions/${encodeURIComponent(req.params.batchId)}/photo`,
      body: req.body,
      contentType: 'image/jpeg',
      upload: true,
    });
  });

  router.post('/points/:pointId/submissions/complete', parseJson, async (req, res) => {
    await forward(req, res, {
      method: 'POST',
      path: `/points/${encodeURIComponent(req.params.pointId)}/submissions/complete`,
      body: JSON.stringify(req.body || {}),
      contentType: 'application/json',
    });
  });

  router.post('/points/:pointId/issues/:draftId/photo', rawJpeg, async (req, res) => {
    if (!UUID_RE.test(req.params.draftId)) {
      return res.status(400).json({ error: 'Неверный идентификатор загрузки.' });
    }
    if (!Buffer.isBuffer(req.body) || !req.body.length) {
      return res.status(400).json({ error: 'Передайте фотографию нарушения в формате JPEG.' });
    }
    await forward(req, res, {
      method: 'POST',
      path: `/points/${encodeURIComponent(req.params.pointId)}/issues/${encodeURIComponent(req.params.draftId)}/photo`,
      body: req.body,
      contentType: 'image/jpeg',
      upload: true,
    });
  });

  router.post('/points/:pointId/issues', parseJson, async (req, res) => {
    await forward(req, res, {
      method: 'POST',
      path: `/points/${encodeURIComponent(req.params.pointId)}/issues`,
      body: JSON.stringify(req.body || {}),
      contentType: 'application/json',
    });
  });

  router.get('/points/:pointId/issues', prefectureOnly, async (req, res) => {
    await forward(req, res, { path: `/points/${encodeURIComponent(req.params.pointId)}/issues` });
  });

  router.get('/points/:pointId/issues/:issueNum/photos/:photoId', prefectureOnly, async (req, res) => {
    if (!ISSUE_NUM_RE.test(req.params.issueNum) || !PHOTO_ID_RE.test(req.params.photoId)) {
      return res.status(404).json({ error: 'Фото нарушения не найдено.' });
    }
    await forward(req, res, {
      path: `/points/${encodeURIComponent(req.params.pointId)}/issues/${encodeURIComponent(req.params.issueNum)}/photos/${encodeURIComponent(req.params.photoId)}`,
      binary: true,
    });
  });

  router.post('/points/:pointId/review/photo', prefectureOnly, parseJson, async (req, res) => {
    await forward(req, res, {
      method: 'POST',
      path: `/points/${encodeURIComponent(req.params.pointId)}/review/photo`,
      body: JSON.stringify(req.body || {}),
      contentType: 'application/json',
    });
  });

  router.post('/points/:pointId/review/pavement', prefectureOnly, parseJson, async (req, res) => {
    await forward(req, res, {
      method: 'POST',
      path: `/points/${encodeURIComponent(req.params.pointId)}/review/pavement`,
      body: JSON.stringify(req.body || {}),
      contentType: 'application/json',
    });
  });

  router.post('/points/:pointId/review/issues/:issueNum/status', prefectureOnly, parseJson, async (req, res) => {
    if (!ISSUE_NUM_RE.test(req.params.issueNum)) {
      return res.status(404).json({ error: 'Нарушение не найдено.' });
    }
    await forward(req, res, {
      method: 'POST',
      path: `/points/${encodeURIComponent(req.params.pointId)}/review/issues/${encodeURIComponent(req.params.issueNum)}/status`,
      body: JSON.stringify(req.body || {}),
      contentType: 'application/json',
    });
  });

  return router;
}
