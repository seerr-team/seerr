import type { JellyfinLibraryItemExtended } from '@server/api/jellyfin';
import { MediaStatus, MediaType } from '@server/constants/media';
import { getRepository } from '@server/datasource';
import type { MediaServerItem } from '@server/entity/Media';
import Media from '@server/entity/Media';
import {
  createJellyfinClient,
  createPlexClient,
  isPlexType,
} from '@server/lib/mediaServers';
import type { AdditionalMediaServer } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';

/** Video widths of one file. Empty when the server does not report any. */
type FileWidths = number[];

interface ServerItem {
  /** Files of the movie itself */
  files: FileWidths[];
  /** Fetches the files of a season, keyed by season number */
  seasons: Map<number, () => Promise<FileWidths[]>>;
}

interface Availability {
  exists: boolean;
  seasons: Map<number, boolean>;
}

const jellyfinWidths = (item: JellyfinLibraryItemExtended): FileWidths =>
  (item.MediaSources ?? []).flatMap((source) =>
    source.MediaStreams.filter((stream) => stream.Type === 'Video').flatMap(
      (stream) => stream.Width ?? []
    )
  );

const plexWidths = (item: { Media?: { width: number }[] }): FileWidths =>
  (item.Media ?? []).flatMap((version) => version.width ?? []);

const isNotFound = (e: {
  statusCode?: number;
  response?: { status?: number };
}): boolean => (e.statusCode ?? e.response?.status) === 404;

/**
 * Answers whether a title is still on one of the additional media servers.
 * Anything that cannot be verified counts as available, so that an unreachable
 * server never causes media to be marked as deleted.
 */
class MediaServerAvailability {
  private items = new Map<string, ServerItem | undefined>();
  private files = new Map<string, FileWidths[]>();

  public constructor(
    private readonly adminPlexToken: string | undefined,
    private readonly enable4kMovie: boolean,
    private readonly enable4kShow: boolean
  ) {}

  public async check(media: Media, is4k: boolean): Promise<Availability> {
    const result: Availability = { exists: false, seasons: new Map() };
    const statusKey = is4k ? 'status4k' : 'status';
    const availableSeasons = media.seasons
      .filter(
        (season) =>
          season[statusKey] === MediaStatus.AVAILABLE ||
          season[statusKey] === MediaStatus.PARTIALLY_AVAILABLE
      )
      .map((season) => season.seasonNumber);

    for (const server of getSettings().mediaServers) {
      const stored = (media.mediaServerItems ?? []).filter(
        (item) => item.serverId === server.id && item.is4k === is4k
      );

      for (const storedItem of stored) {
        try {
          const item = await this.getItem(server, storedItem.itemId, media);

          if (!item) {
            await this.dropItem(media, storedItem);
            continue;
          }

          if (media.mediaType === MediaType.MOVIE) {
            result.exists ||= this.hasTier(
              item.files,
              is4k,
              this.enable4kMovie
            );
            continue;
          }

          for (const seasonNumber of availableSeasons) {
            const getFiles = item.seasons.get(seasonNumber);

            if (!getFiles || result.seasons.has(seasonNumber)) {
              continue;
            }

            const cacheKey = `${server.id}:${storedItem.itemId}:${seasonNumber}`;
            const files = this.files.get(cacheKey) ?? (await getFiles());
            this.files.set(cacheKey, files);

            if (this.hasTier(files, is4k, this.enable4kShow)) {
              result.exists = true;
              result.seasons.set(seasonNumber, true);
            }
          }
        } catch (e) {
          logger.debug(
            `Failure retrieving [TMDB ID ${media.tmdbId}] from ${server.name}. Assuming it still exists.`,
            { label: 'AvailabilitySync', errorMessage: e.message }
          );
          result.exists = true;
          availableSeasons.forEach((season) =>
            result.seasons.set(season, true)
          );
        }
      }
    }

    return result;
  }

  private hasTier(
    files: FileWidths[],
    is4k: boolean,
    is4kEnabled: boolean
  ): boolean {
    if (!is4k && !is4kEnabled) {
      return files.length > 0;
    }

    return files.some(
      (widths) =>
        widths.length === 0 || widths.some((width) => width >= 2000 === is4k)
    );
  }

  private async getItem(
    server: AdditionalMediaServer,
    itemId: string,
    media: Media
  ): Promise<ServerItem | undefined> {
    const cacheKey = `${server.id}:${itemId}`;

    if (!this.items.has(cacheKey)) {
      const isShow = media.mediaType === MediaType.TV;

      try {
        this.items.set(
          cacheKey,
          isPlexType(server.type)
            ? await this.getPlexItem(server, itemId, isShow)
            : await this.getJellyfinItem(server, itemId, isShow)
        );
      } catch (e) {
        if (!isNotFound(e)) {
          throw e;
        }
        this.items.set(cacheKey, undefined);
      }
    }

    return this.items.get(cacheKey);
  }

  private async getPlexItem(
    server: AdditionalMediaServer,
    itemId: string,
    isShow: boolean
  ): Promise<ServerItem> {
    const client = createPlexClient(server, this.adminPlexToken);
    const metadata = await client.getMetadata(itemId);

    // Only a 404 proves that the item is gone
    if (!metadata) {
      throw new Error('Plex returned no metadata');
    }

    const seasons = isShow
      ? ((await client.getChildrenMetadata(itemId)) ?? [])
      : [];

    return {
      files: [plexWidths(metadata)],
      seasons: new Map(
        seasons.map((season) => [
          Number(season.index),
          async () =>
            ((await client.getChildrenMetadata(season.ratingKey)) ?? []).map(
              plexWidths
            ),
        ])
      ),
    };
  }

  private async getJellyfinItem(
    server: AdditionalMediaServer,
    itemId: string,
    isShow: boolean
  ): Promise<ServerItem | undefined> {
    const client = createJellyfinClient(server);
    const metadata = await client.getItemData(itemId);

    if (!metadata) {
      return undefined;
    }

    const seasons = isShow ? await client.getSeasons(itemId) : [];

    return {
      files: [jellyfinWidths(metadata)],
      seasons: new Map(
        seasons.map((season) => [
          Number(season.IndexNumber),
          async () =>
            (
              await client.getEpisodes(itemId, season.Id, {
                includeMediaInfo: true,
              })
            ).map(jellyfinWidths),
        ])
      ),
    };
  }

  private async dropItem(media: Media, item: MediaServerItem): Promise<void> {
    media.mediaServerItems = (media.mediaServerItems ?? []).filter(
      (stored) => stored !== item
    );
    await getRepository(Media).save(media);
  }
}

export default MediaServerAvailability;
