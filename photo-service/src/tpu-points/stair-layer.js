import express from 'express';
import { readFile } from 'node:fs/promises';
import { DISTRICTS } from './validation.js';
import { createAvdSidewalkPhotosRouter, loadSidewalkPhotos, sidewalkSlotStatus } from './stair-photos.js';

export function createStairLayerRouter({ authenticate, pool, catalogPath = new URL('../../assets/stair-points.json', import.meta.url) }) {
  const router = express.Router();
  let catalog;
  const loadCatalog = () => catalog ??= readFile(catalogPath, 'utf8').then(JSON.parse).then(({version,points}) => {
    if (version !== 1 || !Array.isArray(points)) throw new Error('Invalid stairs catalog');
    const ids = new Set(), districtFrames = new Map(), districts = new Map();
    for (const point of points) {
      if (!DISTRICTS.has(point.district) || point.balance !== point.district || ids.has(point.id) ||
          !Array.isArray(point.coordinates) || point.coordinates.length !== 2 ||
          !point.coordinates.every(Number.isFinite) || point.slots?.length !== 1 ||
          districtFrames.has(point.slots[0].id) || 'azimuth' in point.slots[0])
        throw new Error('Invalid stair point: ' + point.id);
      ids.add(point.id); districtFrames.set(point.slots[0].id, point);
      if (!districts.has(point.district)) districts.set(point.district, []);
      districts.get(point.district).push(point);
    }
    return {districtPoints:points,districtFrames,districts,avdPoints:[],avdFrames:new Map()};
  }).catch(error => {catalog=undefined;throw error;});
  router.get('/', authenticate, async (req,res,next) => {
    res.set('Cache-Control','private, no-store');
    if (req.user.role !== 'prefecture_admin') return res.status(403).json({error:'Доступ только префектуре.'});
    if (!DISTRICTS.has(req.query.district)) return res.status(400).json({error:'Укажите район.'});
    try {
      const [c,photos]=await Promise.all([loadCatalog(),loadSidewalkPhotos(pool)]);
      res.json({points:(c.districts.get(req.query.district)||[]).map(p=>({...p,slots:p.slots.map(slot=>sidewalkSlotStatus(slot,photos.get(slot.id)))}))});
    } catch (error) {next(error);}
  });
  router.use('/district',createAvdSidewalkPhotosRouter({authenticate,pool,loadCatalog,loadEdits:async()=>new Map(),mergePoint:point=>point,scope:'district'}));
  return router;
}
