// Закрытый слой оцифровки ИДН и дорожных знаков 1.17 «Искусственная неровность».
// Район видит задания своего ГБУ. Приёмка, архив и общие выгрузки остаются у префектуры.
// Формат: 1 объект = 1 фотослот без азимута (по образцу «Оцифровки Лестниц»).
import express from 'express';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resizeJpeg } from '../image-resize.js';
import { buildDigitizationReport, summarizeDigitization } from '../digitization-report.js';
import { mountAcceptedPhotoExport } from './accepted-photo-export.js';
import { mountDistrictPhotoArchive } from './district-archive.js';
import { districtQueueFromRows, slotPointsForReport } from './district-point-photos.js';
import { validateReview } from './object-slots.js';
import { MAX_PHOTO_BYTES, PHOTO_MIME_TYPES, safePhotoFilename, validatePhotoUpload } from './photo-markers.js';
import { DISTRICTS } from './validation.js';

const DEFAULT_CATALOG = new URL('../../assets/idn-signs-points.json', import.meta.url);
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const IDN_SIGN_KINDS = Object.freeze({ idn: 'ИДН', sign_1_17: 'Знак 1.17' });
const VALID_KINDS = new Set(Object.keys(IDN_SIGN_KINDS));
const PREVIEW_MAX = 1600;
const PREVIEW_QUALITY = 78;
const noFrame = (res) => res.status(404).json({ error: 'Фотослот не найден.' });
const isPrefecture = (req) => req.user?.role === 'prefecture_admin';

const holders = new Map([...DISTRICTS].map(name => ['Жилищник ' + name, name]));
const owner = point => point.holderGroup === 'ГБУ Жилищник' ? holders.get(point.balanceHolder) : undefined;
const canAccess = (req, point) => isPrefecture(req) || owner(point) === req.user.district;

export function indexIdnSignsCatalog(raw) {
  if (raw?.version !== 1 || !Array.isArray(raw.points) || !raw.points.length) {
    throw new Error('Некорректный каталог ИДН и знаков 1.17.');
  }
  const ids = new Set();
  const frames = new Map();
  const districts = new Map();
  const points = [];
  for (let point of raw.points) {
    const slotId = point?.slots?.[0]?.id;
    if (!point || typeof point.id !== 'string' || !point.id || ids.has(point.id)
      || !VALID_KINDS.has(point.kind)
      || !DISTRICTS.has(point.district)
      || !Array.isArray(point.coordinates) || point.coordinates.length !== 2
      || !point.coordinates.every(Number.isFinite)
      || Math.abs(point.coordinates[0]) > 180 || Math.abs(point.coordinates[1]) > 90
      || !Array.isArray(point.slots) || point.slots.length !== 1
      || typeof slotId !== 'string' || !slotId || frames.has(slotId)
      || 'azimuth' in point.slots[0]) {
      throw new Error('Некорректный объект ИДН/знаков 1.17: ' + String(point?.id));
    }
    // Маршрут из кабинета приёмки и отчёт должны вести на карту исполнителя.
    const assigned = owner(point);
    if (assigned && assigned !== point.district) {
      point = { ...point, sourceDistrict: point.sourceDistrict || point.district, district: assigned };
    }
    points.push(point);
    ids.add(point.id);
    frames.set(slotId, point);
    if (!districts.has(point.district)) districts.set(point.district, []);
    districts.get(point.district).push(point);
  }
  return { points, frames, districts };
}

export async function loadIdnSignsPhotos(pool) {
  const { rows } = await pool.query(`SELECT DISTINCT ON (frame_id)
    frame_id, id, status, photo_filename, uploaded_at, review_comment, reviewed_at
    FROM idn_sign_slot_photos WHERE archived_at IS NULL
    ORDER BY frame_id, (status <> 'rejected') DESC, uploaded_at DESC, id DESC`);
  return new Map(rows.map((row) => [row.frame_id, row]));
}

export function idnSignSlotStatus(slot, photo) {
  return {
    ...slot,
    status: photo?.status === 'rejected' ? 'rework' : photo?.status || 'empty',
    photoId: photo?.id || null,
    comment: photo?.status === 'rejected' ? photo.review_comment || '' : '',
    uploadedAt: photo?.uploaded_at || null,
    reviewedAt: photo?.reviewed_at || null,
  };
}

export function idnSignFrameRows(points, photos) {
  return points.map((point) => {
    const slot = point.slots[0];
    const photo = photos.get(slot.id);
    const active = photo && photo.status !== 'rejected' ? photo : null;
    const rejected = photo?.status === 'rejected' ? photo : null;
    const kindLabel = point.kind === 'idn' ? 'ИДН' : 'Знак 1.17';
    return {
      point_id: slot.id,
      source_point_id: point.id,
      object_id: point.asuId || point.id,
      label: point.label || `${kindLabel} · ${point.odhName || point.asuId}`,
      district: point.district,
      kind: point.kind,
      subtype: point.subtype || '',
      material: point.material || '',
      balance_holder: point.balanceHolder || '',
      holder_group: point.holderGroup || '',
      outside_boundary: point.outsideBoundary === true,
      balance_mismatch: point.balanceMismatch === true,
      geom_check: point.geomCheck || 'ОК',
      has_pair_100m: point.hasPair100m === true,
      nearest_pair_id: point.nearestPairId || '',
      nearest_pair_m: point.nearestPairM ?? null,
      odh_name: point.odhName || '',
      odh_id: point.odhId || '',
      heading: null,
      longitude: point.coordinates[0],
      latitude: point.coordinates[1],
      photo_id: active?.id || null,
      photo_status: active?.status || null,
      uploaded_at: active?.uploaded_at || null,
      photo_filename: active?.photo_filename || null,
      reviewed_at: active?.reviewed_at || null,
      photo_review_comment: active?.review_comment ?? '',
      rejected_photo_id: rejected?.id || null,
      rejected_comment: rejected?.review_comment || null,
      rejected_at: rejected?.reviewed_at || null,
      rejected_uploaded_at: rejected?.uploaded_at || null,
      rejected_photo_filename: rejected?.photo_filename || null,
    };
  });
}

function enrichQueue(rows) {
  const queue = districtQueueFromRows(rows);
  const byId = new Map(rows.map((row) => [row.point_id, row]));
  const attach = (item, status) => {
    const source = byId.get(item.point_id);
    return {
      ...item,
      ...(status ? { status } : {}),
      source_point_id: source.source_point_id,
      object_id: source.object_id,
      kind: source.kind,
      subtype: source.subtype,
      material: source.material,
      balance_holder: source.balance_holder,
      holder_group: source.holder_group,
      outside_boundary: source.outside_boundary,
      balance_mismatch: source.balance_mismatch,
      geom_check: source.geom_check,
      has_pair_100m: source.has_pair_100m,
      nearest_pair_id: source.nearest_pair_id,
      nearest_pair_m: source.nearest_pair_m,
      odh_name: source.odh_name,
      odh_id: source.odh_id,
    };
  };
  return {
    counts: queue.counts,
    pending: queue.pending.map((item) => attach(item)),
    rework: queue.rework.map((item) => attach(item)),
    accepted: rows.filter((row) => row.photo_status === 'accepted').map((row) => attach(row, 'accepted')),
    empty: rows.filter((row) => !row.photo_status && !row.rejected_photo_id).map((row) => attach(row, 'empty')),
  };
}

export function createIdnSignsLayerRouter({
  authenticate,
  pool,
  catalogPath = process.env.IDN_SIGNS_CATALOG_PATH || DEFAULT_CATALOG,
  renderPreview = (bytes) => resizeJpeg(bytes, { max: PREVIEW_MAX, quality: PREVIEW_QUALITY }),
}) {
  const router = express.Router();
  let catalogPromise;

  const loadCatalog = () => (catalogPromise ??= readFile(catalogPath, 'utf8')
    .then(JSON.parse)
    .then(indexIdnSignsCatalog)
    .catch((error) => {
      catalogPromise = undefined;
      if (error.code === 'ENOENT') {
        throw Object.assign(new Error('Каталог ИДН и знаков 1.17 ещё не загружен на сервер.'), { status: 503 });
      }
      throw error;
    }));

  router.use(authenticate, (req, res, next) => {
    res.set({
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    if (!isPrefecture(req) && !(req.user?.role === 'district_editor' && DISTRICTS.has(req.user.district))) {
      return res.status(403).json({ error: 'Нет доступа к заданиям ИДН и знаков.' });
    }
    next();
  });

  const prefectureOnly = (req, res, next) => {
    if (!isPrefecture(req)) return res.status(403).json({ error: 'Операция доступна только префектуре.' });
    next();
  };

  const audit = (client, req, action, objectId, metadata) => client.query(
    'INSERT INTO audit_log (actor_user_id, action, object_key, metadata) VALUES ($1,$2,$3,$4::jsonb)',
    [req.user.id, action, 'idn-sign:' + objectId, JSON.stringify(metadata)],
  );

  async function transaction(operation) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await operation(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function loadQueueRows() {
    const [catalog, photos] = await Promise.all([loadCatalog(), loadIdnSignsPhotos(pool)]);
    return idnSignFrameRows(catalog.points, photos);
  }

  router.get('/', async (req, res, next) => {
    const district = typeof req.query.district === 'string' ? req.query.district.trim() : '';
    if (!DISTRICTS.has(district)) return res.status(400).json({ error: 'Укажите район САО.' });
    if (!isPrefecture(req) && req.user.district !== district) {
      return res.status(403).json({ error: 'Выберите свой район.' });
    }
    try {
      const [catalog, photos] = await Promise.all([loadCatalog(), loadIdnSignsPhotos(pool)]);
      const visible = (catalog.districts.get(district) || []).filter(point => canAccess(req, point));
      const ids = new Set(visible.flatMap(point => [point.id, point.asuId]));
      const points = visible.map((point) => ({
        ...point,
        ...(!isPrefecture(req) && !ids.has(point.nearestPairId) ? { nearestPairId: null, nearestPairM: null } : {}),
        slots: point.slots.map((slot) => idnSignSlotStatus(slot, photos.get(slot.id))),
      }));
      res.json({ district, points });
    } catch (error) {
      next(error);
    }
  });

  // Только эти три маршрута доступны исполнителю. Проверяем слот до чтения байтов.
  const field = express.Router();
  field.param('frameId', async (req, res, next, id) => {
    try {
      const point = (await loadCatalog()).frames.get(id);
      if (!point || !canAccess(req, point)) return noFrame(res);
      res.locals.idnPoint = point;
      next();
    } catch (error) {
      next(error);
    }
  });
  const district = express.Router();

  mountDistrictPhotoArchive(district, {
    prefecture: prefectureOnly,
    prefix: 'sao-idn-signs',
    allowAvd: false,
    loadRows: () => loadQueueRows(),
    loadPhoto: (entry) => pool.query(
      'SELECT photo_bytes FROM idn_sign_slot_photos WHERE id = $1 AND frame_id = $2 AND archived_at IS NULL',
      [entry.photoId, entry.pointId],
    ).then((result) => result.rows[0]?.photo_bytes),
  });

  mountAcceptedPhotoExport(district, {
    prefecture: prefectureOnly,
    category: 'ИДН и знаки 1.17',
    allowKind: true,
    kinds: IDN_SIGN_KINDS,
    loadRows: () => loadQueueRows(),
    loadPhoto: (row) => pool.query(
      "SELECT photo_bytes FROM idn_sign_slot_photos WHERE id = $1 AND frame_id = $2 AND status = 'accepted' AND archived_at IS NULL",
      [row.photo_id, row.point_id],
    ).then((result) => result.rows[0]?.photo_bytes),
  });

  district.get('/queue', async (_req, res, next) => {
    try {
      res.json(enrichQueue(await loadQueueRows()));
    } catch (error) {
      next(error);
    }
  });

  district.get('/report.xlsx', async (_req, res, next) => {
    try {
      const generatedAt = new Date();
      const summary = summarizeDigitization({
        points: slotPointsForReport(await loadQueueRows()),
        kinds: IDN_SIGN_KINDS,
        generatedAt,
      });
      const buffer = await buildDigitizationReport(summary, {
        title: 'Оцифровка ИДН и знаков 1.17',
        kinds: IDN_SIGN_KINDS,
        pointTitle: 'Объект',
      });
      const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow' }).format(generatedAt);
      res.set({
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="Svod_foto_IDN_Znaki_1_17_SAO_${day}.xlsx"`,
        'Cache-Control': 'private, no-store',
      }).send(buffer);
    } catch (error) {
      next(error);
    }
  });

  field.get('/frames/:frameId/photos/:photoId', async (req, res, next) => {
    try {
      const { frameId, photoId } = req.params;
      if (!UUID.test(photoId)) return noFrame(res);
      const { rows } = await pool.query(
        'SELECT photo_bytes, photo_mime_type FROM idn_sign_slot_photos WHERE frame_id = $1 AND id = $2 AND archived_at IS NULL',
        [frameId, photoId],
      );
      if (!rows[0]) return res.status(404).json({ error: 'Фото не найдено.' });
      res.set('Cache-Control', 'private, no-store')
        .set('X-Content-Type-Options', 'nosniff')
        .type(rows[0].photo_mime_type)
        .send(rows[0].photo_bytes);
    } catch (error) {
      next(error);
    }
  });

  field.get('/frames/:frameId/photos/:photoId/preview', async (req, res, next) => {
    try {
      const { frameId, photoId } = req.params;
      if (!UUID.test(photoId)) return noFrame(res);
      const cached = await pool.query(
        `SELECT p.photo_bytes, p.photo_mime_type FROM idn_sign_photo_previews p
         JOIN idn_sign_slot_photos f ON f.id = p.photo_id
         WHERE p.photo_id = $1 AND f.frame_id = $2 AND f.archived_at IS NULL`,
        [photoId, frameId],
      );
      if (cached.rows[0]) {
        return res.set('Cache-Control', 'private, no-store')
          .set('X-Content-Type-Options', 'nosniff')
          .type(cached.rows[0].photo_mime_type)
          .send(cached.rows[0].photo_bytes);
      }
      const { rows } = await pool.query(
        'SELECT photo_bytes FROM idn_sign_slot_photos WHERE frame_id = $1 AND id = $2 AND archived_at IS NULL',
        [frameId, photoId],
      );
      if (!rows[0]) return res.status(404).json({ error: 'Фото не найдено.' });
      let preview;
      try {
        preview = await renderPreview(rows[0].photo_bytes);
      } catch {
        return res.set('Cache-Control', 'private, no-store')
          .set('X-Content-Type-Options', 'nosniff')
          .type('image/jpeg')
          .send(rows[0].photo_bytes);
      }
      await pool.query(
        `INSERT INTO idn_sign_photo_previews (photo_id, photo_bytes, photo_mime_type, photo_size, width, height)
         VALUES ($1,$2,'image/jpeg',$3,$4,$5) ON CONFLICT (photo_id) DO NOTHING`,
        [photoId, preview.bytes, preview.bytes.length, preview.width, preview.height],
      );
      res.set('Cache-Control', 'private, no-store')
        .set('X-Content-Type-Options', 'nosniff')
        .type('image/jpeg')
        .send(preview.bytes);
    } catch (error) {
      next(error);
    }
  });

  field.put(
    '/frames/:frameId/photo',
    express.raw({ type: [...PHOTO_MIME_TYPES], limit: MAX_PHOTO_BYTES }),
    async (req, res, next) => {
      try {
        const { frameId } = req.params;
        const point = res.locals.idnPoint;
        if (!point) return noFrame(res);
        const valid = validatePhotoUpload(req.body, req.get('content-type'));
        if (!valid.valid) return res.status(422).json({ error: valid.error });
        const photo = await transaction(async (client) => {
          await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))', ['idn_sign_slot_photos', frameId]);
          const { rows } = await client.query(
            `INSERT INTO idn_sign_slot_photos
              (id, frame_id, status, photo_bytes, photo_mime_type, photo_filename, photo_size, uploaded_by)
              VALUES ($1,$2,'pending',$3,$4,$5,$6,$7)
              RETURNING id, status, uploaded_at`,
            [randomUUID(), frameId, req.body, valid.mimeType, safePhotoFilename(req.get('x-photo-filename')), req.body.length, req.user.id],
          );
          await audit(client, req, 'idn_sign_photo_uploaded', point.id, { frameId, photoId: rows[0].id });
          return rows[0];
        });
        res.status(201).json({ photo });
      } catch (error) {
        if (error.code === '23505') return res.status(409).json({ error: 'В этом фотослоте уже есть снимок.' });
        next(error);
      }
    },
  );

  district.post('/frames/:frameId/photos/:photoId/review', async (req, res, next) => {
    try {
      const { frameId, photoId } = req.params;
      const point = (await loadCatalog()).frames.get(frameId);
      if (!point || !UUID.test(photoId)) return noFrame(res);
      const validation = validateReview(req.body);
      if (!validation.valid) return res.status(422).json({ error: validation.error });
      const { decision, comment } = validation.value;
      const photo = await transaction(async (client) => {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))', ['idn_sign_slot_photos', frameId]);
        const { rows } = await client.query(
          `UPDATE idn_sign_slot_photos
           SET status = $3, review_comment = $4, reviewed_by = $5, reviewed_at = now()
           WHERE frame_id = $1 AND id = $2 AND status = 'pending' AND archived_at IS NULL
           RETURNING id, status, reviewed_at`,
          [frameId, photoId, decision, comment, req.user.id],
        );
        if (rows[0]) await audit(client, req, 'idn_sign_photo_reviewed', point.id, { frameId, photoId, decision });
        return rows[0];
      });
      if (!photo) return res.status(409).json({ error: 'Снимок уже проверен или не относится к этому фотослоту.' });
      res.json({ photo });
    } catch (error) {
      next(error);
    }
  });

  district.post('/frames/:frameId/photos/:photoId/archive', async (req, res, next) => {
    try {
      const { frameId, photoId } = req.params;
      const point = (await loadCatalog()).frames.get(frameId);
      if (!point || !UUID.test(photoId)) return noFrame(res);
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
      if (!reason || reason.length > 2000) return res.status(422).json({ error: 'Укажите причину снятия фото (до 2000 символов).' });
      const result = await transaction(async (client) => {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))', ['idn_sign_slot_photos', frameId]);
        const current = await client.query(
          `SELECT id, status FROM idn_sign_slot_photos
           WHERE frame_id = $1 AND archived_at IS NULL
           ORDER BY (status <> 'rejected') DESC, uploaded_at DESC, id DESC LIMIT 1 FOR UPDATE`,
          [frameId],
        );
        if (current.rows[0]?.id !== photoId) return null;
        const { rows } = await client.query(
          `UPDATE idn_sign_slot_photos
           SET archived_at = now(), archived_by = $2, archive_reason = $3
           WHERE frame_id = $1 AND archived_at IS NULL RETURNING id, status`,
          [frameId, req.user.id, reason],
        );
        await audit(client, req, 'idn_sign_photo_archived', point.id, { frameId, photoId, reason, archived: rows });
        return { status: 'empty', archivedCount: rows.length };
      });
      if (!result) return res.status(409).json({ error: 'Фото изменилось. Обновите карточку и проверьте снимок.' });
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  router.use('/district', field, prefectureOnly, district);
  return router;
}
