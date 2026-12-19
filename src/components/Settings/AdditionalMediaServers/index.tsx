import Badge from '@app/components/Common/Badge';
import Button from '@app/components/Common/Button';
import LoadingSpinner from '@app/components/Common/LoadingSpinner';
import Modal from '@app/components/Common/Modal';
import MediaServerModal from '@app/components/Settings/AdditionalMediaServers/MediaServerModal';
import LibraryItem from '@app/components/Settings/LibraryItem';
import useSettings from '@app/hooks/useSettings';
import useToasts from '@app/hooks/useToasts';
import globalMessages from '@app/i18n/globalMessages';
import defineMessages from '@app/utils/defineMessages';
import { Transition } from '@headlessui/react';
import {
  ArrowPathIcon,
  PencilIcon,
  PlusIcon,
  TrashIcon,
} from '@heroicons/react/24/solid';
import { MediaServerType, ServerType } from '@server/constants/server';
import type { AdditionalMediaServer, Library } from '@server/lib/settings';
import axios from 'axios';
import { Fragment, useState } from 'react';
import { useIntl } from 'react-intl';
import useSWR from 'swr';

const messages = defineMessages('components.Settings.AdditionalMediaServers', {
  additionalServers: 'Additional Media Servers',
  additionalServersDescription:
    'Connect more Plex, Jellyfin and Emby servers. Seerr scans the enabled libraries of every server, and asks all servers to look for new files when Radarr or Sonarr finishes a download. Signing in and importing users keeps using your primary server.',
  addServer: 'Add Media Server',
  deleteServer: 'Delete {serverName}',
  deleteServerConfirm: 'Are you sure you want to delete this server?',
  syncLibraries: 'Sync Libraries',
  noLibraries: 'No libraries were found on this server.',
  noLibrariesEnabled:
    'Enable at least one library to have Seerr scan and notify this server.',
  toastDeleteFailure: 'Failed to delete the media server.',
  toastSyncFailure: 'Failed to sync libraries.',
  toastLibraryFailure: 'Failed to update library.',
});

const serverTypeNames = {
  [MediaServerType.PLEX]: ServerType.PLEX,
  [MediaServerType.JELLYFIN]: ServerType.JELLYFIN,
  [MediaServerType.EMBY]: ServerType.EMBY,
};

const AdditionalMediaServers = () => {
  const intl = useIntl();
  const settings = useSettings();
  const { addToast } = useToasts();
  const {
    data: servers,
    error,
    mutate: revalidate,
  } = useSWR<AdditionalMediaServer[]>('/api/v1/settings/mediaservers');
  const [isUpdating, setIsUpdating] = useState(false);
  const [editModal, setEditModal] = useState<{
    open: boolean;
    server: AdditionalMediaServer | null;
  }>({ open: false, server: null });
  const [serverToDelete, setServerToDelete] =
    useState<AdditionalMediaServer | null>(null);

  const update = async (
    request: () => Promise<unknown>,
    failureMessage: string
  ) => {
    setIsUpdating(true);
    try {
      await request();
    } catch {
      addToast(failureMessage, { appearance: 'error', autoDismiss: true });
    } finally {
      setIsUpdating(false);
      revalidate();
    }
  };

  const deleteServer = async (server: AdditionalMediaServer) => {
    await update(
      () => axios.delete(`/api/v1/settings/mediaservers/${server.id}`),
      intl.formatMessage(messages.toastDeleteFailure)
    );
    setServerToDelete(null);
  };

  const syncLibraries = (server: AdditionalMediaServer) =>
    update(
      () =>
        axios.post(`/api/v1/settings/mediaservers/${server.id}/library/sync`),
      intl.formatMessage(messages.toastSyncFailure)
    );

  const toggleLibrary = (server: AdditionalMediaServer, library: Library) =>
    update(
      () =>
        axios.put(
          `/api/v1/settings/mediaservers/${server.id}/library/${library.id}`,
          { enabled: !library.enabled }
        ),
      intl.formatMessage(messages.toastLibraryFailure)
    );

  return (
    <>
      <div className="mb-6 mt-10">
        <h3 className="heading">
          {intl.formatMessage(messages.additionalServers)}
        </h3>
        <p className="description">
          {intl.formatMessage(messages.additionalServersDescription)}
        </p>
      </div>
      {editModal.open && (
        <MediaServerModal
          server={editModal.server}
          isPlexTokenRequired={
            settings.currentSettings.mediaServerType !== MediaServerType.PLEX
          }
          onClose={() => setEditModal({ open: false, server: null })}
          onSave={() => {
            setEditModal({ open: false, server: null });
            revalidate();
          }}
        />
      )}
      <Transition
        as={Fragment}
        show={!!serverToDelete}
        enter="transition-opacity ease-in-out duration-300"
        enterFrom="opacity-0"
        enterTo="opacity-100"
        leave="transition-opacity ease-in-out duration-300"
        leaveFrom="opacity-100"
        leaveTo="opacity-0"
      >
        <Modal
          okText={intl.formatMessage(globalMessages.delete)}
          okButtonType="danger"
          okDisabled={isUpdating}
          onOk={() => serverToDelete && deleteServer(serverToDelete)}
          onCancel={() => setServerToDelete(null)}
          title={intl.formatMessage(messages.deleteServer, {
            serverName: serverToDelete?.name,
          })}
        >
          {intl.formatMessage(messages.deleteServerConfirm)}
        </Modal>
      </Transition>
      <div className="section">
        {!servers && !error && <LoadingSpinner />}
        <ul className="space-y-6">
          {servers?.map((server) => (
            <li
              key={`media-server-${server.id}`}
              className="rounded-lg bg-gray-800 p-6 shadow ring-1 ring-gray-500"
              data-testid="additional-media-server"
            >
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="flex items-center space-x-2">
                    <h4 className="truncate font-medium leading-5 text-white">
                      {server.name}
                    </h4>
                    <Badge>{serverTypeNames[server.type]}</Badge>
                  </div>
                  <p className="mt-1 truncate text-sm leading-5 text-gray-300">
                    {`${server.useSsl ? 'https' : 'http'}://${server.ip}:${
                      server.port
                    }${server.urlBase}`}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    onClick={() => syncLibraries(server)}
                    disabled={isUpdating}
                  >
                    <ArrowPathIcon />
                    <span>{intl.formatMessage(messages.syncLibraries)}</span>
                  </Button>
                  <Button onClick={() => setEditModal({ open: true, server })}>
                    <PencilIcon />
                    <span>{intl.formatMessage(globalMessages.edit)}</span>
                  </Button>
                  <Button
                    buttonType="danger"
                    onClick={() => setServerToDelete(server)}
                  >
                    <TrashIcon />
                    <span>{intl.formatMessage(globalMessages.delete)}</span>
                  </Button>
                </div>
              </div>
              {!server.libraries.some((library) => library.enabled) && (
                <p className="mt-4 text-sm text-yellow-500">
                  {intl.formatMessage(
                    server.libraries.length
                      ? messages.noLibrariesEnabled
                      : messages.noLibraries
                  )}
                </p>
              )}
              <ul className="mt-4 grid grid-cols-1 gap-5 sm:grid-cols-2 sm:gap-6 lg:grid-cols-4">
                {server.libraries.map((library) => (
                  <LibraryItem
                    key={`media-server-${server.id}-library-${library.id}`}
                    name={library.name}
                    isEnabled={library.enabled}
                    onToggle={() => toggleLibrary(server, library)}
                  />
                ))}
              </ul>
            </li>
          ))}
        </ul>
        <div className="mt-6">
          <Button
            buttonType="primary"
            onClick={() => setEditModal({ open: true, server: null })}
          >
            <PlusIcon />
            <span>{intl.formatMessage(messages.addServer)}</span>
          </Button>
        </div>
      </div>
    </>
  );
};

export default AdditionalMediaServers;
