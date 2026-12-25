import express from 'express';
import { createPlaygroundPhotoRouter } from './playground-photo.js';
import { createDpspMafRouter } from './dpsp-maf.js';
import { createPedestrianPathsRouter } from './pedestrian-paths.js';
import { createPedestrianPathSheetRouter } from './pedestrian-path-sheet.js';
import { createParkDigitizationRouter } from './park-digitization.js';
import { createYardPathLayerRouter } from './yard-path-layer.js';
import { createStairLayerRouter } from './stair-layer.js';
import { createIdnSignsLayerRouter } from './idn-signs-layer.js';
import { createSidewalkTestLayerRouter } from './sidewalk-test-layer.js';
import { createSidewalkPointsRouter } from './sidewalk-points.js';
import { createPlitkaBridgeRouter } from './plitka-bridge.js';
import { createObjectPositionsRouter } from './object-positions.js';
import { createObjectPhotoPointRepository, createObjectPhotoPointsRouter } from './object-photo-points.js';

// Mount into the existing photo service using its pool, sessions and audit log.
export function createPhotoServicePointsAdapter({ pool, currentUser, boundary }) {
  const repository = createObjectPhotoPointRepository(pool, {
    writeAudit(client, { actorId, eventType, metadata }) {
      return client.query('INSERT INTO audit_log (actor_user_id, action, object_key, metadata) VALUES ($1,$2,$3,$4::jsonb)', [actorId, eventType, metadata.objectKey || null, JSON.stringify(metadata)]);
    },
  });
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '256kb' }));
  const authenticate = async (req, res, next) => {
    try {
      const user = await currentUser(req);
      if (!user) return res.status(401).json({ error: 'Войдите в учётную запись фотослужбы.' });
      req.user = { ...user, sub: user.id };
      next();
    } catch (error) { next(error); }
  };
  app.use('/object-photo-points/playgrounds', createPlaygroundPhotoRouter({ pool, authenticate }));
  app.use('/object-photo-points/dpsp', createDpspMafRouter({ pool, authenticate }));
  app.use('/object-photo-points/pedestrian-paths', createPedestrianPathsRouter({ pool, authenticate }));
  app.use('/object-photo-points/pedestrian-path-sheet', createPedestrianPathSheetRouter({ pool, authenticate }));
  app.use('/object-photo-points/parks', createParkDigitizationRouter({ authenticate, boundary, pool }));
  app.use('/object-photo-points/yard-paths', createYardPathLayerRouter({ authenticate, boundary, pool }));
  app.use('/object-photo-points/stairs', createStairLayerRouter({ authenticate, pool }));
  app.use('/object-photo-points/idn-signs', createIdnSignsLayerRouter({ authenticate, pool }));
  app.use('/object-photo-points/sidewalk-test', createSidewalkTestLayerRouter({ authenticate, boundary, pool }));
  app.use('/object-photo-points/sidewalks', createSidewalkPointsRouter({ pool, authenticate, boundary }));
  app.use('/object-photo-points/plitka', createPlitkaBridgeRouter({ authenticate }));
  app.use('/object-photo-points/object-positions', createObjectPositionsRouter({ pool, authenticate, boundary }));
  app.use('/object-photo-points', createObjectPhotoPointsRouter({ repository, authenticate, boundary }));
  app.use((error, _req, res, _next) => {
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Не удалось обработать запрос.' });
  });
  return app;
}
