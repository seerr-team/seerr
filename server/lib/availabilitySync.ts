import type {
  JellyfinLibraryItem,
  JellyfinLibraryItemExtended,
  JellyfinMediaSource,
} from '@server/api/jellyfin';
import JellyfinAPI from '@server/api/jellyfin';
import type { PlexMetadata } from '@server/api/plexapi';
import PlexAPI from '@server/api/plexapi';
import RadarrAPI, { type RadarrMovie } from '@server/api/servarr/radarr';
import type { SonarrSeason, SonarrSeries } from '@server/api/servarr/sonarr';
import SonarrAPI from '@server/api/servarr/sonarr';
import TheMovieDb from '@server/api/themoviedb';
import type {
  TmdbTvDetails,
  TmdbTvScanDetails,
} from '@server/api/themoviedb/interfaces';
import { MediaRequestStatus, MediaStatus } from '@server/constants/media';
import { MediaServerType } from '@server/constants/server';
import { getRepository } from '@server/datasource';
import Media from '@server/entity/Media';
import MediaRequest from '@server/entity/MediaRequest';
import type Season from '@server/entity/Season';
import { User } from '@server/entity/User';
import type { RadarrSettings, SonarrSettings } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import { getHostname } from '@server/utils/getHostname';
import {
  getUnignoredJellyfinMediaSources,
  getUnignoredPlexMedia,
  hasIgnoredPathPatterns,
} from '@server/utils/mediaFilter';

function isJellyfin4kSource(mediaSource: JellyfinMediaSource): boolean {
  return mediaSource.MediaStreams.some(
    (mediaStream) =>
      mediaStream.Type === 'Video' && (mediaStream.Width ?? 0) > 2000
  );
}

// Upstream never checks resolution on Jellyfin, so this only matters once a
// pattern removed a file: from then on a tier needs a real file of its own,
// judged across the whole movie, season or show. Without 4K detection every
// file counts as non-4K, and a source that isn't clearly 4K counts as non-4K.
function isJellyfinTierSource(
  mediaSource: JellyfinMediaSource,
  is4k: boolean,
  enable4k: boolean
): boolean {
  return (!is4k && !enable4k) || isJellyfin4kSource(mediaSource) === is4k;
}

class AvailabilitySync {
  public running = false;
  private plexClient: PlexAPI;
  private plexSeasonsCache: Record<string, PlexMetadata[]>;
  private plexEpisodeExistsCache: Record<
    string,
    { exists: boolean; verified: boolean; filtered: boolean }
  >;
  private plexMetadataCache: Record<string, PlexMetadata | undefined>;
  private plexRatingKeyProbeCache: Record<
    string,
    'exists' | 'missing' | 'error'
  >;

  private jellyfinClient: JellyfinAPI;
  private jellyfinSeasonsCache: Record<string, JellyfinLibraryItem[]>;
  private jellyfinEpisodeExistsCache: Record<string, boolean>;

  private sonarrSeasonsCache: Record<string, SonarrSeason[]>;
  private radarrServers: RadarrSettings[];
  private sonarrServers: SonarrSettings[];
  private enable4kMovie: boolean;
  private enable4kShow: boolean;

  readonly tmdb = new TheMovieDb();

  async run() {
    const settings = getSettings();
    const mediaServerType = getSettings().main.mediaServerType;
    this.running = true;
    this.plexSeasonsCache = {};
    this.plexEpisodeExistsCache = {};
    this.plexMetadataCache = {};
    this.plexRatingKeyProbeCache = {};
    this.jellyfinSeasonsCache = {};
    this.jellyfinEpisodeExistsCache = {};
    this.sonarrSeasonsCache = {};
    this.radarrServers = settings.radarr;
    this.sonarrServers = settings.sonarr;
    this.enable4kMovie = this.radarrServers.some((server) => server.is4k);
    this.enable4kShow = this.sonarrServers.some((server) => server.is4k);

    try {
      logger.info(`Starting availability sync...`, {
        label: 'AvailabilitySync',
      });
      const pageSize = 50;

      const userRepository = getRepository(User);

      // If it is plex admin is selected using plexToken if jellyfin admin is selected using jellyfinUserID

      let admin = null;

      if (mediaServerType === MediaServerType.PLEX) {
        admin = await userRepository.findOne({
          select: { id: true, plexToken: true },
          where: { id: 1 },
        });
      } else if (
        mediaServerType === MediaServerType.JELLYFIN ||
        mediaServerType === MediaServerType.EMBY
      ) {
        admin = await userRepository.findOne({
          where: { id: 1 },
          select: ['id', 'jellyfinUserId', 'jellyfinDeviceId'],
          order: { id: 'ASC' },
        });
      }

      switch (mediaServerType) {
        case MediaServerType.PLEX:
          if (admin && admin.plexToken) {
            this.plexClient = new PlexAPI({ plexToken: admin.plexToken });
          } else {
            logger.error('Plex admin is not configured.');
          }
          break;
        case MediaServerType.JELLYFIN:
        case MediaServerType.EMBY:
          if (admin) {
            this.jellyfinClient = new JellyfinAPI(
              getHostname(),
              settings.jellyfin.apiKey,
              admin.jellyfinDeviceId
            );

            this.jellyfinClient.setUserId(admin.jellyfinUserId ?? '');

            try {
              await this.jellyfinClient.getSystemInfo();
            } catch (e) {
              logger.error('Sync interrupted.', {
                label: 'AvailabilitySync',
                status: e.statusCode,
                error: e.name,
                errorMessage: e.errorCode,
              });

              this.running = false;
              return;
            }
          } else {
            logger.error('Jellyfin admin is not configured.');

            this.running = false;
            return;
          }
          break;
        default:
          logger.error('An admin is not configured.');

          this.running = false;
          return;
      }

      for await (const media of this.loadAvailableMediaPaginated(pageSize)) {
        if (!this.running) {
          throw new Error('Job aborted');
        }

        // Check plex, radarr, and sonarr for that specific media and
        // if unavailable, then we change the status accordingly.
        // If a non-4k or 4k version exists in at least one of the instances, we will only update that specific version
        if (media.mediaType === 'movie') {
          let movieExists = false;
          let movieExists4k = false;

          // if (mediaServerType === MediaServerType.PLEX) {
          //   await this.mediaExistsInPlex(media, false);
          // } else if (
          //   mediaServerType === MediaServerType.JELLYFIN ||
          //   mediaServerType === MediaServerType.EMBY
          // ) {
          //   await this.mediaExistsInJellyfin(media, false);
          // }

          const existsInRadarr = await this.mediaExistsInRadarr(media, false);
          const existsInRadarr4k = await this.mediaExistsInRadarr(media, true);

          // plex
          if (mediaServerType === MediaServerType.PLEX) {
            let existsInPlex = false;
            let existsInPlex4k = false;

            if (this.mediaHasAvailableTier(media, false)) {
              ({ existsInPlex } = await this.mediaExistsInPlex(media, false));
            }
            if (this.mediaHasAvailableTier(media, true)) {
              ({ existsInPlex: existsInPlex4k } = await this.mediaExistsInPlex(
                media,
                true
              ));
            }

            if (existsInPlex || existsInRadarr) {
              movieExists = true;
              logger.debug(
                `The non-4K movie [TMDB ID ${media.tmdbId}] still exists. Preventing removal.`,
                {
                  label: 'AvailabilitySync',
                }
              );
            }

            if (existsInPlex4k || existsInRadarr4k) {
              movieExists4k = true;
              logger.debug(
                `The 4K movie [TMDB ID ${media.tmdbId}] still exists. Preventing removal.`,
                {
                  label: 'AvailabilitySync',
                }
              );
            }
          }

          //jellyfin
          if (
            mediaServerType === MediaServerType.JELLYFIN ||
            mediaServerType === MediaServerType.EMBY
          ) {
            const { existsInJellyfin } = await this.mediaExistsInJellyfin(
              media,
              false
            );
            const { existsInJellyfin: existsInJellyfin4k } =
              await this.mediaExistsInJellyfin(media, true);

            if (existsInJellyfin || existsInRadarr) {
              movieExists = true;
              logger.debug(
                `The non-4K movie [TMDB ID ${media.tmdbId}] still exists. Preventing removal.`,
                {
                  label: 'AvailabilitySync',
                }
              );
            }

            if (existsInJellyfin4k || existsInRadarr4k) {
              movieExists4k = true;
              logger.debug(
                `The 4K movie [TMDB ID ${media.tmdbId}] still exists. Preventing removal.`,
                {
                  label: 'AvailabilitySync',
                }
              );
            }
          }

          if (!movieExists && media.status === MediaStatus.AVAILABLE) {
            await this.mediaUpdater(media, false, mediaServerType);
          }

          if (!movieExists4k && media.status4k === MediaStatus.AVAILABLE) {
            await this.mediaUpdater(media, true, mediaServerType);
          }
        }

        // If both versions still exist in plex, we still need
        // to check through sonarr to verify season availability
        if (media.mediaType === 'tv') {
          let showExists = false;
          let showExists4k = false;

          //plex
          let existsInPlex = false;
          let existsInPlex4k = false;
          let plexSeasonsMap: Map<number, boolean> = new Map();
          let plexSeasonsMap4k: Map<number, boolean> = new Map();

          if (mediaServerType === MediaServerType.PLEX) {
            if (this.mediaHasAvailableTier(media, false)) {
              ({ existsInPlex, seasonsMap: plexSeasonsMap = new Map() } =
                await this.mediaExistsInPlex(media, false));
            }
            if (this.mediaHasAvailableTier(media, true)) {
              ({
                existsInPlex: existsInPlex4k,
                seasonsMap: plexSeasonsMap4k = new Map(),
              } = await this.mediaExistsInPlex(media, true));
            }
          }

          //jellyfin
          const {
            existsInJellyfin,
            seasonsMap: jellyfinSeasonsMap = new Map(),
          } = await this.mediaExistsInJellyfin(media, false);
          const {
            existsInJellyfin: existsInJellyfin4k,
            seasonsMap: jellyfinSeasonsMap4k = new Map(),
          } = await this.mediaExistsInJellyfin(media, true);

          const { existsInSonarr, seasonsMap: sonarrSeasonsMap } =
            await this.mediaExistsInSonarr(media, false);
          const {
            existsInSonarr: existsInSonarr4k,
            seasonsMap: sonarrSeasonsMap4k,
          } = await this.mediaExistsInSonarr(media, true);

          //plex
          if (mediaServerType === MediaServerType.PLEX) {
            if (existsInPlex || existsInSonarr) {
              showExists = true;
              logger.debug(
                `The non-4K show [TMDB ID ${media.tmdbId}] still exists. Preventing removal.`,
                {
                  label: 'AvailabilitySync',
                }
              );
            }
          }

          if (mediaServerType === MediaServerType.PLEX) {
            if (existsInPlex4k || existsInSonarr4k) {
              showExists4k = true;
              logger.debug(
                `The 4K show [TMDB ID ${media.tmdbId}] still exists. Preventing removal.`,
                {
                  label: 'AvailabilitySync',
                }
              );
            }
          }

          //jellyfin
          if (
            mediaServerType === MediaServerType.JELLYFIN ||
            mediaServerType === MediaServerType.EMBY
          ) {
            if (existsInJellyfin || existsInSonarr) {
              showExists = true;
              logger.debug(
                `The non-4K show [TMDB ID ${media.tmdbId}] still exists. Preventing removal.`,
                {
                  label: 'AvailabilitySync',
                }
              );
            }
          }

          if (
            mediaServerType === MediaServerType.JELLYFIN ||
            mediaServerType === MediaServerType.EMBY
          ) {
            if (existsInJellyfin4k || existsInSonarr4k) {
              showExists4k = true;
              logger.debug(
                `The 4K show [TMDB ID ${media.tmdbId}] still exists. Preventing removal.`,
                {
                  label: 'AvailabilitySync',
                }
              );
            }
          }

          // Here we will create a final map that will cross compare
          // with plex and sonarr. Filtered seasons will go through
          // each season and assume the season does not exist. If Plex or
          // Sonarr finds that season, we will change the final seasons value
          // to true.
          const filteredSeasonsMap: Map<number, boolean> = new Map();
          media.seasons
            .filter(
              (season) =>
                season.status === MediaStatus.AVAILABLE ||
                season.status === MediaStatus.PARTIALLY_AVAILABLE
            )
            .forEach((season) =>
              filteredSeasonsMap.set(season.seasonNumber, false)
            );

          const filteredSeasonsMap4k: Map<number, boolean> = new Map();
          media.seasons
            .filter(
              (season) =>
                season.status4k === MediaStatus.AVAILABLE ||
                season.status4k === MediaStatus.PARTIALLY_AVAILABLE
            )
            .forEach((season) =>
              filteredSeasonsMap4k.set(season.seasonNumber, false)
            );

          let finalSeasons: Map<number, boolean>;
          let finalSeasons4k: Map<number, boolean>;

          if (mediaServerType === MediaServerType.PLEX) {
            finalSeasons = new Map([
              ...filteredSeasonsMap,
              ...plexSeasonsMap,
              ...sonarrSeasonsMap,
            ]);
            finalSeasons4k = new Map([
              ...filteredSeasonsMap4k,
              ...plexSeasonsMap4k,
              ...sonarrSeasonsMap4k,
            ]);
          } else {
            // Jellyfin/Emby
            finalSeasons = new Map([
              ...filteredSeasonsMap,
              ...jellyfinSeasonsMap,
              ...sonarrSeasonsMap,
            ]);
            finalSeasons4k = new Map([
              ...filteredSeasonsMap4k,
              ...jellyfinSeasonsMap4k,
              ...sonarrSeasonsMap4k,
            ]);
          }

          // We need to fetch from TMDB to get the episode count for each season
          let tvShow: TmdbTvScanDetails | TmdbTvDetails | undefined;
          try {
            if (media.tmdbId) {
              tvShow = await this.tmdb.getTvShowForScan({
                tvId: Number(media.tmdbId),
              });
            } else if (media.tvdbId) {
              tvShow = await this.tmdb.getShowByTvdbIdForScan({
                tvdbId: Number(media.tvdbId),
              });
            }
          } catch (e) {
            logger.debug(
              `Failed to fetch TMDB data for show [TMDB ID ${media.tmdbId}]. Skipping season enrichment.`,
              { label: 'AvailabilitySync', errorMessage: e.message }
            );
          }

          if (tvShow) {
            // fill the finalSeasons and finalSeasons4k maps with false for missing seasons
            media.seasons.forEach((season) => {
              // Specials don't count towards availability (baseScanner skips them too)
              // TODO: doesn't respect enableSpecialEpisodes; needs a shared predicate with baseScanner.ts
              if (season.seasonNumber === 0) {
                return;
              }
              if (
                !finalSeasons.has(season.seasonNumber) &&
                tvShow.seasons.find(
                  (s) => s.season_number === season.seasonNumber
                )?.episode_count
              ) {
                finalSeasons.set(season.seasonNumber, false);
              }
              if (
                !finalSeasons4k.has(season.seasonNumber) &&
                tvShow.seasons.find(
                  (s) => s.season_number === season.seasonNumber
                )?.episode_count
              ) {
                finalSeasons4k.set(season.seasonNumber, false);
              }
            });
          }

          if (
            !showExists &&
            (media.status === MediaStatus.AVAILABLE ||
              media.status === MediaStatus.PARTIALLY_AVAILABLE ||
              media.seasons.some(
                (season) => season.status === MediaStatus.AVAILABLE
              ) ||
              media.seasons.some(
                (season) => season.status === MediaStatus.PARTIALLY_AVAILABLE
              ))
          ) {
            await this.mediaUpdater(media, false, mediaServerType);
          }

          if (
            !showExists4k &&
            (media.status4k === MediaStatus.AVAILABLE ||
              media.status4k === MediaStatus.PARTIALLY_AVAILABLE ||
              media.seasons.some(
                (season) => season.status4k === MediaStatus.AVAILABLE
              ) ||
              media.seasons.some(
                (season) => season.status4k === MediaStatus.PARTIALLY_AVAILABLE
              ))
          ) {
            await this.mediaUpdater(media, true, mediaServerType);
          }

          // TODO: Figure out how to run seasonUpdater for each season

          if ([...finalSeasons.values()].includes(false)) {
            await this.seasonUpdater(
              media,
              finalSeasons,
              false,
              mediaServerType
            );
          }

          if ([...finalSeasons4k.values()].includes(false)) {
            await this.seasonUpdater(
              media,
              finalSeasons4k,
              true,
              mediaServerType
            );
          }
        }
      }
    } catch (ex) {
      logger.error('Failed to complete availability sync.', {
        errorMessage: ex.message,
        label: 'AvailabilitySync',
      });
    } finally {
      logger.info(`Availability sync complete.`, {
        label: 'AvailabilitySync',
      });
      this.running = false;
    }
  }

  public cancel() {
    this.running = false;
  }

  private async *loadAvailableMediaPaginated(pageSize: number) {
    let offset = 0;
    const mediaRepository = getRepository(Media);
    const whereOptions = [
      { status: MediaStatus.AVAILABLE },
      { status: MediaStatus.PARTIALLY_AVAILABLE },
      { status4k: MediaStatus.AVAILABLE },
      { status4k: MediaStatus.PARTIALLY_AVAILABLE },
      { seasons: { status: MediaStatus.AVAILABLE } },
      { seasons: { status: MediaStatus.PARTIALLY_AVAILABLE } },
      { seasons: { status4k: MediaStatus.AVAILABLE } },
      { seasons: { status4k: MediaStatus.PARTIALLY_AVAILABLE } },
    ];

    let mediaPage: Media[];

    do {
      yield* (mediaPage = await mediaRepository.find({
        where: whereOptions,
        skip: offset,
        take: pageSize,
      }));
      offset += pageSize;
    } while (mediaPage.length > 0);
  }

  private async mediaUpdater(
    media: Media,
    is4k: boolean,
    mediaServerType: MediaServerType
  ): Promise<void> {
    const mediaRepository = getRepository(Media);

    try {
      // Check if an approved request for this version is still in flight
      // to see if we need to keep the external metadata
      let isMediaProcessing = false;

      const requestRepository = getRepository(MediaRequest);

      const request = await requestRepository
        .createQueryBuilder('request')
        .leftJoinAndSelect('request.media', 'media')
        .where('(media.id = :id)', {
          id: media.id,
        })
        .andWhere(
          '(request.is4k = :is4k AND request.status = :requestStatus)',
          {
            requestStatus: MediaRequestStatus.APPROVED,
            is4k: is4k,
          }
        )
        .getOne();

      if (request) {
        isMediaProcessing = true;
      }

      // Set the non-4K or 4K media to deleted
      // and change related columns to null if media
      // is not processing
      media[is4k ? 'status4k' : 'status'] = MediaStatus.DELETED;
      media[is4k ? 'serviceId4k' : 'serviceId'] = isMediaProcessing
        ? media[is4k ? 'serviceId4k' : 'serviceId']
        : null;
      media[is4k ? 'externalServiceId4k' : 'externalServiceId'] =
        isMediaProcessing
          ? media[is4k ? 'externalServiceId4k' : 'externalServiceId']
          : null;
      media[is4k ? 'externalServiceSlug4k' : 'externalServiceSlug'] =
        isMediaProcessing
          ? media[is4k ? 'externalServiceSlug4k' : 'externalServiceSlug']
          : null;
      if (mediaServerType === MediaServerType.PLEX) {
        media[is4k ? 'ratingKey4k' : 'ratingKey'] = isMediaProcessing
          ? media[is4k ? 'ratingKey4k' : 'ratingKey']
          : null;
      } else if (
        mediaServerType === MediaServerType.JELLYFIN ||
        mediaServerType === MediaServerType.EMBY
      ) {
        media[is4k ? 'jellyfinMediaId4k' : 'jellyfinMediaId'] =
          isMediaProcessing
            ? media[is4k ? 'jellyfinMediaId4k' : 'jellyfinMediaId']
            : null;
      }
      logger.debug(
        `The ${is4k ? '4K' : 'non-4K'} ${
          media.mediaType === 'movie' ? 'movie' : 'show'
        } [TMDB ID ${media.tmdbId}] was not found in any ${
          media.mediaType === 'movie' ? 'Radarr' : 'Sonarr'
        } and ${
          mediaServerType === MediaServerType.PLEX
            ? 'plex'
            : mediaServerType === MediaServerType.JELLYFIN
              ? 'jellyfin'
              : 'emby'
        } instance. Status will be changed to deleted.`,
        { label: 'AvailabilitySync' }
      );

      await mediaRepository.save(media);
    } catch (ex) {
      logger.debug(
        `Failure updating the ${is4k ? '4K' : 'non-4K'} ${
          media.mediaType === 'tv' ? 'show' : 'movie'
        } [TMDB ID ${media.tmdbId}].`,
        {
          errorMessage: ex.message,
          label: 'AvailabilitySync',
        }
      );
    }
  }

  private async seasonUpdater(
    media: Media,
    seasons: Map<number, boolean>,
    is4k: boolean,
    mediaServerType: MediaServerType
  ): Promise<void> {
    const mediaRepository = getRepository(Media);

    // Filter out only the values that are false
    // (media that should be deleted)
    const seasonsPendingRemoval = new Map(
      // Disabled linter as only the value is needed from the filter
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      [...seasons].filter(([_, exists]) => !exists)
    );
    // Retrieve the season keys to pass into our log
    const seasonKeys = [...seasonsPendingRemoval.keys()];
    // Specials can still be marked DELETED below, but shouldn't demote the show
    const nonSpecialSeasonKeys = seasonKeys.filter((key) => key !== 0);

    try {
      for (const mediaSeason of media.seasons) {
        if (
          seasonsPendingRemoval.has(mediaSeason.seasonNumber) &&
          (mediaSeason[is4k ? 'status4k' : 'status'] ===
            MediaStatus.AVAILABLE ||
            mediaSeason[is4k ? 'status4k' : 'status'] ===
              MediaStatus.PARTIALLY_AVAILABLE)
        ) {
          mediaSeason[is4k ? 'status4k' : 'status'] = MediaStatus.DELETED;
        }
      }

      if (
        nonSpecialSeasonKeys.length > 0 &&
        media[is4k ? 'status4k' : 'status'] === MediaStatus.AVAILABLE
      ) {
        media[is4k ? 'status4k' : 'status'] = MediaStatus.PARTIALLY_AVAILABLE;
        logger.debug(
          `Marking the ${
            is4k ? '4K' : 'non-4K'
          } show [TMDB ID ${media.tmdbId}] as PARTIALLY_AVAILABLE because season(s) [${nonSpecialSeasonKeys}] was not found in any ${
            media.mediaType === 'tv' ? 'Sonarr' : 'Radarr'
          } and ${
            mediaServerType === MediaServerType.PLEX
              ? 'plex'
              : mediaServerType === MediaServerType.JELLYFIN
                ? 'jellyfin'
                : 'emby'
          } instance.`,
          { label: 'AvailabilitySync' }
        );
      }

      media.lastSeasonChange = new Date();
      await mediaRepository.save(media);
    } catch (ex) {
      logger.debug(
        `Failure updating the ${
          is4k ? '4K' : 'non-4K'
        } season(s) [${seasonKeys}], TMDB ID ${media.tmdbId}.`,
        {
          errorMessage: ex.message,
          label: 'AvailabilitySync',
        }
      );
    }
  }

  private async mediaExistsInRadarr(
    media: Media,
    is4k: boolean
  ): Promise<boolean> {
    let existsInRadarr = false;

    const hasSameServerInBothModes = this.radarrServers.some((a) =>
      this.radarrServers.some(
        (b) =>
          a.is4k !== b.is4k && a.hostname === b.hostname && a.port === b.port
      )
    );

    // Check for availability in all of the available radarr servers
    // If any find the media, we will assume the media exists
    for (const server of this.radarrServers.filter(
      (server) => server.is4k === is4k
    )) {
      const radarrAPI = new RadarrAPI({
        apiKey: server.apiKey,
        url: RadarrAPI.buildUrl(server, '/api/v3'),
      });

      try {
        let radarr: RadarrMovie | undefined;

        if (media.externalServiceId && !is4k) {
          radarr = await radarrAPI.getMovie({
            id: media.externalServiceId,
          });
        }

        if (media.externalServiceId4k && is4k) {
          radarr = await radarrAPI.getMovie({
            id: media.externalServiceId4k,
          });
        }

        if (radarr && radarr.tmdbId !== media.tmdbId) {
          continue;
        }

        if (radarr && radarr.hasFile) {
          const resolution =
            radarr?.movieFile?.mediaInfo?.resolution?.split('x');
          const is4kMovie =
            resolution?.length === 2 && Number(resolution[0]) >= 2000;

          if (hasSameServerInBothModes && resolution?.length === 2) {
            // Same server in both modes then use resolution to distinguish
            existsInRadarr = is4k ? is4kMovie : !is4kMovie;
          } else {
            // One server type and if file exists, count it
            existsInRadarr = true;
          }
        }
      } catch (ex) {
        if (!ex.message.includes('404')) {
          existsInRadarr = true;
          logger.debug(
            `Failure retrieving the ${is4k ? '4K' : 'non-4K'} movie [TMDB ID ${
              media.tmdbId
            }] from Radarr.`,
            {
              errorMessage: ex.message,
              label: 'AvailabilitySync',
            }
          );
        }
      }

      if (existsInRadarr) break;
    }

    return existsInRadarr;
  }

  private async mediaExistsInSonarr(
    media: Media,
    is4k: boolean
  ): Promise<{ existsInSonarr: boolean; seasonsMap: Map<number, boolean> }> {
    let existsInSonarr = false;
    let preventSeasonSearch = false;

    // Check for availability in all of the available sonarr servers
    // If any find the media, we will assume the media exists
    for (const server of this.sonarrServers.filter((server) => {
      return server.is4k === is4k;
    })) {
      const sonarrAPI = new SonarrAPI({
        apiKey: server.apiKey,
        url: SonarrAPI.buildUrl(server, '/api/v3'),
      });

      try {
        let sonarr: SonarrSeries | undefined;

        if (media.externalServiceId && !is4k) {
          sonarr = await sonarrAPI.getSeriesById(media.externalServiceId);
        }

        if (media.externalServiceId4k && is4k) {
          sonarr = await sonarrAPI.getSeriesById(media.externalServiceId4k);
        }

        if (sonarr && media.tvdbId != null && sonarr.tvdbId !== media.tvdbId) {
          continue;
        }

        if (sonarr) {
          const externalServiceId = is4k
            ? media.externalServiceId4k
            : media.externalServiceId;
          this.sonarrSeasonsCache[`${server.id}-${externalServiceId}`] =
            sonarr.seasons;

          if (sonarr.statistics.episodeFileCount > 0) {
            existsInSonarr = true;
          }
        }
      } catch (ex) {
        if (!ex.message.includes('404')) {
          existsInSonarr = true;
          preventSeasonSearch = true;
          logger.debug(
            `Failure retrieving the ${is4k ? '4K' : 'non-4K'} show [TMDB ID ${
              media.tmdbId
            }] from Sonarr.`,
            {
              errorMessage: ex.message,
              label: 'AvailabilitySync',
            }
          );
        }
      }
    }

    // Here we check each season for availability
    // If the API returns an error other than a 404,
    // we will have to prevent the season check from happening
    const seasonsMap: Map<number, boolean> = new Map();

    if (!preventSeasonSearch) {
      const filteredSeasons = media.seasons.filter(
        (season) =>
          season[is4k ? 'status4k' : 'status'] === MediaStatus.AVAILABLE ||
          season[is4k ? 'status4k' : 'status'] ===
            MediaStatus.PARTIALLY_AVAILABLE
      );

      for (const season of filteredSeasons) {
        const seasonExists = await this.seasonExistsInSonarr(
          media,
          season,
          is4k
        );

        if (seasonExists) {
          seasonsMap.set(season.seasonNumber, true);
        }
      }
    }

    return { existsInSonarr, seasonsMap };
  }

  private async seasonExistsInSonarr(
    media: Media,
    season: Season,
    is4k: boolean
  ): Promise<boolean> {
    let seasonExists = false;

    // Check each sonarr instance to see if the media still exists
    // If found, we will assume the media exists and prevent removal
    // We can use the cache we built when we fetched the series with mediaExistsInSonarr
    for (const server of this.sonarrServers.filter(
      (server) => server.is4k === is4k
    )) {
      let sonarrSeasons: SonarrSeason[] | undefined;

      if (media.externalServiceId && !is4k) {
        sonarrSeasons =
          this.sonarrSeasonsCache[`${server.id}-${media.externalServiceId}`];
      }

      if (media.externalServiceId4k && is4k) {
        sonarrSeasons =
          this.sonarrSeasonsCache[`${server.id}-${media.externalServiceId4k}`];
      }

      const seasonIsAvailable = sonarrSeasons?.find(
        ({ seasonNumber, statistics }) =>
          season.seasonNumber === seasonNumber &&
          statistics?.episodeFileCount &&
          statistics?.episodeFileCount > 0
      );

      if (seasonIsAvailable && sonarrSeasons) {
        seasonExists = true;
      }
    }

    return seasonExists;
  }

  // Plex
  private isPlexNotFound(ex: unknown): boolean {
    return (ex as { response?: { status?: number } })?.response?.status === 404;
  }

  private async dropStoredPlexRatingKey(
    media: Media,
    ratingKey: string
  ): Promise<void> {
    const keys = media.getPlexRatingKeys();
    if (!keys.includes(ratingKey)) {
      return;
    }

    media.plexRatingKeys = keys.filter((stored) => stored !== ratingKey);
    await getRepository(Media).save(media);
  }

  private mediaHasAvailableTier(media: Media, is4k: boolean): boolean {
    if (media.mediaType === 'movie') {
      return media[is4k ? 'status4k' : 'status'] === MediaStatus.AVAILABLE;
    }

    return (
      media[is4k ? 'status4k' : 'status'] === MediaStatus.AVAILABLE ||
      media[is4k ? 'status4k' : 'status'] === MediaStatus.PARTIALLY_AVAILABLE ||
      media.seasons.some(
        (season) =>
          season[is4k ? 'status4k' : 'status'] === MediaStatus.AVAILABLE ||
          season[is4k ? 'status4k' : 'status'] ===
            MediaStatus.PARTIALLY_AVAILABLE
      )
    );
  }

  private async probePlexRatingKey(
    media: Media,
    ratingKey: string
  ): Promise<'exists' | 'missing' | 'error'> {
    if (ratingKey in this.plexRatingKeyProbeCache) {
      return this.plexRatingKeyProbeCache[ratingKey];
    }

    try {
      const plexMedia = await this.plexClient?.getMetadata(ratingKey);
      // Empty successful Metadata responses are unverified — only HTTP 404
      // confirms the rating key is missing.
      if (!plexMedia) {
        this.plexRatingKeyProbeCache[ratingKey] = 'error';
        return 'error';
      }

      this.plexMetadataCache[ratingKey] = plexMedia;

      if (media.mediaType === 'tv') {
        this.plexSeasonsCache[ratingKey] =
          (await this.plexClient?.getChildrenMetadata(ratingKey)) ?? [];
      }

      this.plexRatingKeyProbeCache[ratingKey] = 'exists';
      return 'exists';
    } catch (ex) {
      if (this.isPlexNotFound(ex)) {
        this.plexRatingKeyProbeCache[ratingKey] = 'missing';
        this.plexSeasonsCache[ratingKey] = [];
        return 'missing';
      }

      logger.debug(
        `Failure retrieving Plex metadata for rating key ${ratingKey} [TMDB ID ${media.tmdbId}].`,
        {
          errorMessage: ex instanceof Error ? ex.message : String(ex),
          label: 'AvailabilitySync',
        }
      );
      this.plexRatingKeyProbeCache[ratingKey] = 'error';
      return 'error';
    }
  }

  private async tvKeyHasTieredEpisodes(
    ratingKey: string,
    is4k: boolean
  ): Promise<{
    hasTier: boolean;
    verified: boolean;
    filtered: boolean;
  }> {
    const cachedSeasons = this.plexSeasonsCache[ratingKey];
    if (!cachedSeasons?.length) {
      return { hasTier: false, verified: false, filtered: false };
    }

    let hasTier = false;
    let verified = true;
    let filtered = false;

    for (const season of cachedSeasons) {
      const cacheKey = `${is4k ? '4k' : 'std'}-${season.ratingKey}`;
      const otherCacheKey = `${is4k ? 'std' : '4k'}-${season.ratingKey}`;

      if (cacheKey in this.plexEpisodeExistsCache) {
        const cached = this.plexEpisodeExistsCache[cacheKey];
        if (!cached.verified) {
          verified = false;
        }
        filtered ||= cached.filtered;
        if (cached.exists) {
          hasTier = true;
          break;
        }
        continue;
      }

      try {
        const episodes =
          (await this.plexClient?.getChildrenMetadata(season.ratingKey)) ?? [];
        const episodeVerified =
          episodes.length === 0 ||
          episodes.every((episode) => episode.Media?.length);
        if (!episodeVerified) {
          verified = false;
        }
        const allVersions = episodes.flatMap((episode) => episode.Media ?? []);
        const episodeVersions = getUnignoredPlexMedia(allVersions);
        const seasonFiltered = episodeVersions.length < allVersions.length;
        filtered ||= seasonFiltered;
        const seasonHasTier = this.seasonHasTieredEpisodes(
          episodeVersions,
          is4k
        );
        this.plexEpisodeExistsCache[cacheKey] = {
          exists: seasonHasTier,
          verified: episodeVerified,
          filtered: seasonFiltered,
        };
        if (!(otherCacheKey in this.plexEpisodeExistsCache)) {
          this.plexEpisodeExistsCache[otherCacheKey] = {
            exists: this.seasonHasTieredEpisodes(episodeVersions, !is4k),
            verified: episodeVerified,
            filtered: seasonFiltered,
          };
        }
        if (seasonHasTier) {
          hasTier = true;
          break;
        }
      } catch {
        verified = false;
      }
    }

    return { hasTier, verified, filtered };
  }

  private async mediaExistsInPlex(
    media: Media,
    is4k: boolean
  ): Promise<{ existsInPlex: boolean; seasonsMap?: Map<number, boolean> }> {
    const ratingKeys = media.getPlexRatingKeys();
    let existsInPlex = false;

    for (const ratingKey of ratingKeys) {
      const probe = await this.probePlexRatingKey(media, ratingKey);

      if (probe === 'missing') {
        await this.dropStoredPlexRatingKey(media, ratingKey);
        continue;
      }

      if (probe === 'error') {
        existsInPlex = true;
        continue;
      }

      const plexMedia = this.plexMetadataCache[ratingKey];

      if (media.mediaType === 'movie') {
        if (!existsInPlex) {
          // Unanalyzed items (no Media) are kept to avoid false removal
          const movieMedia = plexMedia?.Media?.length
            ? getUnignoredPlexMedia(plexMedia.Media)
            : undefined;

          if (is4k) {
            if (
              !movieMedia ||
              movieMedia.some((mediaItem) => (mediaItem.width ?? 0) >= 2000)
            ) {
              existsInPlex = true;
            }
          } else if (
            !movieMedia ||
            (movieMedia.length > 0 && !this.enable4kMovie) ||
            movieMedia.some((mediaItem) => (mediaItem.width ?? 0) < 2000)
          ) {
            existsInPlex = true;
          }
        }
        continue;
      }

      // With ignored path patterns, fall through so episodes are checked
      if (!is4k && !this.enable4kShow && !hasIgnoredPathPatterns()) {
        existsInPlex = true;
        continue;
      }

      if (existsInPlex) {
        continue;
      }

      const { hasTier, verified, filtered } = await this.tvKeyHasTieredEpisodes(
        ratingKey,
        is4k
      );
      // Without 4K detection upstream skips this check, so the show is only
      // dropped when patterns removed its episodes
      const viaPatternsOnly = !is4k && !this.enable4kShow;
      if (hasTier || !verified || (viaPatternsOnly && !filtered)) {
        existsInPlex = true;
      }
    }

    if (media.mediaType === 'tv') {
      const seasonsMap: Map<number, boolean> = new Map();
      const filteredSeasons = media.seasons.filter(
        (season) =>
          season[is4k ? 'status4k' : 'status'] === MediaStatus.AVAILABLE ||
          season[is4k ? 'status4k' : 'status'] ===
            MediaStatus.PARTIALLY_AVAILABLE
      );

      for (const season of filteredSeasons) {
        const seasonExists = await this.seasonExistsInPlex(media, season, is4k);

        if (seasonExists) {
          seasonsMap.set(season.seasonNumber, true);
        }
      }

      return { existsInPlex, seasonsMap };
    }

    return { existsInPlex };
  }

  private seasonHasTieredEpisodes(
    episodeVersions: { width?: number }[],
    is4k: boolean
  ): boolean {
    if (is4k) {
      return episodeVersions.some(
        (mediaItem) => (mediaItem.width ?? 0) >= 2000
      );
    }
    if (this.enable4kShow) {
      return episodeVersions.some((mediaItem) => (mediaItem.width ?? 0) < 2000);
    }
    return episodeVersions.length > 0;
  }

  private async seasonExistsInPlex(
    media: Media,
    season: Season,
    is4k: boolean
  ): Promise<boolean> {
    const ratingKeys = media.getPlexRatingKeys();
    let sawError = false;

    for (const ratingKey of ratingKeys) {
      if (!(ratingKey in this.plexSeasonsCache)) {
        const probe = await this.probePlexRatingKey(media, ratingKey);
        if (probe === 'missing') {
          await this.dropStoredPlexRatingKey(media, ratingKey);
          continue;
        }
        if (probe === 'error') {
          sawError = true;
          continue;
        }
      }

      const seasonMeta = this.plexSeasonsCache[ratingKey]?.find(
        (plexSeason) => plexSeason.index === season.seasonNumber
      );

      if (!seasonMeta) {
        continue;
      }

      const cacheKey = `${is4k ? '4k' : 'std'}-${seasonMeta.ratingKey}`;
      const otherCacheKey = `${is4k ? 'std' : '4k'}-${seasonMeta.ratingKey}`;

      if (cacheKey in this.plexEpisodeExistsCache) {
        const cached = this.plexEpisodeExistsCache[cacheKey];
        if (cached.exists || !cached.verified) {
          return true;
        }
        continue;
      }

      try {
        const episodes =
          (await this.plexClient?.getChildrenMetadata(seasonMeta.ratingKey)) ??
          [];
        const allVersions = episodes.flatMap((episode) => episode.Media ?? []);
        const episodeVersions = getUnignoredPlexMedia(allVersions);
        const seasonFiltered = episodeVersions.length < allVersions.length;
        const episodeVerified =
          episodes.length === 0 ||
          episodes.every((episode) => episode.Media?.length);
        const seasonExists = this.seasonHasTieredEpisodes(
          episodeVersions,
          is4k
        );
        this.plexEpisodeExistsCache[cacheKey] = {
          exists: seasonExists,
          verified: episodeVerified,
          filtered: seasonFiltered,
        };
        if (!(otherCacheKey in this.plexEpisodeExistsCache)) {
          this.plexEpisodeExistsCache[otherCacheKey] = {
            exists: this.seasonHasTieredEpisodes(episodeVersions, !is4k),
            verified: episodeVerified,
            filtered: seasonFiltered,
          };
        }
        if (seasonExists || !episodeVerified) {
          return true;
        }
      } catch {
        this.plexEpisodeExistsCache[cacheKey] = {
          exists: true,
          verified: true,
          filtered: false,
        };
        return true;
      }
    }

    return sawError;
  }

  // Jellyfin
  private async mediaExistsInJellyfin(
    media: Media,
    is4k: boolean
  ): Promise<{ existsInJellyfin: boolean; seasonsMap?: Map<number, boolean> }> {
    const ratingKey = media.jellyfinMediaId;
    const ratingKey4k = media.jellyfinMediaId4k;
    let existsInJellyfin = false;
    let preventSeasonSearch = false;

    // Check each jellyfin instance to see if the media still exists
    // If found, we will assume the media exists and prevent removal
    // We can use the cache we built when we fetched the series with mediaExistsInJellyfin
    try {
      let jellyfinMedia: JellyfinLibraryItemExtended | undefined;

      if (ratingKey && !is4k) {
        jellyfinMedia = await this.jellyfinClient?.getItemData(ratingKey);

        if (media.mediaType === 'tv' && jellyfinMedia !== undefined) {
          this.jellyfinSeasonsCache[ratingKey] =
            await this.jellyfinClient?.getSeasons(ratingKey);
        }
      }

      if (ratingKey4k && is4k) {
        jellyfinMedia = await this.jellyfinClient?.getItemData(ratingKey4k);

        if (media.mediaType === 'tv' && jellyfinMedia !== undefined) {
          this.jellyfinSeasonsCache[ratingKey4k] =
            await this.jellyfinClient?.getSeasons(ratingKey4k);
        }
      }

      // Movies without media source info are kept to avoid false removal
      if (jellyfinMedia?.MediaSources?.length && media.mediaType === 'movie') {
        const unignored = getUnignoredJellyfinMediaSources(
          jellyfinMedia.MediaSources
        );

        if (
          unignored.length < jellyfinMedia.MediaSources.length &&
          !unignored.some((mediaSource) =>
            isJellyfinTierSource(mediaSource, is4k, this.enable4kMovie)
          )
        ) {
          jellyfinMedia = undefined;
        }
      }

      if (jellyfinMedia) {
        existsInJellyfin = true;
      }
    } catch (ex) {
      if (!ex.message.includes('404') && !ex.message.includes('500')) {
        existsInJellyfin = true;
        preventSeasonSearch = true;
        logger.debug(
          `Failure retrieving the ${is4k ? '4K' : 'non-4K'} ${
            media.mediaType === 'tv' ? 'show' : 'movie'
          } [TMDB ID ${media.tmdbId}] from Jellyfin.`,
          {
            errorMessage: ex.message,
            label: 'AvailabilitySync',
          }
        );
      }
    }

    // Here we check each season in jellyfin for availability
    // If the API returns an error other than a 404,
    // we will have to prevent the season check from happening
    if (media.mediaType === 'tv') {
      const seasonsMap: Map<number, boolean> = new Map();

      if (!preventSeasonSearch) {
        const filteredSeasons = media.seasons.filter(
          (season) =>
            season[is4k ? 'status4k' : 'status'] === MediaStatus.AVAILABLE ||
            season[is4k ? 'status4k' : 'status'] ===
              MediaStatus.PARTIALLY_AVAILABLE
        );

        for (const season of filteredSeasons) {
          const { exists: seasonExists } = await this.seasonExistsInJellyfin(
            media,
            season.seasonNumber,
            is4k
          );

          if (seasonExists) {
            seasonsMap.set(season.seasonNumber, true);
          }
        }
      }

      // The show is only removed when patterns removed files and no season
      // Jellyfin lists still has a real file of this tier. Anything
      // unverifiable keeps it.
      const activeKey = is4k ? ratingKey4k : ratingKey;
      const jellyfinSeasons = activeKey
        ? (this.jellyfinSeasonsCache[activeKey] ?? [])
        : [];

      if (
        existsInJellyfin &&
        !preventSeasonSearch &&
        hasIgnoredPathPatterns() &&
        jellyfinSeasons.length > 0
      ) {
        let removedByPattern = false;
        let tierPresent = false;

        for (const { IndexNumber } of jellyfinSeasons) {
          // Unnumbered seasons can't be checked, so they keep the show
          if (IndexNumber === undefined) {
            tierPresent = true;
            break;
          }

          const season = await this.seasonExistsInJellyfin(
            media,
            IndexNumber,
            is4k
          );
          removedByPattern ||= season.filtered;

          if (season.tierPresent) {
            tierPresent = true;
            break;
          }
        }

        existsInJellyfin = tierPresent || !removedByPattern;

        // Seasons kept only because nothing was removed from them go too
        if (!existsInJellyfin) {
          seasonsMap.clear();
        }
      }

      return { existsInJellyfin, seasonsMap };
    }

    return { existsInJellyfin };
  }

  private async seasonExistsInJellyfin(
    media: Media,
    seasonNumber: number,
    is4k: boolean
  ): Promise<{ exists: boolean; filtered: boolean; tierPresent: boolean }> {
    const ratingKey = media.jellyfinMediaId;
    const ratingKey4k = media.jellyfinMediaId4k;
    const activeKey = is4k ? ratingKey4k : ratingKey;

    let jellyfinSeasons: JellyfinLibraryItem[] | undefined;

    if (ratingKey && !is4k) {
      jellyfinSeasons = this.jellyfinSeasonsCache[ratingKey];
    }

    if (ratingKey4k && is4k) {
      jellyfinSeasons = this.jellyfinSeasonsCache[ratingKey4k];
    }

    const seasonMeta = jellyfinSeasons?.find(
      (jellyfinSeason) => jellyfinSeason.IndexNumber === seasonNumber
    );

    if (!seasonMeta || !activeKey) {
      return { exists: false, filtered: false, tierPresent: false };
    }

    const cacheKey = `${activeKey}-${seasonMeta.Id}`;
    const hasIgnoredPatterns = hasIgnoredPathPatterns();

    if (cacheKey in this.jellyfinEpisodeExistsCache) {
      if (!this.jellyfinEpisodeExistsCache[cacheKey]) {
        return { exists: false, filtered: false, tierPresent: false };
      }

      if (!hasIgnoredPatterns) {
        return { exists: true, filtered: false, tierPresent: true };
      }
    }

    try {
      const episodes = await this.jellyfinClient.getEpisodes(
        activeKey,
        seasonMeta.Id,
        hasIgnoredPatterns ? { includeMediaInfo: true } : undefined
      );

      this.jellyfinEpisodeExistsCache[cacheKey] = episodes.length > 0;

      if (episodes.length === 0 || !hasIgnoredPatterns) {
        const exists = episodes.length > 0;
        return { exists, filtered: false, tierPresent: exists };
      }

      // Judged across the whole season, not episode by episode
      let filtered = false;
      let tierPresent = false;

      for (const episode of episodes) {
        const sources =
          ('MediaSources' in episode ? episode.MediaSources : undefined) ?? [];

        // Episodes without media source info are kept to avoid false removal
        if (sources.length === 0) {
          tierPresent = true;
          continue;
        }

        const unignored = getUnignoredJellyfinMediaSources(sources);
        filtered ||= unignored.length < sources.length;
        tierPresent ||= unignored.some((mediaSource) =>
          isJellyfinTierSource(mediaSource, is4k, this.enable4kShow)
        );
      }

      return { exists: tierPresent || !filtered, filtered, tierPresent };
    } catch (ex) {
      // If we can't fetch episodes, assume the season exists to avoid
      // false removal
      this.jellyfinEpisodeExistsCache[cacheKey] = true;
      logger.debug(
        `Failed to check Jellyfin season ${seasonNumber} [TMDB ID ${media.tmdbId}].`,
        {
          errorMessage: ex instanceof Error ? ex.message : String(ex),
          label: 'AvailabilitySync',
        }
      );
      return { exists: true, filtered: false, tierPresent: true };
    }
  }
}

const availabilitySync = new AvailabilitySync();

export default availabilitySync;
