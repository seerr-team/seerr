import Button from '@app/components/Common/Button';
import ActionNode from '@app/components/Settings/RoutingRuleset/nodes/ActionNode';
import ConditionNode from '@app/components/Settings/RoutingRuleset/nodes/ConditionNode';
import DeclineNode from '@app/components/Settings/RoutingRuleset/nodes/DeclineNode';
import StartNode from '@app/components/Settings/RoutingRuleset/nodes/StartNode';
import useToasts from '@app/hooks/useToasts';
import defineMessages from '@app/utils/defineMessages';
import {
  ArrowLeftIcon,
  CheckIcon,
  ExclamationTriangleIcon,
  PlusIcon,
} from '@heroicons/react/24/solid';
import type RoutingRuleset from '@server/entity/RoutingRuleset';
import type {
  ConditionNodeData,
  RoutingEdge,
  RoutingGraph,
  RoutingNode,
} from '@server/interfaces/api/routingRulesetInterfaces';
import type { RadarrSettings, SonarrSettings } from '@server/lib/settings';
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  addEdge,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type Node,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import axios from 'axios';
import { useCallback, useMemo, useState } from 'react';
import { useIntl } from 'react-intl';

const messages = defineMessages('components.Settings.RoutingRuleset.Editor', {
  addCondition: 'Add Condition',
  addAction: 'Add Action',
  addDecline: 'Add Decline',
  save: 'Save',
  saving: 'Saving…',
  saved: 'Routing ruleset saved successfully!',
  saveFailed: 'Failed to save routing ruleset.',
  back: 'Back',
  validationStartDisconnected:
    'The start node must be connected to another node.',
  validationConditionMissingBranch:
    'Every condition node must have both a true and false connection.',
  validationConditionIncomplete:
    'Every condition node must have a field and value configured.',
  validationUnreachableNode: 'All nodes must be reachable from the start node.',
  validationDanglingPath: 'Every path must end at an action or decline node.',
  validationNoTerminal: 'At least one action or decline node is required.',
  validationDeletedServer:
    'An action node references a server that no longer exists. Please select a valid server.',
  invalidConfiguration: 'Invalid Configuration',
  movie: 'Movie Routing',
  movie4k: '4K Movie Routing',
  tv: 'Series Routing',
  tv4k: '4K Series Routing',
});

const nodeTypes = {
  start: StartNode,
  condition: ConditionNode,
  action: ActionNode,
  decline: DeclineNode,
};

const defaultGraph: RoutingGraph = {
  nodes: [
    {
      id: 'start',
      type: 'start',
      position: { x: 250, y: 0 },
      data: {},
    },
    {
      id: 'action-default',
      type: 'action',
      position: { x: 250, y: 150 },
      data: {},
    },
  ],
  edges: [
    {
      id: 'e-start-next-action-default',
      source: 'start',
      target: 'action-default',
      sourceHandle: 'next',
    },
  ],
};

interface RoutingRulesetEditorProps {
  ruleset: RoutingRuleset;
  radarrServices: RadarrSettings[];
  sonarrServices: SonarrSettings[];
  onBack: () => void;
  onSave: () => void;
}

const RoutingRulesetEditor = ({
  ruleset,
  radarrServices,
  sonarrServices,
  onBack,
  onSave,
}: RoutingRulesetEditorProps) => {
  const intl = useIntl();
  const { addToast } = useToasts();
  const [saving, setSaving] = useState(false);

  const initialGraph: RoutingGraph = useMemo(() => {
    try {
      const parsed = JSON.parse(ruleset.graph) as RoutingGraph;
      if (parsed.nodes && parsed.edges) return parsed;
    } catch {
      // ignore parse errors
    }
    return defaultGraph;
  }, [ruleset.graph]);

  // Inject service data into action nodes and mediaType into condition nodes
  const injectServiceData = useCallback(
    (flowNodes: Node[]) =>
      flowNodes.map((node) => {
        if (node.type === 'action') {
          return {
            ...node,
            data: {
              ...node.data,
              radarrServices,
              sonarrServices,
              mediaType: ruleset.mediaType,
            },
          };
        }
        if (node.type === 'condition') {
          return {
            ...node,
            data: {
              ...node.data,
              mediaType: ruleset.mediaType,
            },
          };
        }
        return node;
      }),
    [radarrServices, sonarrServices, ruleset.mediaType]
  );

  const [nodes, setNodes, onNodesChange] = useNodesState(
    injectServiceData(
      initialGraph.nodes.map((n) => ({
        id: n.id,
        type: n.type,
        position: n.position,
        data: n.data as Record<string, unknown>,
        deletable: n.type !== 'start',
      }))
    )
  );

  const [edges, setEdges, onEdgesChange] = useEdgesState(
    initialGraph.edges.map(
      (e): Edge => ({
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: e.sourceHandle,
        animated: true,
        selectable: true,
        deletable: true,
        style: {
          stroke:
            e.sourceHandle === 'true'
              ? '#22c55e'
              : e.sourceHandle === 'false'
                ? '#ef4444'
                : '#6b7280',
        },
      })
    )
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      const edge: Edge = {
        ...connection,
        id: `e-${connection.source}-${connection.sourceHandle}-${connection.target}`,
        animated: true,
        selectable: true,
        deletable: true,
        style: {
          stroke:
            connection.sourceHandle === 'true'
              ? '#22c55e'
              : connection.sourceHandle === 'false'
                ? '#ef4444'
                : '#6b7280',
        },
      };
      // Replace any existing edge from the same source handle (one connection per handle)
      setEdges((eds: Edge[]) =>
        addEdge(
          edge,
          eds.filter(
            (e) =>
              !(
                e.source === connection.source &&
                e.sourceHandle === connection.sourceHandle
              )
          )
        )
      );
    },
    [setEdges]
  );

  let nodeCounter = nodes.length;

  const addConditionNode = () => {
    const id = `condition-${Date.now()}`;
    nodeCounter++;
    const newNode: Node = {
      id,
      type: 'condition',
      position: { x: 100 + nodeCounter * 30, y: 150 + nodeCounter * 30 },
      data: {
        field: 'genre',
        operator: 'contains',
        value: '',
        mediaType: ruleset.mediaType,
      },
      deletable: true,
    };
    setNodes((nds: Node[]) => [...nds, newNode]);
  };

  const addActionNode = () => {
    const id = `action-${Date.now()}`;
    nodeCounter++;
    const newNode: Node = {
      id,
      type: 'action',
      position: { x: 100 + nodeCounter * 30, y: 300 + nodeCounter * 30 },
      data: {
        radarrServices,
        sonarrServices,
        mediaType: ruleset.mediaType,
      },
      deletable: true,
    };
    setNodes((nds: Node[]) => [...nds, newNode]);
  };

  const addDeclineNode = () => {
    const id = `decline-${Date.now()}`;
    nodeCounter++;
    const newNode: Node = {
      id,
      type: 'decline',
      position: { x: 100 + nodeCounter * 30, y: 300 + nodeCounter * 30 },
      data: {},
      deletable: true,
    };
    setNodes((nds: Node[]) => [...nds, newNode]);
  };

  const validationError = useMemo((): string | null => {
    // 1. Must have at least one action or decline node
    const hasTerminal = nodes.some(
      (n) => n.type === 'action' || n.type === 'decline'
    );
    if (!hasTerminal) {
      return intl.formatMessage(messages.validationNoTerminal);
    }

    // 2. Start node must have an outgoing edge
    const startOutgoing = edges.filter((e) => e.source === 'start');
    if (startOutgoing.length === 0) {
      return intl.formatMessage(messages.validationStartDisconnected);
    }

    // 3. Every condition node must have both true and false outgoing edges
    const conditionNodes = nodes.filter((n) => n.type === 'condition');
    for (const cn of conditionNodes) {
      const outgoing = edges.filter((e) => e.source === cn.id);
      const hasTrue = outgoing.some((e) => e.sourceHandle === 'true');
      const hasFalse = outgoing.some((e) => e.sourceHandle === 'false');
      if (!hasTrue || !hasFalse) {
        return intl.formatMessage(messages.validationConditionMissingBranch);
      }

      // 4. Condition nodes must have field and value configured
      const data = cn.data as unknown as ConditionNodeData;
      if (
        !data.field ||
        data.value === '' ||
        data.value === undefined ||
        (Array.isArray(data.value) && data.value.length === 0)
      ) {
        return intl.formatMessage(messages.validationConditionIncomplete);
      }
    }

    // 5. All non-start nodes must be reachable from start
    const reachable = new Set<string>(['start']);
    const queue = ['start'];
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const edge of edges) {
        if (edge.source === current && !reachable.has(edge.target)) {
          reachable.add(edge.target);
          queue.push(edge.target);
        }
      }
    }
    const unreachable = nodes.filter((n) => !reachable.has(n.id));
    if (unreachable.length > 0) {
      return intl.formatMessage(messages.validationUnreachableNode);
    }

    // 6. Every path from start must terminate at an action or decline node
    const nodeMap = new Map(nodes.map((n) => [n.id, n]));
    const allTerminate = (nodeId: string, visited: Set<string>): boolean => {
      if (visited.has(nodeId)) return false;
      visited.add(nodeId);
      const node = nodeMap.get(nodeId);
      if (!node) return false;
      if (node.type === 'action' || node.type === 'decline') return true;

      const outgoing = edges.filter((e) => e.source === nodeId);

      if (node.type === 'condition') {
        const trueEdge = outgoing.find((e) => e.sourceHandle === 'true');
        const falseEdge = outgoing.find((e) => e.sourceHandle === 'false');
        if (!trueEdge || !falseEdge) return false;
        return (
          allTerminate(trueEdge.target, new Set(visited)) &&
          allTerminate(falseEdge.target, new Set(visited))
        );
      }

      if (outgoing.length === 0) return false;
      return outgoing.every((e) => allTerminate(e.target, new Set(visited)));
    };

    if (!allTerminate('start', new Set())) {
      return intl.formatMessage(messages.validationDanglingPath);
    }

    // 7. Action nodes must not reference deleted servers
    const services =
      ruleset.mediaType === 'movie' ? radarrServices : sonarrServices;
    const serviceIds = new Set(services.map((s) => s.id));
    const hasOrphanedServer = nodes.some((n) => {
      if (n.type !== 'action') return false;
      const serverId = (n.data as Record<string, unknown>).serverId as
        | number
        | undefined;
      return serverId !== undefined && !serviceIds.has(serverId);
    });
    if (hasOrphanedServer) {
      return intl.formatMessage(messages.validationDeletedServer);
    }

    return null;
  }, [nodes, edges, intl, ruleset.mediaType, radarrServices, sonarrServices]);

  const isValid = validationError === null;

  const handleSave = async () => {
    if (!isValid) return;

    setSaving(true);
    try {
      // Build graph JSON, stripping injected data from nodes
      const graphNodes: RoutingNode[] = nodes.map((n) => {
        const nodeData = { ...n.data };
        if (n.type === 'action') {
          delete (nodeData as Record<string, unknown>).radarrServices;
          delete (nodeData as Record<string, unknown>).sonarrServices;
          delete (nodeData as Record<string, unknown>).mediaType;
        }
        if (n.type === 'condition') {
          delete (nodeData as Record<string, unknown>).mediaType;
        }
        return {
          id: n.id,
          type: n.type,
          position: n.position,
          data: nodeData,
        } as RoutingNode;
      });

      const graphEdges: RoutingEdge[] = edges.map((e: Edge) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: (e.sourceHandle ?? 'next') as RoutingEdge['sourceHandle'],
      }));

      const graph: RoutingGraph = { nodes: graphNodes, edges: graphEdges };

      if (ruleset.id === 0) {
        await axios.post('/api/v1/routingRuleset', {
          name: ruleset.name,
          mediaType: ruleset.mediaType,
          is4k: ruleset.is4k,
          graph,
        });
      } else {
        await axios.put(`/api/v1/routingRuleset/${ruleset.id}`, {
          graph,
        });
      }

      addToast(intl.formatMessage(messages.saved), {
        appearance: 'success',
        autoDismiss: true,
      });
      onSave();
    } catch {
      addToast(intl.formatMessage(messages.saveFailed), {
        appearance: 'error',
        autoDismiss: true,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex h-[calc(100vh-13rem)] min-h-96 flex-col">
      <div className="mb-4 flex items-center gap-4">
        <Button buttonType="default" onClick={onBack}>
          <ArrowLeftIcon />
          <span>{intl.formatMessage(messages.back)}</span>
        </Button>
        <h3 className="text-lg font-medium text-white">
          {intl.formatMessage(
            ruleset.is4k
              ? ruleset.mediaType === 'movie'
                ? messages.movie4k
                : messages.tv4k
              : ruleset.mediaType === 'movie'
                ? messages.movie
                : messages.tv
          )}
        </h3>
        <div className="flex gap-2">
          <Button buttonType="default" onClick={addConditionNode}>
            <PlusIcon />
            <span>{intl.formatMessage(messages.addCondition)}</span>
          </Button>
          <Button buttonType="default" onClick={addActionNode}>
            <PlusIcon />
            <span>{intl.formatMessage(messages.addAction)}</span>
          </Button>
          <Button buttonType="default" onClick={addDeclineNode}>
            <PlusIcon />
            <span>{intl.formatMessage(messages.addDecline)}</span>
          </Button>
        </div>
        <div className="ml-auto flex items-center gap-3">
          {validationError && (
            <span className="text-sm text-red-400">{validationError}</span>
          )}
          <Button
            buttonType={isValid ? 'primary' : 'danger'}
            onClick={handleSave}
            disabled={!isValid || saving}
          >
            {isValid ? <CheckIcon /> : <ExclamationTriangleIcon />}
            <span>
              {saving
                ? intl.formatMessage(messages.saving)
                : isValid
                  ? intl.formatMessage(messages.save)
                  : intl.formatMessage(messages.invalidConfiguration)}
            </span>
          </Button>
        </div>
      </div>
      <div className="flex-1 overflow-hidden rounded-lg border border-gray-600">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          nodeTypes={nodeTypes}
          fitView
          deleteKeyCode={['Backspace', 'Delete']}
          edgesFocusable
          className="bg-gray-900"
        >
          <Background
            variant={BackgroundVariant.Dots}
            gap={16}
            size={1}
            color="#374151"
          />
          <Controls className="!border-gray-600 !bg-gray-800 [&>button:hover]:!bg-gray-600 [&>button]:!border-gray-600 [&>button]:!bg-gray-700 [&>button]:!text-gray-300" />
          <MiniMap
            className="!border-gray-600 !bg-gray-800"
            nodeColor={(node) => {
              switch (node.type) {
                case 'start':
                  return '#22c55e';
                case 'condition':
                  return '#3b82f6';
                case 'action':
                  return '#f59e0b';
                case 'decline':
                  return '#ef4444';
                default:
                  return '#6b7280';
              }
            }}
          />
        </ReactFlow>
      </div>
    </div>
  );
};

export default RoutingRulesetEditor;
