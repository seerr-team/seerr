import { ombiFileLimit } from '@server/constants/ombi';
import { runImport } from '@server/lib/ombi/database';
import { OmbiConnectionError, readOmbi } from '@server/lib/ombi/remote';
import {
  ExportLimitError,
  ImportError,
  StalePlanError,
  mappings,
} from '@server/lib/ombi/source';
import { Router } from 'express';
import { join } from 'node:path';
import { z } from 'zod';

const payload = z.strictObject({
  source: z.string().min(1).optional(),
  url: z.string().min(1).max(2048).optional(),
  test: z.literal(true).optional(),
  mapping: mappings,
  review: z
    .strictObject({
      digest: z.string().regex(/^[a-f0-9]{64}$/),
      confirmed: z.literal(true),
    })
    .optional(),
});

const ombiRoutes = Router();

ombiRoutes.get('/export.sql', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.download(join(__dirname, '../../lib/ombi/export.sql'), 'ombi-export.sql');
});

let running = false;
ombiRoutes.post('/', async (req, res) => {
  if (process.env.UNSAFE_DO_NOT_USE_DEMO === 'true') return res.sendStatus(403);
  const parsed = payload.safeParse(req.body);
  if (!parsed.success) return res.sendStatus(400);
  const { source, mapping, review, url, test } = parsed.data;
  const key = req.get('X-Ombi-Api-Key');
  if (
    url
      ? source !== undefined || !key || !/^[!-~]{1,256}$/.test(key)
      : !source || key || test
  )
    return res.sendStatus(400);
  if (test && review) return res.sendStatus(400);
  if (source && Buffer.byteLength(source) > ombiFileLimit)
    return res.sendStatus(413);
  if (running) return res.sendStatus(409);
  running = true;
  try {
    let input = source;
    if (url && key) {
      const remote = await readOmbi(url, key, !!test);
      if (!('source' in remote)) return res.json(remote);
      input = remote.source;
    }
    if (!input) return res.sendStatus(400);
    const report = await runImport(
      input,
      mapping,
      review?.digest,
      url ?? 'upload'
    );
    return res.set('Cache-Control', 'no-store').json(report);
  } catch (error) {
    if (error instanceof OmbiConnectionError)
      return res.status(502).json({ reason: error.reason });
    if (error instanceof ExportLimitError) return res.sendStatus(413);
    if (
      error instanceof StalePlanError ||
      ['SQLITE_BUSY', '40001', '55P03', '40P01'].includes(error?.code)
    )
      return res.sendStatus(409);
    if (error instanceof ImportError)
      return res.status(422).json({ message: error.message });
    // Database exceptions may include statements or parameter values.
    return res.sendStatus(500);
  } finally {
    running = false;
  }
});

export default ombiRoutes;
