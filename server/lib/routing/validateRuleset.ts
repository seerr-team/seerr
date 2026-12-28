import type { RoutingGraph } from '@server/interfaces/api/routingRulesetInterfaces';

export interface RulesetValidation {
  isValid: boolean;
  invalidNodeIds: string[];
}

export function validateRulesetServices(
  graph: RoutingGraph,
  serviceIds: number[]
): RulesetValidation {
  const serviceIdSet = new Set(serviceIds);
  const invalidNodeIds: string[] = [];

  for (const node of graph.nodes) {
    if (node.type === 'action') {
      if (
        node.data.serverId !== undefined &&
        !serviceIdSet.has(node.data.serverId)
      ) {
        invalidNodeIds.push(node.id);
      }
    }
  }

  return {
    isValid: invalidNodeIds.length === 0,
    invalidNodeIds,
  };
}
