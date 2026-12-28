import { SmallLoadingSpinner } from '@app/components/Common/LoadingSpinner';
import type {
  DVRTestResponse,
  SonarrTestResponse,
} from '@app/components/Settings/SettingsServices';
import defineMessages from '@app/utils/defineMessages';
import { ExclamationTriangleIcon, TrashIcon } from '@heroicons/react/24/solid';
import type { ActionNodeData } from '@server/interfaces/api/routingRulesetInterfaces';
import type { RadarrSettings, SonarrSettings } from '@server/lib/settings';
import { Handle, Position, useReactFlow } from '@xyflow/react';
import axios from 'axios';
import { useEffect, useState } from 'react';
import { useIntl } from 'react-intl';

const messages = defineMessages(
  'components.Settings.RoutingRuleset.ActionNode',
  {
    action: 'Action',
    server: 'Server',
    profile: 'Quality Profile',
    rootFolder: 'Root Folder',
    tags: 'Tags',
    languageProfile: 'Language Profile',
    useDefault: 'Use Default',
    loading: 'Loading…',
    loadFailed: 'Failed to load options',
    serverNotFound: 'Server not found. It may have been deleted.',
    deletedServer: 'Deleted Server (ID: {serverId})',
  }
);

interface ActionNodeProps {
  id: string;
  data: ActionNodeData & {
    radarrServices?: RadarrSettings[];
    sonarrServices?: SonarrSettings[];
    mediaType?: 'movie' | 'tv';
  };
}

const ActionNode = ({ id, data }: ActionNodeProps) => {
  const intl = useIntl();
  const { setNodes } = useReactFlow();

  const isSonarr = data.mediaType === 'tv';
  const services = isSonarr
    ? (data.sonarrServices ?? [])
    : (data.radarrServices ?? []);

  const [testResponse, setTestResponse] = useState<
    | (DVRTestResponse & {
        languageProfiles?: SonarrTestResponse['languageProfiles'];
      })
    | null
  >(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);

  const selectedService = services.find((s) => s.id === data.serverId);
  const isOrphaned = data.serverId !== undefined && !selectedService;

  useEffect(() => {
    if (!selectedService) {
      setTestResponse(null);
      setLoadError(false);
      return;
    }

    const fetchServiceData = async () => {
      setLoading(true);
      setLoadError(false);
      try {
        const endpoint = isSonarr
          ? '/api/v1/settings/sonarr/test'
          : '/api/v1/settings/radarr/test';
        const response = await axios.post<SonarrTestResponse>(endpoint, {
          hostname: selectedService.hostname,
          apiKey: selectedService.apiKey,
          port: selectedService.port,
          baseUrl: selectedService.baseUrl,
          useSsl: selectedService.useSsl,
        });
        setTestResponse(response.data);
      } catch {
        setLoadError(true);
        setTestResponse(null);
      } finally {
        setLoading(false);
      }
    };

    fetchServiceData();
  }, [data.serverId, selectedService, isSonarr]);

  const updateData = (updates: Partial<ActionNodeData>) => {
    setNodes((nodes) =>
      nodes.map((node) =>
        node.id === id ? { ...node, data: { ...node.data, ...updates } } : node
      )
    );
  };

  const deleteNode = () => {
    setNodes((nodes) => nodes.filter((node) => node.id !== id));
  };

  const hasOptions = testResponse !== null && !loading;
  const selectClass =
    'nodrag w-full rounded border border-gray-600 bg-gray-700 px-2 py-1 text-sm text-white disabled:opacity-50';

  return (
    <div
      className={`min-w-[220px] rounded-lg border-2 bg-gray-800 shadow-lg ${isOrphaned ? 'border-red-500' : 'border-amber-500'}`}
    >
      <Handle
        type="target"
        position={Position.Top}
        className="!h-3 !w-3 !border-2 !border-amber-400 !bg-amber-600"
      />
      <div className="flex items-center justify-between border-b border-gray-600 px-3 py-1.5">
        <span className="text-xs font-semibold uppercase tracking-wide text-amber-300">
          {intl.formatMessage(messages.action)}
        </span>
        <button
          onClick={deleteNode}
          className="text-gray-400 transition hover:text-red-400"
        >
          <TrashIcon className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="nowheel space-y-2 p-3">
        {/* Orphaned server warning */}
        {isOrphaned && (
          <div className="flex items-center gap-1.5 rounded bg-red-900/50 px-2 py-1.5 text-xs text-red-300">
            <ExclamationTriangleIcon className="h-4 w-4 flex-shrink-0" />
            <span>{intl.formatMessage(messages.serverNotFound)}</span>
          </div>
        )}

        {/* Server selector */}
        <div>
          <label className="mb-1 block text-xs text-gray-400">
            {intl.formatMessage(messages.server)}
          </label>
          <select
            value={data.serverId ?? ''}
            onChange={(e) =>
              updateData({
                serverId: e.target.value ? Number(e.target.value) : undefined,
                profileId: undefined,
                rootFolder: undefined,
                tags: undefined,
                languageProfileId: undefined,
              })
            }
            className={selectClass}
          >
            <option value="">{intl.formatMessage(messages.useDefault)}</option>
            {isOrphaned && (
              <option value={data.serverId} disabled>
                {intl.formatMessage(messages.deletedServer, {
                  serverId: data.serverId,
                })}
              </option>
            )}
            {services.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>

        {/* Loading indicator */}
        {loading && (
          <div className="flex items-center gap-2 text-xs text-gray-400">
            <SmallLoadingSpinner />
            <span>{intl.formatMessage(messages.loading)}</span>
          </div>
        )}

        {/* Error indicator */}
        {loadError && (
          <div className="text-xs text-red-400">
            {intl.formatMessage(messages.loadFailed)}
          </div>
        )}

        {/* Quality Profile */}
        <div>
          <label className="mb-1 block text-xs text-gray-400">
            {intl.formatMessage(messages.profile)}
          </label>
          <select
            value={data.profileId ?? ''}
            onChange={(e) =>
              updateData({
                profileId: e.target.value ? Number(e.target.value) : undefined,
              })
            }
            disabled={!hasOptions}
            className={selectClass}
          >
            <option value="">{intl.formatMessage(messages.useDefault)}</option>
            {testResponse?.profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        {/* Root Folder */}
        <div>
          <label className="mb-1 block text-xs text-gray-400">
            {intl.formatMessage(messages.rootFolder)}
          </label>
          <select
            value={data.rootFolder ?? ''}
            onChange={(e) =>
              updateData({
                rootFolder: e.target.value || undefined,
              })
            }
            disabled={!hasOptions}
            className={selectClass}
          >
            <option value="">{intl.formatMessage(messages.useDefault)}</option>
            {testResponse?.rootFolders.map((f) => (
              <option key={f.id} value={f.path}>
                {f.path}
              </option>
            ))}
          </select>
        </div>

        {/* Tags */}
        <div>
          <label className="mb-1 block text-xs text-gray-400">
            {intl.formatMessage(messages.tags)}
          </label>
          <div className="nodrag">
            {hasOptions && testResponse.tags.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {testResponse.tags.map((tag) => {
                  const isSelected = data.tags?.includes(tag.id) ?? false;
                  return (
                    <button
                      key={tag.id}
                      type="button"
                      onClick={() => {
                        const currentTags = data.tags ?? [];
                        const newTags = isSelected
                          ? currentTags.filter((t) => t !== tag.id)
                          : [...currentTags, tag.id];
                        updateData({
                          tags: newTags.length > 0 ? newTags : undefined,
                        });
                      }}
                      className={`rounded-full px-2 py-0.5 text-xs font-medium transition-colors ${
                        isSelected
                          ? 'bg-amber-600 text-white'
                          : 'bg-gray-700 text-gray-300 hover:bg-gray-600'
                      }`}
                    >
                      {tag.label}
                    </button>
                  );
                })}
              </div>
            ) : (
              <select disabled className={selectClass}>
                <option>{intl.formatMessage(messages.useDefault)}</option>
              </select>
            )}
          </div>
        </div>

        {/* Language Profile (Sonarr only) */}
        {isSonarr && (
          <div>
            <label className="mb-1 block text-xs text-gray-400">
              {intl.formatMessage(messages.languageProfile)}
            </label>
            <select
              value={data.languageProfileId ?? ''}
              onChange={(e) =>
                updateData({
                  languageProfileId: e.target.value
                    ? Number(e.target.value)
                    : undefined,
                })
              }
              disabled={!hasOptions || !testResponse?.languageProfiles}
              className={selectClass}
            >
              <option value="">
                {intl.formatMessage(messages.useDefault)}
              </option>
              {testResponse?.languageProfiles?.map((lp) => (
                <option key={lp.id} value={lp.id}>
                  {lp.name}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      {selectedService && (
        <div className="border-t border-gray-600 px-3 py-1.5 text-xs text-gray-400">
          → {selectedService.name}
        </div>
      )}
    </div>
  );
};

export default ActionNode;
