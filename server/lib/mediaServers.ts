import JellyfinAPI from '@server/api/jellyfin';
import PlexAPI from '@server/api/plexapi';
import { MediaServerType } from '@server/constants/server';
import { getRepository } from '@server/datasource';
import { User } from '@server/entity/User';
import type { AdditionalMediaServer, Library } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import { getHostname } from '@server/utils/getHostname';

type MediaServerConnection = Pick<
  AdditionalMediaServer,
  'type' | 'ip' | 'port' | 'useSsl' | 'urlBase' | 'token'
>;

export const isPlexType = (type: MediaServerType): boolean =>
  type === MediaServerType.PLEX;

export const isJellyfinType = (type: MediaServerType): boolean =>
  type === MediaServerType.JELLYFIN || type === MediaServerType.EMBY;

/** Whether the primary server or any additional one matches */
export const hasMediaServer = (
  matches: (type: MediaServerType) => boolean
): boolean => {
  const settings = getSettings();

  return (
    matches(settings.main.mediaServerType) ||
    settings.mediaServers.some((server) => matches(server.type))
  );
};

export const getAdminPlexToken = async (): Promise<string | undefined> => {
  const admin = await getRepository(User).findOne({
    select: { id: true, plexToken: true },
    where: { id: 1 },
  });

  return admin?.plexToken ?? undefined;
};

export const createPlexClient = (
  server: MediaServerConnection,
  adminPlexToken?: string
): PlexAPI =>
  new PlexAPI({
    plexToken: server.token || adminPlexToken,
    plexSettings: server,
  });

export const createJellyfinClient = (
  server: MediaServerConnection & { userId?: string }
): JellyfinAPI => {
  const client = new JellyfinAPI(
    getHostname(server),
    server.token,
    undefined,
    server.type
  );

  client.setUserId(server.userId ?? '');

  return client;
};

const mergeLibraries = (
  found: { key: string; title: string; type: Library['type'] }[],
  existing: Library[]
): Library[] =>
  found.map((library) => {
    const known = existing.find((l) => l.id === library.key);

    return {
      id: library.key,
      name: library.title,
      enabled: known?.enabled ?? false,
      type: library.type,
      lastScan: known?.lastScan,
    };
  });

/**
 * Connects to a media server and returns what it says about itself. Throws when
 * the server cannot be reached or refuses the token.
 */
export const probeMediaServer = async (
  server: MediaServerConnection
): Promise<Pick<AdditionalMediaServer, 'serverId' | 'name' | 'userId'>> => {
  if (isPlexType(server.type)) {
    const status = await createPlexClient(
      server,
      await getAdminPlexToken()
    ).getStatus();

    if (!status?.MediaContainer?.machineIdentifier) {
      throw new Error('Server not found');
    }

    return {
      serverId: status.MediaContainer.machineIdentifier,
      name: status.MediaContainer.friendlyName,
    };
  }

  const client = createJellyfinClient(server);
  const info = await client.getSystemInfo();

  if (!info?.Id) {
    throw new Error('Server not found');
  }

  const { users } = await client.getUsers();

  return {
    serverId: info.Id,
    name: info.ServerName,
    userId: users.find((user) => user.Policy?.IsAdministrator)?.Id,
  };
};

export const fetchMediaServerLibraries = async (
  server: AdditionalMediaServer
): Promise<Library[]> =>
  mergeLibraries(
    isPlexType(server.type)
      ? await createPlexClient(
          server,
          await getAdminPlexToken()
        ).getMediaLibraries()
      : await createJellyfinClient(server).getLibraries(),
    server.libraries
  );
