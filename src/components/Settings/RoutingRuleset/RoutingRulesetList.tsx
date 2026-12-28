import Badge from '@app/components/Common/Badge';
import LoadingSpinner from '@app/components/Common/LoadingSpinner';
import Modal from '@app/components/Common/Modal';
import RoutingRulesetEditor from '@app/components/Settings/RoutingRuleset/RoutingRulesetEditor';
import useToasts from '@app/hooks/useToasts';
import globalMessages from '@app/i18n/globalMessages';
import defineMessages from '@app/utils/defineMessages';
import { Transition } from '@headlessui/react';
import {
  ArrowPathIcon,
  ExclamationTriangleIcon,
  PencilIcon,
  PowerIcon,
} from '@heroicons/react/24/solid';
import type RoutingRuleset from '@server/entity/RoutingRuleset';
import type { RadarrSettings, SonarrSettings } from '@server/lib/settings';
import axios from 'axios';
import { Fragment, useState } from 'react';
import { useIntl } from 'react-intl';
import useSWR from 'swr';

const messages = defineMessages('components.Settings.RoutingRuleset.List', {
  routingRulesets: 'Routing Rules',
  routingRulesetsDescription:
    'Routing rules allow you to create decision trees that automatically route media requests to specific servers, profiles, and folders based on conditions like genre, language, year, and more.',
  movie: 'Movie Routing',
  movie4k: '4K Movie Routing',
  tv: 'Series Routing',
  tv4k: '4K Series Routing',
  active: 'Active',
  inactive: 'Inactive',
  default: 'Default',
  reset: 'Reset',
  resetConfirmTitle: 'Reset Routing Rule',
  resetConfirmMessage:
    'Are you sure you want to reset this routing rule? This will remove the customized rule and revert to default server routing.',
  resetSuccess: 'Routing rule has been reset to default.',
  resetFailed: 'Failed to reset routing rule.',
  noDefaultServer: 'No default server configured',
  nodeCount: '{count, plural, one {# node} other {# nodes}}',
  invalid: 'Invalid',
});

interface SlotDefinition {
  mediaType: 'movie' | 'tv';
  is4k: boolean;
  labelMessage: keyof typeof messages;
}

const SLOTS: SlotDefinition[] = [
  { mediaType: 'movie', is4k: false, labelMessage: 'movie' },
  { mediaType: 'movie', is4k: true, labelMessage: 'movie4k' },
  { mediaType: 'tv', is4k: false, labelMessage: 'tv' },
  { mediaType: 'tv', is4k: true, labelMessage: 'tv4k' },
];

interface RoutingRulesetListProps {
  radarrServices: RadarrSettings[];
  sonarrServices: SonarrSettings[];
}

const RoutingRulesetList = ({
  radarrServices,
  sonarrServices,
}: RoutingRulesetListProps) => {
  const intl = useIntl();
  const { addToast } = useToasts();
  const {
    data: rulesets,
    error,
    mutate: revalidate,
  } = useSWR<
    (RoutingRuleset & { isValid?: boolean; invalidNodeIds?: string[] })[]
  >('/api/v1/routingRuleset');

  const [editingRuleset, setEditingRuleset] = useState<RoutingRuleset | null>(
    null
  );
  const [resetModal, setResetModal] = useState<{
    open: boolean;
    rulesetId: number | null;
  }>({ open: false, rulesetId: null });

  const isSlotEnabled = (slot: SlotDefinition): boolean => {
    if (slot.mediaType === 'movie') {
      return radarrServices.some(
        (s) => s.isDefault && (slot.is4k ? s.is4k : !s.is4k)
      );
    }
    return sonarrServices.some(
      (s) => s.isDefault && (slot.is4k ? s.is4k : !s.is4k)
    );
  };

  type EnrichedRuleset = RoutingRuleset & {
    isValid?: boolean;
    invalidNodeIds?: string[];
  };

  const findRulesetForSlot = (
    slot: SlotDefinition
  ): EnrichedRuleset | undefined => {
    return rulesets?.find(
      (r) => r.mediaType === slot.mediaType && r.is4k === slot.is4k
    );
  };

  const createVirtualRuleset = (slot: SlotDefinition): RoutingRuleset => {
    const defaultGraph = {
      nodes: [
        {
          id: 'start',
          type: 'start' as const,
          position: { x: 250, y: 0 },
          data: {},
        },
        {
          id: 'action-default',
          type: 'action' as const,
          position: { x: 250, y: 150 },
          data: {},
        },
      ],
      edges: [
        {
          id: 'e-start-next-action-default',
          source: 'start',
          target: 'action-default',
          sourceHandle: 'next' as const,
        },
      ],
    };

    return {
      id: 0,
      name: intl.formatMessage(messages[slot.labelMessage]),
      mediaType: slot.mediaType,
      is4k: slot.is4k,
      graph: JSON.stringify(defaultGraph),
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as RoutingRuleset;
  };

  const handleToggleActive = async (ruleset: RoutingRuleset) => {
    try {
      await axios.put(`/api/v1/routingRuleset/${ruleset.id}`, {
        isActive: !ruleset.isActive,
      });
      revalidate();
    } catch {
      // silently fail
    }
  };

  const handleReset = async () => {
    if (!resetModal.rulesetId) return;
    try {
      await axios.delete(`/api/v1/routingRuleset/${resetModal.rulesetId}`);
      addToast(intl.formatMessage(messages.resetSuccess), {
        appearance: 'success',
        autoDismiss: true,
      });
      setResetModal({ open: false, rulesetId: null });
      revalidate();
    } catch {
      addToast(intl.formatMessage(messages.resetFailed), {
        appearance: 'error',
        autoDismiss: true,
      });
    }
  };

  if (editingRuleset) {
    return (
      <RoutingRulesetEditor
        ruleset={editingRuleset}
        radarrServices={radarrServices}
        sonarrServices={sonarrServices}
        onBack={() => {
          setEditingRuleset(null);
          revalidate();
        }}
        onSave={() => {
          setEditingRuleset(null);
          revalidate();
        }}
      />
    );
  }

  return (
    <>
      <div className="mb-6 mt-10">
        <h3 className="heading">
          {intl.formatMessage(messages.routingRulesets)}
        </h3>
        <p className="description">
          {intl.formatMessage(messages.routingRulesetsDescription)}
        </p>
      </div>
      <Transition
        as={Fragment}
        show={resetModal.open}
        enter="transition-opacity ease-in-out duration-300"
        enterFrom="opacity-0"
        enterTo="opacity-100"
        leave="transition-opacity ease-in-out duration-300"
        leaveFrom="opacity-100"
        leaveTo="opacity-0"
      >
        <Modal
          okText={intl.formatMessage(messages.reset)}
          okButtonType="danger"
          onOk={handleReset}
          onCancel={() => setResetModal({ open: false, rulesetId: null })}
          title={intl.formatMessage(messages.resetConfirmTitle)}
        >
          {intl.formatMessage(messages.resetConfirmMessage)}
        </Modal>
      </Transition>
      <div className="section">
        {!rulesets && !error && <LoadingSpinner />}
        {(rulesets || error) && (
          <ul className="grid max-w-6xl grid-cols-1 gap-6 lg:grid-cols-2">
            {SLOTS.map((slot) => {
              const enabled = isSlotEnabled(slot);
              const existingRuleset = findRulesetForSlot(slot);
              const slotLabel = intl.formatMessage(messages[slot.labelMessage]);

              let nodeCount = 0;
              if (existingRuleset) {
                try {
                  const graph = JSON.parse(existingRuleset.graph);
                  nodeCount = graph.nodes?.length ?? 0;
                } catch {
                  // ignore
                }
              }

              const isInactive = existingRuleset && !existingRuleset.isActive;
              const isInvalid =
                existingRuleset && existingRuleset.isValid === false;

              return (
                <li
                  key={`${slot.mediaType}-${slot.is4k}`}
                  className={`col-span-1 rounded-lg shadow ring-1 ${
                    !enabled
                      ? 'bg-gray-800/50 ring-gray-600/50'
                      : isInvalid
                        ? 'bg-gray-800 ring-yellow-500'
                        : isInactive
                          ? 'bg-gray-800/60 ring-gray-600'
                          : 'bg-gray-800 ring-gray-500'
                  }`}
                >
                  <div className="flex w-full items-center justify-between space-x-6 p-6">
                    <div className="flex-1 truncate">
                      <div className="mb-2 flex items-center space-x-2">
                        <h3
                          className={`truncate font-medium leading-5 ${
                            !enabled || isInactive
                              ? 'text-gray-500'
                              : 'text-white'
                          }`}
                        >
                          {slotLabel}
                        </h3>
                        {!enabled && (
                          <ExclamationTriangleIcon className="h-5 w-5 text-yellow-500/50" />
                        )}
                        {enabled && !existingRuleset && (
                          <Badge>{intl.formatMessage(messages.default)}</Badge>
                        )}
                        {enabled && existingRuleset && (
                          <Badge
                            badgeType={
                              existingRuleset.isActive ? 'success' : 'danger'
                            }
                          >
                            {existingRuleset.isActive
                              ? intl.formatMessage(messages.active)
                              : intl.formatMessage(messages.inactive)}
                          </Badge>
                        )}
                        {enabled && isInvalid && (
                          <Badge badgeType="warning">
                            {intl.formatMessage(messages.invalid)}
                          </Badge>
                        )}
                      </div>
                      <p
                        className={`mt-1 text-sm ${
                          !enabled || isInactive
                            ? 'text-gray-500'
                            : 'text-gray-300'
                        }`}
                      >
                        {!enabled
                          ? intl.formatMessage(messages.noDefaultServer)
                          : existingRuleset
                            ? intl.formatMessage(messages.nodeCount, {
                                count: nodeCount,
                              })
                            : intl.formatMessage(messages.default)}
                      </p>
                    </div>
                  </div>
                  <div className="border-t border-gray-500/50">
                    <div className="-mt-px flex">
                      {enabled && existingRuleset && (
                        <div className="flex w-0 flex-1 border-r border-gray-500/50">
                          <button
                            onClick={() => handleToggleActive(existingRuleset)}
                            className={`relative inline-flex w-0 flex-1 items-center justify-center rounded-bl-lg border border-transparent py-4 transition duration-150 ease-in-out ${
                              existingRuleset.isActive
                                ? 'text-green-500 hover:text-green-400'
                                : 'text-gray-600 hover:text-gray-400'
                            }`}
                          >
                            <PowerIcon className="h-5 w-5" />
                          </button>
                        </div>
                      )}
                      <div
                        className={`flex w-0 flex-1 ${
                          enabled && existingRuleset
                            ? 'border-r border-gray-500/50'
                            : ''
                        }`}
                      >
                        <button
                          onClick={() => {
                            if (!enabled) return;
                            setEditingRuleset(
                              existingRuleset ?? createVirtualRuleset(slot)
                            );
                          }}
                          disabled={!enabled}
                          className={`relative inline-flex w-0 flex-1 items-center justify-center border border-transparent py-4 text-sm font-medium leading-5 transition duration-150 ease-in-out ${
                            enabled
                              ? 'text-gray-200 hover:text-white'
                              : 'cursor-not-allowed text-gray-600'
                          } ${!existingRuleset ? 'rounded-b-lg' : ''}`}
                        >
                          <PencilIcon className="mr-2 h-5 w-5" />
                          <span>{intl.formatMessage(globalMessages.edit)}</span>
                        </button>
                      </div>
                      {enabled && existingRuleset && (
                        <div className="-ml-px flex w-0 flex-1">
                          <button
                            onClick={() =>
                              setResetModal({
                                open: true,
                                rulesetId: existingRuleset.id,
                              })
                            }
                            className="relative inline-flex w-0 flex-1 items-center justify-center rounded-br-lg border border-transparent py-4 text-sm font-medium leading-5 text-gray-200 transition duration-150 ease-in-out hover:text-white"
                          >
                            <ArrowPathIcon className="mr-2 h-5 w-5" />
                            <span>{intl.formatMessage(messages.reset)}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );
};

export default RoutingRulesetList;
