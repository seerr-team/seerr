import JellyfinAPI from '@server/api/jellyfin';
import PlexAPI from '@server/api/plexapi';
import RadarrAPI from '@server/api/servarr/radarr';
import SonarrAPI from '@server/api/servarr/sonarr';
import {
  createJellyfinClient,
  createPlexClient,
  getAdminPlexToken,
  isJellyfinType,
  isPlexType,
} from '@server/lib/mediaServers';
import type { Library } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import { getHostname } from '@server/utils/getHostname';
import { uniqBy } from 'lodash';

const IMPORT_EVENT = 'downloadFolderImported';
// Tolerates clock drift between Seerr and the *arr servers. Record IDs, not
// dates, decide what is new.
const HISTORY_OVERLAP = 60 * 60 * 1000;
const MAX_ATTEMPTS = 5;

interface NotificationTarget {
  id: string;
  name: string;
  refresh: (types: Set<Library['type']>) => Promise<void>;
}

/**
 * Tells every configured media server to look for new files once Radarr or
 * Sonarr has imported a download.
 */
class MediaServerNotifier {
  private running = false;
  private cursors = new Map<string, { lastId: number; polledAt: number }>();
  private pending = new Map<
    string,
    { types: Set<Library['type']>; attempts: number }
  >();

  public async run(): Promise<void> {
    // A slow server must not make runs pile up
    if (this.running) {
      return;
    }

    this.running = true;

    try {
      const importedTypes = await this.findImportedTypes();
      const targets = await this.getTargets();

      for (const { id } of targets) {
        if (importedTypes.size > 0) {
          this.pending.set(id, {
            types: new Set([
              ...(this.pending.get(id)?.types ?? []),
              ...importedTypes,
            ]),
            attempts: 0,
          });
        }
      }

      await Promise.all(targets.map((target) => this.notify(target)));
    } catch (e) {
      logger.error('Failed to notify media servers about finished downloads', {
        label: 'Media Server Notifier',
        errorMessage: e.message,
      });
    } finally {
      this.running = false;
    }
  }

  private async findImportedTypes(): Promise<Set<Library['type']>> {
    const settings = getSettings();
    // The same instance can be configured twice, e.g. for 4K
    const servers = uniqBy(
      [
        ...settings.radarr.map((server) => {
          const url = RadarrAPI.buildUrl(server, '/api/v3');
          return {
            url,
            name: server.name,
            type: 'movie' as const,
            api: new RadarrAPI({ apiKey: server.apiKey, url }),
          };
        }),
        ...settings.sonarr.map((server) => {
          const url = SonarrAPI.buildUrl(server, '/api/v3');
          return {
            url,
            name: server.name,
            type: 'show' as const,
            api: new SonarrAPI({ apiKey: server.apiKey, url }),
          };
        }),
      ],
      'url'
    );
    const importedTypes = new Set<Library['type']>();

    await Promise.all(
      servers.map(async ({ url, name, type, api }) => {
        const cursor = this.cursors.get(url);
        const polledAt = Date.now();

        try {
          const history = await api.getHistorySince(
            new Date((cursor?.polledAt ?? polledAt) - HISTORY_OVERLAP)
          );

          // The first poll only finds out where the history currently ends
          if (
            cursor &&
            history.some(
              ({ id, eventType }) =>
                id > cursor.lastId && eventType === IMPORT_EVENT
            )
          ) {
            importedTypes.add(type);
          }

          this.cursors.set(url, {
            lastId: history.reduce(
              (lastId, { id }) => Math.max(lastId, id),
              cursor?.lastId ?? 0
            ),
            polledAt,
          });
        } catch (e) {
          logger.warn(`Unable to check finished downloads on ${name}`, {
            label: 'Media Server Notifier',
            errorMessage: e.message,
          });
        }
      })
    );

    return importedTypes;
  }

  private async getTargets(): Promise<NotificationTarget[]> {
    const { main, plex, jellyfin, mediaServers } = getSettings();
    const plexToken = await getAdminPlexToken();
    const targets: NotificationTarget[] = [];

    const plexTarget = (
      id: string,
      name: string,
      client: PlexAPI,
      libraries: Library[]
    ): NotificationTarget => ({
      id,
      name,
      refresh: async (types) => {
        await Promise.all(
          libraries
            .filter((library) => library.enabled && types.has(library.type))
            .map((library) => client.refreshLibrary(library.id))
        );
      },
    });

    const jellyfinTarget = (
      id: string,
      name: string,
      client: JellyfinAPI,
      libraries: Library[]
    ): NotificationTarget => ({
      id,
      name,
      // Mixed libraries are stored as shows, so the type says nothing about
      // whether a movie can be in there
      refresh: async () => {
        await Promise.all(
          libraries
            .filter((library) => library.enabled)
            .map((library) => client.refreshLibrary(library.id))
        );
      },
    });

    if (isPlexType(main.mediaServerType) && plex.ip) {
      targets.push(
        plexTarget(
          'primary',
          plex.name,
          new PlexAPI({ plexToken }),
          plex.libraries
        )
      );
    } else if (isJellyfinType(main.mediaServerType) && jellyfin.ip) {
      targets.push(
        jellyfinTarget(
          'primary',
          jellyfin.name,
          new JellyfinAPI(getHostname(), jellyfin.apiKey),
          jellyfin.libraries
        )
      );
    }

    for (const server of mediaServers) {
      targets.push(
        isPlexType(server.type)
          ? plexTarget(
              server.id,
              server.name,
              createPlexClient(server, plexToken),
              server.libraries
            )
          : jellyfinTarget(
              server.id,
              server.name,
              createJellyfinClient(server),
              server.libraries
            )
      );
    }

    return targets;
  }

  private async notify({
    id,
    name,
    refresh,
  }: NotificationTarget): Promise<void> {
    const pending = this.pending.get(id);

    if (!pending) {
      return;
    }

    try {
      await refresh(pending.types);
      this.pending.delete(id);
      logger.debug(`Notified ${name} about finished downloads`, {
        label: 'Media Server Notifier',
      });
    } catch (e) {
      pending.attempts += 1;
      const isGivingUp = pending.attempts >= MAX_ATTEMPTS;

      if (isGivingUp) {
        this.pending.delete(id);
      }

      logger.warn(
        `Unable to notify ${name} about finished downloads. ${
          isGivingUp ? 'Giving up.' : 'Will try again on the next run.'
        }`,
        { label: 'Media Server Notifier', errorMessage: e.message }
      );
    }
  }
}

const mediaServerNotifier = new MediaServerNotifier();

export default mediaServerNotifier;
