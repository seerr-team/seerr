import type { MediaType } from '@server/constants/media';
import { getRepository } from '@server/datasource';
import RoutingRuleset from '@server/entity/RoutingRuleset';
import {
  parseRoutingGraph,
  type RoutingResult,
} from '@server/interfaces/api/routingRulesetInterfaces';
import type { MediaContext } from '@server/lib/routing/evaluateRuleset';
import { evaluateRuleset } from '@server/lib/routing/evaluateRuleset';
import { validateRulesetServices } from '@server/lib/routing/validateRuleset';
import type { RuleCoverage } from '@server/lib/serviceDefaults';
import { resolveService, servicesFor } from '@server/lib/serviceDefaults';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';

export async function resolveRouting(
  mediaType: 'movie' | 'tv',
  is4k: boolean,
  mediaContext: MediaContext
): Promise<RoutingResult | null> {
  const rulesetRepository = getRepository(RoutingRuleset);
  const rulesets = await rulesetRepository.find({
    where: {
      mediaType,
      is4k,
      isActive: true,
    },
    order: { createdAt: 'ASC' },
  });

  const settings = getSettings();
  const services = mediaType === 'movie' ? settings.radarr : settings.sonarr;
  const serviceIds = services.map((s) => s.id);

  for (const ruleset of rulesets) {
    const graph = parseRoutingGraph(ruleset.graph);

    const validation = validateRulesetServices(graph, serviceIds);
    if (!validation.isValid) {
      logger.warn('Skipping routing ruleset with invalid service references.', {
        label: 'Routing',
        rulesetId: ruleset.id,
        rulesetName: ruleset.name,
        invalidNodeIds: validation.invalidNodeIds,
      });
      continue;
    }

    const result = evaluateRuleset(graph, mediaContext);

    if (result) {
      logger.debug('Routing ruleset matched.', {
        label: 'Routing',
        rulesetId: ruleset.id,
        rulesetName: ruleset.name,
        result,
      });
      return result;
    }
  }

  return null;
}

export type RoutedOptions = Pick<
  RoutingResult,
  'profileId' | 'rootFolder' | 'languageProfileId' | 'tags'
>;

// Profiles, folders and tags belong to the server routing picked, so they only
// apply when the request is going to that server
export function routedOptions({
  result,
  mediaType,
  is4k,
  serviceId,
}: {
  result: RoutingResult | null;
  mediaType: MediaType;
  is4k: boolean;
  serviceId?: number | null;
}): RoutedOptions {
  if (!result || result.declined) {
    return {};
  }

  const services = servicesFor(mediaType);
  const { service: target } = resolveService(services, is4k, serviceId);
  const { service: routed } = resolveService(services, is4k, result.serverId);

  if (!routed || routed.id !== target?.id) {
    return {};
  }

  return {
    profileId: result.profileId,
    rootFolder: result.rootFolder,
    languageProfileId: result.languageProfileId,
    tags: result.tags,
  };
}

export function routingCoverage(options: RoutedOptions): RuleCoverage {
  return {
    rootFolder: !!options.rootFolder,
    profileId: !!options.profileId,
    tags: !!options.tags,
  };
}
