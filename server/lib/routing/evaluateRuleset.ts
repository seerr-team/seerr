import type {
  ConditionNodeData,
  RoutingEdge,
  RoutingGraph,
  RoutingNode,
  RoutingResult,
} from '@server/interfaces/api/routingRulesetInterfaces';
import logger from '@server/logger';

export interface MediaContext {
  genreIds: number[];
  language: string;
  keywordIds: number[];
  year?: number;
  rating?: number;
  userId: number;
  studioIds?: number[];
  networkIds?: number[];
  runtime?: number;
  status?: string;
  originCountry?: string[];
  certification?: string;
}

function toNumbers(value: ConditionNodeData['value']): number[] {
  return Array.isArray(value) ? value.map(Number) : [Number(value)];
}

function toStrings(value: ConditionNodeData['value']): string[] {
  return Array.isArray(value) ? value.map(String) : [String(value)];
}

function compareNumeric(
  operator: ConditionNodeData['operator'],
  contextValue: number | undefined,
  targetValue: number
): boolean {
  if (contextValue === undefined) return false;
  switch (operator) {
    case '==':
      return contextValue === targetValue;
    case '!=':
      return contextValue !== targetValue;
    case '<':
      return contextValue < targetValue;
    case '<=':
      return contextValue <= targetValue;
    case '>':
      return contextValue > targetValue;
    case '>=':
      return contextValue >= targetValue;
    default:
      return false;
  }
}

function compareArrayOverlap(
  operator: ConditionNodeData['operator'],
  contextValues: (string | number)[],
  targetValues: (string | number)[]
): boolean {
  const matched = targetValues.some((t) => contextValues.includes(t));
  return operator === '==' || operator === 'contains'
    ? matched
    : operator === '!=' || operator === 'not_contains'
      ? !matched
      : false;
}

function compareScalarMembership(
  operator: ConditionNodeData['operator'],
  contextValue: string | number | undefined,
  targetValues: (string | number)[]
): boolean {
  if (contextValue === undefined) return false;
  const matched = targetValues.includes(contextValue);
  return operator === '==' || operator === 'contains'
    ? matched
    : operator === '!=' || operator === 'not_contains'
      ? !matched
      : false;
}

type FieldEvaluator = (
  operator: ConditionNodeData['operator'],
  value: ConditionNodeData['value'],
  context: MediaContext
) => boolean;

const fieldEvaluators: Record<ConditionNodeData['field'], FieldEvaluator> = {
  // Array overlap — number IDs
  genre: (op, val, ctx) =>
    compareArrayOverlap(op, ctx.genreIds, toNumbers(val)),
  keyword: (op, val, ctx) =>
    compareArrayOverlap(op, ctx.keywordIds, toNumbers(val)),
  studio: (op, val, ctx) =>
    compareArrayOverlap(op, ctx.studioIds ?? [], toNumbers(val)),
  network: (op, val, ctx) =>
    compareArrayOverlap(op, ctx.networkIds ?? [], toNumbers(val)),

  // Array overlap — strings
  originCountry: (op, val, ctx) =>
    compareArrayOverlap(op, ctx.originCountry ?? [], toStrings(val)),

  // Scalar membership
  language: (op, val, ctx) =>
    compareScalarMembership(op, ctx.language, toStrings(val)),
  user: (op, val, ctx) =>
    compareScalarMembership(op, ctx.userId, toNumbers(val)),
  status: (op, val, ctx) =>
    compareScalarMembership(op, ctx.status, toStrings(val)),
  certification: (op, val, ctx) =>
    compareScalarMembership(op, ctx.certification, toStrings(val)),

  // Numeric
  year: (op, val, ctx) => compareNumeric(op, ctx.year, Number(val)),
  rating: (op, val, ctx) => compareNumeric(op, ctx.rating, Number(val)),
  runtime: (op, val, ctx) => compareNumeric(op, ctx.runtime, Number(val)),
};

function evaluateCondition(
  condition: ConditionNodeData,
  context: MediaContext
): boolean {
  const evaluator = fieldEvaluators[condition.field];
  if (!evaluator) return false;
  return evaluator(condition.operator, condition.value, context);
}

export function evaluateRuleset(
  graph: RoutingGraph,
  context: MediaContext
): RoutingResult | null {
  const nodeMap = new Map<string, RoutingNode>();
  for (const node of graph.nodes) {
    nodeMap.set(node.id, node);
  }

  // Build adjacency: source+handle -> target
  const edgeMap = new Map<string, RoutingEdge[]>();
  for (const edge of graph.edges) {
    const key = edge.source;
    const existing = edgeMap.get(key) ?? [];
    existing.push(edge);
    edgeMap.set(key, existing);
  }

  // Find start node
  const startNode = graph.nodes.find((n) => n.type === 'start');
  if (!startNode) {
    logger.warn('Routing ruleset has no start node', {
      label: 'Routing',
    });
    return null;
  }

  // Walk the tree
  let currentNode: RoutingNode | undefined = startNode;
  const visited = new Set<string>();

  while (currentNode) {
    if (visited.has(currentNode.id)) {
      logger.warn('Cycle detected in routing ruleset', {
        label: 'Routing',
        nodeId: currentNode.id,
      });
      return null;
    }
    visited.add(currentNode.id);

    if (currentNode.type === 'action') {
      return {
        serverId: currentNode.data.serverId,
        profileId: currentNode.data.profileId,
        rootFolder: currentNode.data.rootFolder,
        tags: currentNode.data.tags,
        languageProfileId: currentNode.data.languageProfileId,
      };
    }

    if (currentNode.type === 'decline') {
      return { declined: true };
    }

    const nodeEdges: RoutingEdge[] = edgeMap.get(currentNode.id) ?? [];

    if (currentNode.type === 'start') {
      // Follow the 'next' edge from start
      const nextEdge = nodeEdges.find(
        (e: RoutingEdge) => e.sourceHandle === 'next'
      );
      currentNode = nextEdge ? nodeMap.get(nextEdge.target) : undefined;
    } else if (currentNode.type === 'condition') {
      const result = evaluateCondition(currentNode.data, context);
      const handle = result ? 'true' : 'false';
      const nextEdge = nodeEdges.find(
        (e: RoutingEdge) => e.sourceHandle === handle
      );
      currentNode = nextEdge ? nodeMap.get(nextEdge.target) : undefined;
    } else {
      currentNode = undefined;
    }
  }

  // No action node reached — use defaults
  return null;
}
