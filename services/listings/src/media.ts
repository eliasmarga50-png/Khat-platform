import { Router } from 'express';
import { asyncHandler } from '@khat/platform';
import type { ListingsRuntime } from './http.js';

export function createMediaRouter(runtime: ListingsRuntime): Router {
  const router = Router();
  router.get(
    '/api/v1/media/:key',
    asyncHandler(async (req, res) => {
      const key = Array.isArray(req.params.key) ? req.params.key[0] : req.params.key;
      if (!key || key.includes('/') || key.includes('..')) {
        res.status(404).end();
        return;
      }
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (runtime.storage.read) {
        try {
          const file = await runtime.storage.read(key);
          res.setHeader('Content-Type', file.contentType);
          res.setHeader('Content-Disposition', 'inline');
          res.send(file.body);
        } catch (error) {
          const candidate = error as NodeJS.ErrnoException;
          if (candidate.code === 'ENOENT') {
            res.status(404).end();
            return;
          }
          throw error;
        }
        return;
      }
      res.redirect(302, await runtime.storage.publicUrl(key));
    }),
  );
  return router;
}
