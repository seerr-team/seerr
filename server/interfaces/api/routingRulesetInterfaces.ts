import { z } from 'zod';

const startNodeDataSchema = z.object({
  label: z.string().optional(),
});

const conditionNodeDataSchema = z.object({
  field: z.enum([
    'genre',
    'language',
    'keyword',
    'year',
    'rating',
    'user',
    'studio',
    'network',
    'runtime',
    'status',
    'originCountry',
    'certification',
  ]),
  operator: z.enum([
    '==',
    '!=',
    '<',
    '<=',
    '>',
    '>=',
    'contains',
    'not_contains',
  ]),
  value: z.union([
    z.string(),
    z.number(),
    z.array(z.union([z.string(), z.number()])),
  ]),
});

const actionNodeDataSchema = z.object({
  serverId: z.number().optional(),
  profileId: z.number().optional(),
  rootFolder: z.string().optional(),
  tags: z.array(z.number()).optional(),
  languageProfileId: z.number().optional(),
});

const declineNodeDataSchema = z.object({
  reason: z.string().optional(),
});

const routingNodeSchema = z.discriminatedUnion('type', [
  z.object({
    id: z.string(),
    type: z.literal('start'),
    position: z.object({ x: z.number(), y: z.number() }),
    data: startNodeDataSchema,
  }),
  z.object({
    id: z.string(),
    type: z.literal('condition'),
    position: z.object({ x: z.number(), y: z.number() }),
    data: conditionNodeDataSchema,
  }),
  z.object({
    id: z.string(),
    type: z.literal('action'),
    position: z.object({ x: z.number(), y: z.number() }),
    data: actionNodeDataSchema,
  }),
  z.object({
    id: z.string(),
    type: z.literal('decline'),
    position: z.object({ x: z.number(), y: z.number() }),
    data: declineNodeDataSchema,
  }),
]);

const routingEdgeSchema = z.object({
  id: z.string(),
  source: z.string(),
  target: z.string(),
  sourceHandle: z.enum(['true', 'false', 'next']),
});

export const routingGraphSchema = z.object({
  nodes: z.array(routingNodeSchema),
  edges: z.array(routingEdgeSchema),
});

export type StartNodeData = z.infer<typeof startNodeDataSchema>;
export type ConditionNodeData = z.infer<typeof conditionNodeDataSchema>;
export type ActionNodeData = z.infer<typeof actionNodeDataSchema>;
export type DeclineNodeData = z.infer<typeof declineNodeDataSchema>;
export type RoutingNodeData =
  | StartNodeData
  | ConditionNodeData
  | ActionNodeData
  | DeclineNodeData;
export type RoutingNode = z.infer<typeof routingNodeSchema>;
export type RoutingEdge = z.infer<typeof routingEdgeSchema>;
export type RoutingGraph = z.infer<typeof routingGraphSchema>;

export function parseRoutingGraph(json: string): RoutingGraph {
  return routingGraphSchema.parse(JSON.parse(json));
}

export interface RoutingResult {
  serverId?: number;
  profileId?: number;
  rootFolder?: string;
  tags?: number[];
  languageProfileId?: number;
  declined?: boolean;
}

export interface RoutingPreviewResult {
  match: boolean;
  declined: boolean;
  serverName?: string;
  serverId?: number;
  profileId?: number;
  rootFolder?: string;
  tags?: number[];
  languageProfileId?: number;
}
