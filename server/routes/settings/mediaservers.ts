import { MediaServerType } from '@server/constants/server';
import { startJobs } from '@server/job/schedule';
import {
  fetchMediaServerLibraries,
  isJellyfinType,
  isPlexType,
  probeMediaServer,
} from '@server/lib/mediaServers';
import type { AdditionalMediaServer } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import { randomUUID } from 'crypto';
import { Router } from 'express';
import { z } from 'zod';

const mediaServerRoutes = Router();

const mediaServerSchema = z
  .object({
    type: z.union([
      z.literal(MediaServerType.PLEX),
      z.literal(MediaServerType.JELLYFIN),
      z.literal(MediaServerType.EMBY),
    ]),
    ip: z.string().trim().min(1),
    port: z.number().int().min(1).max(65535),
    useSsl: z.boolean().default(false),
    urlBase: z.string().trim().default(''),
    externalUrl: z.string().trim().default(''),
    token: z.string().trim().default(''),
  })
  .refine(({ type, token }) => isPlexType(type) || token.length > 0);

const libraryUpdateSchema = z.object({
  enabled: z.boolean(),
});

const findServer = (id: string): AdditionalMediaServer | undefined =>
  getSettings().mediaServers.find((server) => server.id === id);

/** Scanning the same server twice would only produce duplicate play links */
const isAlreadyConfigured = (serverId: string, ignoredId?: string): boolean => {
  const { main, plex, jellyfin, mediaServers } = getSettings();

  return (
    (isPlexType(main.mediaServerType) && plex.machineId === serverId) ||
    (isJellyfinType(main.mediaServerType) && jellyfin.serverId === serverId) ||
    mediaServers.some(
      (server) => server.serverId === serverId && server.id !== ignoredId
    )
  );
};

const connectionError = (e: Error & { errorCode?: string }) => {
  logger.error('Something went wrong connecting to media server', {
    label: 'API',
    errorMessage: e.message || e.errorCode,
  });

  return { status: 502, message: 'Unable to connect to media server.' };
};

mediaServerRoutes.get('/', (_req, res) => {
  return res.status(200).json(getSettings().mediaServers);
});

mediaServerRoutes.post('/', async (req, res, next) => {
  const body = mediaServerSchema.safeParse(req.body);

  if (!body.success) {
    return next({ status: 400, message: 'Invalid request body.' });
  }

  let server: AdditionalMediaServer;

  try {
    server = {
      ...body.data,
      ...(await probeMediaServer(body.data)),
      id: randomUUID(),
      libraries: [],
    };
    server.libraries = await fetchMediaServerLibraries(server);
  } catch (e) {
    return next(connectionError(e));
  }

  if (isAlreadyConfigured(server.serverId)) {
    return next({
      status: 409,
      message: 'This media server is already configured.',
    });
  }

  const settings = getSettings();
  settings.mediaServers = [...settings.mediaServers, server];
  await settings.save();
  startJobs();

  return res.status(201).json(server);
});

mediaServerRoutes.put<{ id: string }>('/:id', async (req, res, next) => {
  const body = mediaServerSchema.safeParse(req.body);

  if (!body.success) {
    return next({ status: 400, message: 'Invalid request body.' });
  }

  const current = findServer(req.params.id);

  if (!current) {
    return next({ status: 404, message: 'Media server not found.' });
  }

  let updated: AdditionalMediaServer;

  try {
    const probed = await probeMediaServer(body.data);
    const isSameServer = probed.serverId === current.serverId;

    updated = {
      ...body.data,
      ...probed,
      // Item IDs are only meaningful on the server they came from, so a
      // different server must not inherit the ones stored under the old ID
      id: isSameServer ? current.id : randomUUID(),
      libraries: isSameServer ? current.libraries : [],
    };
    updated.libraries = await fetchMediaServerLibraries(updated);
  } catch (e) {
    return next(connectionError(e));
  }

  if (isAlreadyConfigured(updated.serverId, current.id)) {
    return next({
      status: 409,
      message: 'This media server is already configured.',
    });
  }

  const settings = getSettings();
  settings.mediaServers = settings.mediaServers.map((server) =>
    server.id === current.id ? updated : server
  );
  await settings.save();
  startJobs();

  return res.status(200).json(updated);
});

mediaServerRoutes.delete<{ id: string }>('/:id', async (req, res, next) => {
  const server = findServer(req.params.id);

  if (!server) {
    return next({ status: 404, message: 'Media server not found.' });
  }

  const settings = getSettings();
  settings.mediaServers = settings.mediaServers.filter(
    ({ id }) => id !== server.id
  );
  await settings.save();
  startJobs();

  return res.status(200).json(server);
});

mediaServerRoutes.post<{ id: string }>(
  '/:id/library/sync',
  async (req, res, next) => {
    const server = findServer(req.params.id);

    if (!server) {
      return next({ status: 404, message: 'Media server not found.' });
    }

    try {
      server.libraries = await fetchMediaServerLibraries(server);
    } catch (e) {
      return next(connectionError(e));
    }

    await getSettings().save();

    return res.status(200).json(server.libraries);
  }
);

mediaServerRoutes.put<{ id: string; libraryId: string }>(
  '/:id/library/:libraryId',
  async (req, res, next) => {
    const body = libraryUpdateSchema.safeParse(req.body);

    if (!body.success) {
      return next({ status: 400, message: 'Invalid request body.' });
    }

    const library = findServer(req.params.id)?.libraries.find(
      ({ id }) => id === req.params.libraryId
    );

    if (!library) {
      return next({ status: 404, message: 'Library does not exist.' });
    }

    library.enabled = body.data.enabled;
    await getSettings().save();

    return res.status(200).json(library);
  }
);

export default mediaServerRoutes;
