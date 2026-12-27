import { INestApplication } from '@nestjs/common';
import { json, raw } from 'express';
import { deviceErrorBody } from '../device-profiles/device-profile-error';
const deviceRoutes = [
  '/sync/devices',
  '/sync/device-profile-adoptions',
  '/recovery-admin/device-profiles',
];
/** Called before routes; exact bytes are hashed, never JSON reserialization. */
export function configureRecoveryBodyParser(app: INestApplication) {
  app.use('/recovery/sessions', (req, res, next) => {
    if (req.method === 'POST' && (req.path === '/' || req.path === ''))
      return raw({ type: 'application/json', limit: '16mb', inflate: false })(
        req,
        res,
        next,
      );
    if (req.method === 'PUT' && /^\/[^/]+\/chunks\/[^/]+\/?$/.test(req.path))
      return raw({
        type: 'application/x-ndjson',
        limit: '4mb',
        inflate: false,
      })(req, res, next);
    return next();
  });
  app.use(deviceRoutes, (req, res, next) => {
    const type = req.headers['content-type'];
    if (
      type &&
      !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?\s*$/i.test(
        type,
      )
    ) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(400).json(deviceErrorBody('invalid_contract'));
    }
    return next();
  });
  app.use(
    deviceRoutes,
    json({
      limit: '8kb',
      inflate: false,
      verify: (_req, _res, bytes) => {
        new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      },
    }),
  );
  app.use(json({ limit: '1024kb', inflate: false }));
  app.use((error, req, res, _next) => {
    if (
      deviceRoutes.some(
        (p) =>
          req.originalUrl.toLowerCase() === p ||
          req.originalUrl.toLowerCase().startsWith(p + '/') ||
          req.originalUrl.toLowerCase().startsWith(p + '?'),
      )
    ) {
      res.setHeader('Cache-Control', 'no-store');
      return res
        .status(error.status === 413 ? 413 : 400)
        .json(deviceErrorBody('invalid_contract'));
    }
    res.status(error.status ?? 400).json({
      code: error.status === 413 ? 'body_too_large' : 'invalid_request_body',
    });
  });
}
