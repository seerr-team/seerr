import TheMovieDb from '@server/api/themoviedb';
import { getRepository } from '@server/datasource';
import RoutingRuleset from '@server/entity/RoutingRuleset';
import {
  parseRoutingGraph,
  type RoutingGraph,
  type RoutingPreviewResult,
} from '@server/interfaces/api/routingRulesetInterfaces';
import { Permission } from '@server/lib/permissions';
import { buildMediaContext } from '@server/lib/routing/buildMediaContext';
import { resolveRouting } from '@server/lib/routing/resolveRouting';
import { validateRulesetServices } from '@server/lib/routing/validateRuleset';
import type { SonarrSettings } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import { isAuthenticated } from '@server/middleware/auth';
import { Router } from 'express';

const routingRulesetRoutes = Router();

routingRulesetRoutes.get(
  '/preview',
  isAuthenticated([Permission.REQUEST_ADVANCED, Permission.MANAGE_REQUESTS], {
    type: 'or',
  }),
  async (req, res, next) => {
    const tmdbId = Number(req.query.tmdbId);
    const mediaType = req.query.mediaType as 'movie' | 'tv';
    const is4k = req.query.is4k === 'true';
    const userId = req.user?.hasPermission(Permission.ADMIN)
      ? Number(req.query.userId) || req.user?.id
      : req.user?.id;

    if (!tmdbId || !mediaType || !userId) {
      return next({
        status: 400,
        message: 'Missing required query parameters: tmdbId, mediaType.',
      });
    }

    try {
      const tmdb = new TheMovieDb();
      const tmdbMedia =
        mediaType === 'movie'
          ? await tmdb.getMovie({ movieId: tmdbId })
          : await tmdb.getTvShow({ tvId: tmdbId });

      const mediaContext = buildMediaContext(tmdbMedia, userId);
      const result = await resolveRouting(mediaType, is4k, mediaContext);

      const preview: RoutingPreviewResult = {
        match: false,
        declined: false,
      };

      if (result) {
        if (result.declined) {
          preview.match = true;
          preview.declined = true;
        } else {
          // Compare against defaults — only flag fields that differ
          const settings = getSettings();
          const servers =
            mediaType === 'movie' ? settings.radarr : settings.sonarr;
          const defaultServer = servers.find(
            (s) => s.isDefault && s.is4k === is4k
          );

          if (
            result.serverId !== undefined &&
            defaultServer?.id !== result.serverId
          ) {
            preview.serverId = result.serverId;
            const server = servers.find((s) => s.id === result.serverId);
            if (server) {
              preview.serverName = server.name;
            }
          }

          if (
            result.profileId !== undefined &&
            defaultServer?.activeProfileId !== result.profileId
          ) {
            preview.profileId = result.profileId;
          }

          if (
            result.rootFolder !== undefined &&
            defaultServer?.activeDirectory !== result.rootFolder
          ) {
            preview.rootFolder = result.rootFolder;
          }

          if (result.languageProfileId !== undefined && defaultServer) {
            const defaultLangId =
              mediaType === 'tv'
                ? (defaultServer as SonarrSettings).activeLanguageProfileId
                : undefined;
            if (defaultLangId !== result.languageProfileId) {
              preview.languageProfileId = result.languageProfileId;
            }
          }

          if (result.tags && result.tags.length > 0) {
            const defaultTags = defaultServer?.tags ?? [];
            const tagsMatch =
              result.tags.length === defaultTags.length &&
              result.tags.every((t) => defaultTags.includes(t));
            if (!tagsMatch) {
              preview.tags = result.tags;
            }
          }

          // Only set match if something actually differs from defaults
          if (
            preview.serverId !== undefined ||
            preview.profileId !== undefined ||
            preview.rootFolder !== undefined ||
            preview.languageProfileId !== undefined ||
            preview.tags !== undefined
          ) {
            preview.match = true;
          }
        }
      }

      return res.status(200).json(preview);
    } catch (e) {
      logger.error('Failed to generate routing preview.', {
        label: 'Routing',
        message: (e as Error).message,
      });
      next({ status: 500, message: (e as Error).message });
    }
  }
);

routingRulesetRoutes.get(
  '/',
  isAuthenticated(Permission.ADMIN),
  async (_req, res, next) => {
    const repository = getRepository(RoutingRuleset);

    try {
      const rulesets = await repository.find({
        order: { createdAt: 'ASC' },
      });

      const settings = getSettings();
      const enriched = rulesets.map((ruleset) => {
        const services =
          ruleset.mediaType === 'movie' ? settings.radarr : settings.sonarr;
        const graph = parseRoutingGraph(ruleset.graph);
        const validation = validateRulesetServices(
          graph,
          services.map((s) => s.id)
        );
        return {
          ...ruleset,
          isValid: validation.isValid,
          invalidNodeIds: validation.invalidNodeIds,
        };
      });

      return res.status(200).json(enriched);
    } catch (e) {
      next({ status: 500, message: (e as Error).message });
    }
  }
);

routingRulesetRoutes.get<{ id: string }>(
  '/:id',
  isAuthenticated(Permission.ADMIN),
  async (req, res, next) => {
    const repository = getRepository(RoutingRuleset);

    try {
      const ruleset = await repository.findOne({
        where: { id: Number(req.params.id) },
      });

      if (!ruleset) {
        return next({ status: 404, message: 'Routing ruleset not found.' });
      }

      const settings = getSettings();
      const services =
        ruleset.mediaType === 'movie' ? settings.radarr : settings.sonarr;
      const graph = parseRoutingGraph(ruleset.graph);
      const validation = validateRulesetServices(
        graph,
        services.map((s) => s.id)
      );

      return res.status(200).json({
        ...ruleset,
        isValid: validation.isValid,
        invalidNodeIds: validation.invalidNodeIds,
      });
    } catch (e) {
      next({ status: 500, message: (e as Error).message });
    }
  }
);

routingRulesetRoutes.post<
  Record<string, string>,
  RoutingRuleset,
  {
    name: string;
    mediaType: 'movie' | 'tv';
    is4k?: boolean;
    graph: RoutingGraph;
    isActive?: boolean;
  }
>('/', isAuthenticated(Permission.ADMIN), async (req, res, next) => {
  const repository = getRepository(RoutingRuleset);

  try {
    if (!req.body.name || !req.body.mediaType || !req.body.graph) {
      return next({
        status: 400,
        message: 'Missing required fields: name, mediaType, graph.',
      });
    }

    const existing = await repository.findOne({
      where: {
        mediaType: req.body.mediaType,
        is4k: req.body.is4k ?? false,
      },
    });

    if (existing) {
      return next({
        status: 409,
        message:
          'A routing ruleset already exists for this media type and quality.',
      });
    }

    const ruleset = new RoutingRuleset({
      name: req.body.name,
      mediaType: req.body.mediaType,
      is4k: req.body.is4k ?? false,
      graph: JSON.stringify(req.body.graph),
      isActive: req.body.isActive ?? true,
    });

    const saved = await repository.save(ruleset);

    logger.info('Routing ruleset created.', {
      label: 'Routing',
      rulesetId: saved.id,
      name: saved.name,
    });

    return res.status(201).json(saved);
  } catch (e) {
    next({ status: 500, message: (e as Error).message });
  }
});

routingRulesetRoutes.put<
  { id: string },
  RoutingRuleset,
  {
    name?: string;
    mediaType?: 'movie' | 'tv';
    is4k?: boolean;
    graph?: RoutingGraph;
    isActive?: boolean;
  }
>('/:id', isAuthenticated(Permission.ADMIN), async (req, res, next) => {
  const repository = getRepository(RoutingRuleset);

  try {
    const ruleset = await repository.findOne({
      where: { id: Number(req.params.id) },
    });

    if (!ruleset) {
      return next({ status: 404, message: 'Routing ruleset not found.' });
    }

    if (req.body.name !== undefined) ruleset.name = req.body.name;
    if (req.body.mediaType !== undefined)
      ruleset.mediaType = req.body.mediaType;
    if (req.body.is4k !== undefined) ruleset.is4k = req.body.is4k;
    if (req.body.graph !== undefined)
      ruleset.graph = JSON.stringify(req.body.graph);
    if (req.body.isActive !== undefined) ruleset.isActive = req.body.isActive;

    const saved = await repository.save(ruleset);

    logger.info('Routing ruleset updated.', {
      label: 'Routing',
      rulesetId: saved.id,
      name: saved.name,
    });

    return res.status(200).json(saved);
  } catch (e) {
    next({ status: 500, message: (e as Error).message });
  }
});

routingRulesetRoutes.delete<{ id: string }>(
  '/:id',
  isAuthenticated(Permission.ADMIN),
  async (req, res, next) => {
    const repository = getRepository(RoutingRuleset);

    try {
      const ruleset = await repository.findOne({
        where: { id: Number(req.params.id) },
      });

      if (!ruleset) {
        return next({ status: 404, message: 'Routing ruleset not found.' });
      }

      await repository.remove(ruleset);

      logger.info('Routing ruleset deleted.', {
        label: 'Routing',
        rulesetId: Number(req.params.id),
      });

      return res.status(200).json(ruleset);
    } catch (e) {
      next({ status: 500, message: (e as Error).message });
    }
  }
);

export default routingRulesetRoutes;
