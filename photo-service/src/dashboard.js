// Дашборд округа для каталога карт (хаба). Три ручки:
//   GET /dashboard/summary — открытая сводка по активным и завершённым оцифровкам САО (без районов и фото);
//   GET /dashboard/details — префектуре: разрез по районам и лента последних действий;
//   GET /dashboard/news    — новости округа: лента сайта префектуры САО, иначе mos.ru.
// Ответы кешируются в памяти: хаб открывают часто, а запросы к базе тяжёлые.
import express from 'express';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { mediaRoot } from './storage.js';
import { DISTRICTS } from './tpu-points/validation.js';
import { PREFECTURE_ARCHIVE_CUTOFF } from './tpu-points/district-point-photos.js';
import { createSlotRepository, objectsWithSlotCounts, slotSummary } from './tpu-points/object-slots.js';
import { loadReportRows, reportPayload } from './reports.js';
import { summarizeCoverage } from './report.js';

const SLOT_DATASET = 'sao_tpu_parking';
// Ленты по порядку: первая, что ответила и дала новости, идёт на дашборд.
// SAO_NEWS_URLS (через запятую) заменяет список, если у сайта префектуры другой адрес.
export const DEFAULT_NEWS_URLS = [
  'https://sao.mos.ru/presscenter/news/rss/',
  'https://sao.mos.ru/rss/',
  'https://sao.mos.ru/presscenter/news/',
  'https://www.mos.ru/rss',
];

const ENTRANCE_STATES = `SELECT p.district,
    CASE
      WHEN EXISTS (SELECT 1 FROM object_photo_point_photos f WHERE f.point_id = p.id AND f.status = 'pending') THEN 'review'
      WHEN EXISTS (SELECT 1 FROM object_photo_point_photos f WHERE f.point_id = p.id AND f.status = 'accepted') THEN 'done'
      WHEN EXISTS (SELECT 1 FROM object_photo_point_photos f WHERE f.point_id = p.id AND f.status = 'rejected') THEN 'rework'
      ELSE 'empty'
    END AS state
  FROM object_photo_points p
  WHERE p.dataset_id = 'sao_district_photo_points' AND p.retired_at IS NULL AND p.review_status = 'accepted'
    AND p.created_at >= ${PREFECTURE_ARCHIVE_CUTOFF} AND COALESCE(p.note, '') NOT LIKE 'Источник:%'`;

const slotStateSql = (table) => `COALESCE(
    (SELECT CASE f.status WHEN 'accepted' THEN 'done' ELSE 'review' END FROM ${table} f
      WHERE f.point_id = p.id AND f.status IN ('pending', 'accepted') ORDER BY f.uploaded_at DESC LIMIT 1),
    (SELECT 'rework' FROM ${table} f WHERE f.point_id = p.id AND f.status = 'rejected' LIMIT 1),
    'empty') AS state`;

const PLAYGROUND_STATES = `SELECT p.district, ${slotStateSql('playground_photo_slot_photos')}
  FROM playground_photo_points p JOIN playground_photo_slots s ON s.point_id = p.id WHERE p.retired_at IS NULL`;
const SIDEWALK_STATES = `SELECT p.district, ${slotStateSql('sidewalk_photo_slot_photos')}
  FROM sidewalk_photo_points p WHERE p.retired_at IS NULL`;
const PARK_STATES = `SELECT o.district, COALESCE(
    (SELECT CASE f.status WHEN 'accepted' THEN 'done' ELSE 'review' END FROM park_digitization_photos f
      WHERE f.frame_id = p.frame_id AND f.status IN ('pending', 'accepted') ORDER BY f.uploaded_at DESC, f.id DESC LIMIT 1),
    (SELECT 'rework' FROM park_digitization_photos f WHERE f.frame_id = p.frame_id AND f.status = 'rejected' LIMIT 1),
    'empty') AS state
  FROM park_digitization_points p JOIN park_digitization_objects o ON o.id = p.park_id WHERE p.retired_at IS NULL`;
const DPSP_MAF_STATES = `SELECT p.district,
    CASE
      WHEN c.point_id IS NOT NULL THEN 'done'
      WHEN EXISTS (SELECT 1 FROM dpsp_maf_items m WHERE m.point_id = p.id AND m.retired_at IS NULL) THEN 'progress'
      ELSE 'empty'
    END AS state
  FROM playground_photo_points p LEFT JOIN dpsp_site_checks c ON c.point_id = p.id WHERE p.retired_at IS NULL`;
const DPSP_MAF_TOTALS = `SELECT
    (SELECT count(*)::int FROM dpsp_maf_items m JOIN playground_photo_points p ON p.id = m.point_id WHERE m.retired_at IS NULL AND p.retired_at IS NULL) AS items,
    (SELECT count(*)::int FROM dpsp_maf_photos ph JOIN dpsp_maf_items m ON m.id = ph.item_id JOIN playground_photo_points p ON p.id = m.point_id WHERE ph.status = 'active' AND m.retired_at IS NULL AND p.retired_at IS NULL) AS photos`;

const CATALOG_PATHS = {
  odh_sidewalks: new URL('../assets/sidewalk-test-points.json', import.meta.url),
  dts: new URL('../assets/yard-path-points.json', import.meta.url),
  stairs: new URL('../assets/stair-points.json', import.meta.url),
};
const PHOTO_TABLES = {
  odh_sidewalks: { table: 'avd_sidewalk_test_photos', activeOnly: false },
  dts: { table: 'yard_path_slot_photos', activeOnly: true },
  stairs: { table: 'stair_slot_photos', activeOnly: true },
};

const TPU_STATE = { closed: 'done', review: 'review', progress: 'progress', rework: 'rework', empty: 'empty' };

/** Счётчики по состояниям: готово, на проверке, в работе, на доработке, нет фото. */
export function tally(states) {
  const counts = { total: 0, done: 0, review: 0, progress: 0, rework: 0, empty: 0 };
  for (const state of states) {
    counts[state in counts && state !== 'total' ? state : 'empty'] += 1;
    counts.total += 1;
  }
  return counts;
}

/** Те же счётчики, разложенные по районам САО (прочие группы — отдельными строками). */
export function tallyByDistrict(rows) {
  const groups = new Map();
  for (const { district, state } of rows) {
    const key = district || 'Без района';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(state);
  }
  const order = [...DISTRICTS];
  return [...groups.entries()]
    .map(([district, states]) => ({ district, ...tally(states) }))
    .sort((a, b) => (order.indexOf(a.district) + 1 || 99) - (order.indexOf(b.district) + 1 || 99) || a.district.localeCompare(b.district, 'ru'));
}

const ACTIONS = {
  photo_uploaded: 'загружено фото фотофиксации',
  photo_rejected: 'фото фотофиксации возвращено на доработку',
  photo_withdrawn: 'фото фотофиксации отозвано',
  photo_deleted: 'фото фотофиксации удалено',
  object_photo_point_created: 'поставлена точка съёмки въездной группы',
  object_photo_point_updated: 'изменена точка съёмки въездной группы',
  object_photo_point_retired: 'снята точка съёмки въездной группы',
  object_photo_point_photo_uploaded: 'загружено фото въездной группы',
  object_photo_point_photo_deleted: 'удалено фото въездной группы',
  district_point_photo_reviewed: 'проверено фото въездной группы',
  playground_photo_uploaded: 'загружено фото площадки ДП/СП',
  playground_photo_reviewed: 'проверено фото площадки ДП/СП',
  sidewalk_point_create: 'поставлена точка съёмки тротуара',
  sidewalk_point_update: 'изменена точка съёмки тротуара',
  sidewalk_point_retire: 'снята точка съёмки тротуара',
  sidewalk_photo_uploaded: 'загружено фото тротуара',
  sidewalk_photo_reviewed: 'проверено фото тротуара',
  sidewalk_photo_removed: 'удалено фото тротуара',
  object_slot_photo_uploaded: 'загружено фото ТПУ или парковки',
  object_slot_photo_reviewed: 'проверено фото ТПУ или парковки',
  object_slot_count_changed: 'изменено число слотов ТПУ или парковки',
  mkd_photo_uploaded: 'загружено фото первого этажа МКД',
  mkd_photo_deleted: 'удалено фото первого этажа МКД',
  district_direction_corrected: 'исправлено направление на карте района',
  yard_path_photo_uploaded: 'загружено фото ДТС',
  yard_path_photo_reviewed: 'проверено фото ДТС',
  stair_photo_uploaded: 'загружено фото лестницы',
  stair_photo_reviewed: 'проверено фото лестницы',
  park_photo_uploaded: 'загружено фото парковой территории',
  park_photo_reviewed: 'проверено фото парковой территории',
  park_point_created: 'поставлена точка парковой территории',
  dpsp_maf_created: 'добавлен МАФ на площадке ДП/СП',
  dpsp_maf_updated: 'обновлён МАФ на площадке ДП/СП',
  dpsp_maf_photo_uploaded: 'загружено фото МАФ',
  dpsp_site_checked: 'отмечена проверка площадки ДП/СП',
};

/** Строка ленты «что сейчас делается»: кто, что и когда — без служебных полей журнала. */
export function activityItem(row) {
  const who = row.role === 'prefecture_admin' ? 'Префектура' : row.district || row.display_name || 'Учётная запись';
  const decision = row.metadata?.decision === 'rejected' ? ' — на доработку' : row.metadata?.decision === 'accepted' ? ' — принято' : '';
  return { at: row.created_at, who, what: (ACTIONS[row.action] || 'действие в фотослужбе') + decision };
}

/**
 * Одно состояние на объект фотофиксации: готовый объект с ещё одним кадром на проверке
 * остаётся «готов», иначе сумма состояний превысила бы число объектов.
 */
export function fixationState(object) {
  const coverage = summarizeCoverage([{
    objectType: object.objectType, confirmedPhotos: object.confirmedPhotos, pendingReviewPhotos: object.pendingReviewPhotos,
    sourcePointCount: object.sourcePointCount, coveredPoints: object.coveredPoints,
  }]);
  if (coverage.completedObjects) return 'done';
  if (coverage.pendingReviewObjects) return 'review';
  return coverage.objectsWithPhoto ? 'progress' : 'empty';
}

const decode = (text) => String(text || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/<[^>]+>/g, '')
  .replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'").replace(/&laquo;/g, '«').replace(/&raquo;/g, '»')
  .replace(/&nbsp;/g, ' ').replace(/&mdash;/g, '—').replace(/&ndash;/g, '–').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ').trim();

/**
 * Новости из RSS (<item>) или, если это страница, из ссылок на новости (/news/…).
 * Возвращает до limit записей { title, link, date } только с адресами mos.ru.
 */
export function parseNews(text, baseUrl, limit = 6) {
  const items = [];
  const safeLink = (href) => {
    try {
      const url = new URL(decode(href), baseUrl);
      return url.protocol === 'https:' && /(^|\.)mos\.ru$/.test(url.hostname) ? url.href : null;
    } catch { return null; }
  };
  for (const [, body] of String(text).matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/g)) {
    const title = decode(body.match(/<title>([\s\S]*?)<\/title>/)?.[1]);
    const link = safeLink(body.match(/<link>([\s\S]*?)<\/link>/)?.[1] || '');
    const pub = body.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1];
    const date = pub && !Number.isNaN(Date.parse(pub)) ? new Date(pub).toISOString() : null;
    if (title && link) items.push({ title, link, date });
    if (items.length >= limit) return items;
  }
  if (items.length) return items;
  const seen = new Set();
  for (const [, href, inner] of String(text).matchAll(/<a\b[^>]*href="([^"]*\/news\/[^"]*\d[^"]*)"[^>]*>([\s\S]*?)<\/a>/g)) {
    const title = decode(inner);
    const link = safeLink(href);
    if (!link || title.length < 20 || seen.has(link)) continue;
    seen.add(link);
    items.push({ title, link, date: null });
    if (items.length >= limit) break;
  }
  return items;
}

function cached(ttlMs, load) {
  let value = null;
  let at = 0;
  let pending = null;
  return async () => {
    if (value && Date.now() - at < ttlMs) return value;
    pending = pending || load().then((next) => { value = next; at = Date.now(); return next; }).finally(() => { pending = null; });
    return pending;
  };
}

export function createDashboardApp({ pool, currentUser, fetchImpl = fetch, newsUrls = DEFAULT_NEWS_URLS, now = () => new Date() }) {
  const slots = createSlotRepository(pool, async () => { throw new Error('read only'); });
  const states = async (sql) => {
    try { return (await pool.query(sql)).rows; } catch { return null; }
  };

  async function catalogFrameStates(key) {
    const cfg = PHOTO_TABLES[key];
    let catalog;
    try {
      catalog = JSON.parse(await readFile(CATALOG_PATHS[key], 'utf8'));
    } catch { return null; }
    let points = Array.isArray(catalog?.points) ? catalog.points : [];
    if (key === 'dts') {
      try {
        const edits = new Map(JSON.parse(await readFile(join(mediaRoot(), 'yard-paths', 'edits.json'), 'utf8')));
        points = points.filter((p) => !edits.get(p.id)?.deleted);
        for (const [id, edit] of edits) {
          if (edit?.createdPoint && !edit.deleted && !points.some((p) => p.id === id)) points.push(edit.createdPoint);
        }
      } catch { /* правок может не быть */ }
    }
    const where = cfg.activeOnly ? 'WHERE archived_at IS NULL' : '';
    let photoMap = new Map();
    try {
      const { rows } = await pool.query(
        `SELECT DISTINCT ON (frame_id) frame_id, status FROM ${cfg.table} ${where} ORDER BY frame_id, (status <> 'rejected') DESC, uploaded_at DESC, id DESC`
      );
      photoMap = new Map(rows.map((r) => [r.frame_id, r.status]));
    } catch { return null; }
    const out = [];
    for (const point of points) {
      const slots = key === 'dts' && point.slots?.length > 1 ? [point.slots[0]] : (point.slots || []);
      for (const slot of slots) {
        const raw = photoMap.get(slot.id);
        const state = raw === 'accepted' ? 'done' : raw === 'pending' ? 'review' : raw === 'rejected' ? 'rework' : 'empty';
        out.push({ district: point.district, state });
      }
    }
    return out;
  }

  async function dpspMafTotals() {
    try { return (await pool.query(DPSP_MAF_TOTALS)).rows[0] || { items: 0, photos: 0 }; } catch { return null; }
  }

  async function tpuRows() {
    const objects = objectsWithSlotCounts(await slots.listSlotCounts());
    const summary = new Map(slotSummary(await slots.listSlotPhotos({ datasetId: SLOT_DATASET }), objects).map((row) => [row.object_key, row.status]));
    return [...objects.entries()].map(([key, object]) => ({ district: object.group, state: TPU_STATE[summary.get(key) || 'empty'] }));
  }

  async function photoFixation() {
    const { objects } = reportPayload(await loadReportRows(pool, { role: 'prefecture_admin' }));
    return tally(objects.map(fixationState));
  }

  const pushIf = (rows, meta, stateRows) => {
    if (Array.isArray(stateRows) && stateRows.length) rows.push({ ...meta, ...tally(stateRows.map((r) => r.state)) });
  };

  const summary = cached(60_000, async () => {
    const [
      sidewalks, odhSidewalks, dts, stairs, parks, dpspMaf, mafTotals,
      entrances, playgrounds, tpu, fixation,
    ] = await Promise.all([
      states(SIDEWALK_STATES),
      catalogFrameStates('odh_sidewalks'),
      catalogFrameStates('dts'),
      catalogFrameStates('stairs'),
      states(PARK_STATES),
      states(DPSP_MAF_STATES),
      dpspMafTotals(),
      states(ENTRANCE_STATES),
      states(PLAYGROUND_STATES),
      tpuRows(),
      photoFixation().catch(() => null),
    ]);
    const rows = [];
    // Активные и новые направления — сверху.
    pushIf(rows, { key: 'sidewalks', group: 'active', label: 'Тротуары дворов', href: '../districts/review.html' }, sidewalks);
    pushIf(rows, { key: 'odh_sidewalks', group: 'active', label: 'Тротуары ОДХ', href: '../districts/review.html' }, odhSidewalks);
    pushIf(rows, { key: 'dts', group: 'active', label: 'ДТС (дворовые дорожки)', href: '../districts/review.html' }, dts);
    pushIf(rows, { key: 'stairs', group: 'active', label: 'Лестницы', href: '../districts/review.html#stairs' }, stairs);
    pushIf(rows, { key: 'parks', group: 'active', label: 'Парковые территории', href: '../districts/review.html' }, parks);
    if (Array.isArray(dpspMaf) && dpspMaf.length) {
      rows.push({
        key: 'dpsp_maf', group: 'active', label: 'Оцифровка ДП/СП и МАФ', href: '../dp-sp-review/',
        ...tally(dpspMaf.map((r) => r.state)),
        ...(mafTotals ? { extra: { mafItems: mafTotals.items, mafPhotos: mafTotals.photos } } : {}),
      });
    }
    // Базовые / ранее запущенные направления.
    pushIf(rows, { key: 'entrances', group: 'done', label: 'Въездные группы', href: '../districts/' }, entrances);
    pushIf(rows, { key: 'playgrounds', group: 'done', label: 'Площадки ДП/СП (база)', href: '../districts/' }, playgrounds);
    pushIf(rows, { key: 'tpu', group: 'done', label: 'ТПУ и парковки', href: '../object-maps/tpu-parking.html' }, tpu);
    if (fixation) rows.push({ key: 'fixation', group: 'done', label: 'Остановки, ПП, подъезды', href: '../object-maps/', ...fixation });
    return { updatedAt: now().toISOString(), digitizations: rows };
  });

  const details = cached(60_000, async () => {
    const [
      entrances, playgrounds, sidewalks, tpu,
      odhSidewalks, dts, stairs, parks, dpspMaf,
      activity,
    ] = await Promise.all([
      states(ENTRANCE_STATES), states(PLAYGROUND_STATES), states(SIDEWALK_STATES), tpuRows(),
      catalogFrameStates('odh_sidewalks'), catalogFrameStates('dts'), catalogFrameStates('stairs'),
      states(PARK_STATES), states(DPSP_MAF_STATES),
      pool.query(`SELECT a.action, a.metadata, a.created_at, u.role, u.district, u.display_name
        FROM audit_log a LEFT JOIN users u ON u.id = a.actor_user_id
        WHERE a.created_at > now() - interval '7 days' ORDER BY a.created_at DESC LIMIT 25`).then((r) => r.rows),
    ]);
    return {
      updatedAt: now().toISOString(),
      byDistrict: {
        entrances: tallyByDistrict(entrances || []),
        playgrounds: tallyByDistrict(playgrounds || []),
        sidewalks: tallyByDistrict(sidewalks || []),
        tpu: tallyByDistrict(tpu || []),
        ...(odhSidewalks ? { odh_sidewalks: tallyByDistrict(odhSidewalks) } : {}),
        ...(dts ? { dts: tallyByDistrict(dts) } : {}),
        ...(stairs ? { stairs: tallyByDistrict(stairs) } : {}),
        ...(parks ? { parks: tallyByDistrict(parks) } : {}),
        ...(dpspMaf ? { dpsp_maf: tallyByDistrict(dpspMaf) } : {}),
      },
      activity: activity.map(activityItem),
    };
  });

  const news = cached(20 * 60_000, async () => {
    for (const url of newsUrls) {
      try {
        const response = await fetchImpl(url, { headers: { 'User-Agent': 'sao-atlas-dashboard/1.0' }, signal: AbortSignal.timeout(8000) });
        if (!response.ok) continue;
        const items = parseNews(await response.text(), url);
        if (items.length) return { source: new URL(url).hostname, items, fetchedAt: now().toISOString() };
      } catch { /* следующая лента */ }
    }
    return { source: null, items: [], fetchedAt: now().toISOString() };
  });

  const app = express();
  app.disable('x-powered-by');
  const send = (load, cacheSeconds) => async (req, res, next) => {
    try {
      res.set('Cache-Control', `public, max-age=${cacheSeconds}`).json(await load());
    } catch (error) { next(error); }
  };
  app.get('/dashboard/summary', send(summary, 60));
  app.get('/dashboard/news', send(news, 600));
  app.get('/dashboard/details', async (req, res, next) => {
    try {
      const user = await currentUser(req);
      if (!user) return res.status(401).json({ error: 'Войдите учётной записью префектуры.' });
      if (user.role !== 'prefecture_admin') return res.status(403).json({ error: 'Подробная сводка доступна префектуре.' });
      res.set('Cache-Control', 'private, no-store').json(await details());
    } catch (error) { next(error); }
  });
  app.use((error, _req, res, _next) => {
    console.error('dashboard', error);
    res.status(500).json({ error: 'Сводка временно недоступна.' });
  });
  return app;
}
