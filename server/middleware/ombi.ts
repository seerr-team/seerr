import { ombiContentType } from '@server/constants/ombi';
import { Permission } from '@server/lib/permissions';
import { checkUser, isAuthenticated } from '@server/middleware/auth';
import type { RequestHandler } from 'express';
import { json } from 'express';

// Parse the larger vendor body only after session and CSRF middleware, before
// OpenAPI validation. Leave the global 100 KiB JSON limit in place.
const parse = json({ type: ombiContentType, limit: '6mb', inflate: false });
const parseUpload: RequestHandler = (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (!req.is(ombiContentType)) return res.sendStatus(415);
  parse(req, res, (error) => {
    if (error) return res.sendStatus(error.status === 413 ? 413 : 400);
    next();
  });
};
export const ombiUpload = [
  checkUser,
  isAuthenticated(Permission.ADMIN),
  parseUpload,
];
