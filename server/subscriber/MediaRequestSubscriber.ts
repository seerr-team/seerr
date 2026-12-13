import type { RadarrMovieOptions } from '@server/api/servarr/radarr';
import RadarrAPI from '@server/api/servarr/radarr';
import type {
  AddSeriesOptions,
  SonarrSeries,
} from '@server/api/servarr/sonarr';
import SonarrAPI, {
  SonarrMissingSeasonsError,
} from '@server/api/servarr/sonarr';
import TheMovieDb from '@server/api/themoviedb';
import type { TmdbTvDetails } from '@server/api/themoviedb/interfaces';
import Tvdb from '@server/api/tvdb';
import type { TvdbOfficialSeason } from '@server/api/tvdb/interfaces';
import {
  MediaRequestFailureReason,
  MediaRequestStatus,
  MediaStatus,
  MediaType,
} from '@server/constants/media';
import { getRepository } from '@server/datasource';
import Media from '@server/entity/Media';
import { MediaRequest } from '@server/entity/MediaRequest';
import Season from '@server/entity/Season';
import SeasonRequest from '@server/entity/SeasonRequest';
import notificationManager, { Notification } from '@server/lib/notifications';
import {
  isAnimeMedia,
  resolveService,
  resolveServiceDefaults,
} from '@server/lib/serviceDefaults';
import { MetadataProviderType, getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import { withNestedTransaction } from '@server/utils/nestedTransaction';
import { isAxiosError } from 'axios';
import { isEqual, truncate } from 'lodash';
import type {
  EntityManager,
  EntitySubscriberInterface,
  InsertEvent,
  RemoveEvent,
  UpdateEvent,
} from 'typeorm';
import { EventSubscriber, In, IsNull, Not } from 'typeorm';

// the *arr API wrappers rethrow with the original error as cause, sometimes nested
const isUnreachable = (error: unknown): boolean => {
  let current = error;

  while (current instanceof Error) {
    if (isAxiosError(current)) {
      return !current.response;
    }

    current = current.cause;
  }

  return false;
};

const sanitizeDisplayName = (displayName: string): string => {
  return displayName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/gi, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
};

@EventSubscriber()
export class MediaRequestSubscriber implements EntitySubscriberInterface<MediaRequest> {
  private async notifyAvailableMovie(
    entity: MediaRequest,
    event?: UpdateEvent<MediaRequest>
  ) {
    // Get fresh media state using event manager
    let latestMedia: Media | null = null;
    if (event?.manager) {
      latestMedia = await event.manager.findOne(Media, {
        where: { id: entity.media.id },
      });
    }
    if (!latestMedia) {
      const mediaRepository = getRepository(Media);
      latestMedia = await mediaRepository.findOne({
        where: { id: entity.media.id },
      });
    }

    // Check availability using fresh media state
    if (
      !latestMedia ||
      latestMedia[entity.is4k ? 'status4k' : 'status'] !== MediaStatus.AVAILABLE
    ) {
      return;
    }

    const tmdb = new TheMovieDb();

    try {
      const movie = await tmdb.getMovie({
        movieId: entity.media.tmdbId,
      });

      notificationManager.sendNotification(Notification.MEDIA_AVAILABLE, {
        event: `${entity.is4k ? '4K ' : ''}Movie Request Now Available`,
        notifyAdmin: false,
        notifySystem: true,
        notifyUser: entity.requestedBy,
        subject: `${movie.title}${
          movie.release_date ? ` (${movie.release_date.slice(0, 4)})` : ''
        }`,
        message: truncate(movie.overview, {
          length: 500,
          separator: /\s/,
          omission: '…',
        }),
        media: latestMedia,
        image: `https://image.tmdb.org/t/p/w600_and_h900_bestv2${movie.poster_path}`,
        request: entity,
      });
    } catch (e) {
      logger.error('Something went wrong sending media notification(s)', {
        label: 'Notifications',
        errorMessage: e.message,
        mediaId: entity.id,
      });
    }
  }

  private async notifyAvailableSeries(
    entity: MediaRequest,
    event?: UpdateEvent<MediaRequest>
  ) {
    // Get fresh media state with seasons using event manager
    let latestMedia: Media | null = null;
    if (event?.manager) {
      latestMedia = await event.manager.findOne(Media, {
        where: { id: entity.media.id },
        relations: { seasons: true },
      });
    }
    if (!latestMedia) {
      const mediaRepository = getRepository(Media);
      latestMedia = await mediaRepository.findOne({
        where: { id: entity.media.id },
        relations: { seasons: true },
      });
    }

    if (!latestMedia) {
      return;
    }

    // Check availability using fresh media state
    const requestedSeasons =
      entity.seasons?.map((entitySeason) => entitySeason.seasonNumber) ?? [];
    const availableSeasons = latestMedia.seasons.filter(
      (season) =>
        season[entity.is4k ? 'status4k' : 'status'] === MediaStatus.AVAILABLE &&
        requestedSeasons.includes(season.seasonNumber)
    );
    const isMediaAvailable =
      availableSeasons.length > 0 &&
      availableSeasons.length === requestedSeasons.length;

    if (!isMediaAvailable) {
      return;
    }

    const tmdb = new TheMovieDb();

    try {
      const tv = await tmdb.getTvShow({ tvId: entity.media.tmdbId });

      notificationManager.sendNotification(Notification.MEDIA_AVAILABLE, {
        event: `${entity.is4k ? '4K ' : ''}Series Request Now Available`,
        subject: `${tv.name}${
          tv.first_air_date ? ` (${tv.first_air_date.slice(0, 4)})` : ''
        }`,
        message: truncate(tv.overview, {
          length: 500,
          separator: /\s/,
          omission: '…',
        }),
        notifyAdmin: false,
        notifySystem: true,
        notifyUser: entity.requestedBy,
        image: `https://image.tmdb.org/t/p/w600_and_h900_bestv2${tv.poster_path}`,
        media: latestMedia,
        extra: [
          {
            name: 'Requested Seasons',
            value: entity.seasons
              .map((season) => season.seasonNumber)
              .join(', '),
          },
        ],
        request: entity,
      });
    } catch (e) {
      logger.error('Something went wrong sending media notification(s)', {
        label: 'Notifications',
        errorMessage: e.message,
        mediaId: entity.id,
      });
    }
  }

  // A series can be AVAILABLE before a requested season Sonarr lacked has a row
  private isRequestAvailable(entity: MediaRequest, media: Media): boolean {
    const statusKey = entity.is4k ? 'status4k' : 'status';

    return entity.type === MediaType.TV
      ? entity.seasons.length > 0 &&
          entity.seasons.every((rs) =>
            media.seasons.some(
              (s) =>
                s.seasonNumber === rs.seasonNumber &&
                s[statusKey] === MediaStatus.AVAILABLE
            )
          )
      : media[statusKey] === MediaStatus.AVAILABLE;
  }

  // Only a stale explicit serverId fails; no default with no override is a supported setup.
  private async handleUnresolvedServer(
    entity: MediaRequest,
    manager: EntityManager,
    service: 'Radarr' | 'Sonarr'
  ): Promise<boolean> {
    const tier = entity.is4k ? '4K ' : '';
    const hasExplicitServer = entity.serverId != null && entity.serverId >= 0;

    if (!hasExplicitServer) {
      const servers = getSettings()[service === 'Radarr' ? 'radarr' : 'sonarr'];
      logger.warn(
        servers.length === 0
          ? `No ${service} server configured, skipping request processing`
          : `There is no default ${tier}${service} server configured. Did you set any of your ${tier}${service} servers as default?`,
        {
          label: 'Media Request',
          requestId: entity.id,
          mediaId: entity.media.id,
        }
      );
      return false;
    }

    const media = await manager.getRepository(Media).findOne({
      where: { id: entity.media.id },
    });
    if (!media) {
      return false;
    }

    if (this.isRequestAvailable(entity, media)) {
      logger.warn('Media already exists, marking request as COMPLETED', {
        label: 'Media Request',
        requestId: entity.id,
        mediaId: entity.media.id,
      });

      entity.status = MediaRequestStatus.COMPLETED;
      if (entity.type === MediaType.TV) {
        entity.seasons.forEach((season) => {
          season.status = MediaRequestStatus.COMPLETED;
        });
      }
      await manager.getRepository(MediaRequest).save(entity);
      return true;
    }

    logger.warn(
      `The ${tier}${service} server for this request no longer exists, marking status as FAILED`,
      {
        label: 'Media Request',
        requestId: entity.id,
        mediaId: entity.media.id,
        serverId: entity.serverId,
        is4k: entity.is4k,
      }
    );

    if (entity.status !== MediaRequestStatus.FAILED) {
      entity.status = MediaRequestStatus.FAILED;
      entity.failureReason = MediaRequestFailureReason.SERVER_NOT_FOUND;
      await manager.getRepository(MediaRequest).save(entity);
      MediaRequest.sendNotification(entity, media, Notification.MEDIA_FAILED);
    }
    return false;
  }

  public async sendToRadarr(
    entity: MediaRequest,
    manager: EntityManager
  ): Promise<boolean> {
    if (
      entity.status === MediaRequestStatus.APPROVED &&
      entity.type === MediaType.MOVIE
    ) {
      let tmdbLoaded = false;

      try {
        const mediaRepository = manager.getRepository(Media);
        const settings = getSettings();
        if (settings.radarr.length === 0 && !settings.radarr[0]) {
          return await this.handleUnresolvedServer(entity, manager, 'Radarr');
        }

        const { service: radarrSettings, fellBack } = resolveService(
          settings.radarr,
          entity.is4k,
          entity.serverId
        );
        const useRequestOverrides = !fellBack;

        if (fellBack) {
          logger.warn(
            `Request server ID ${entity.serverId} is not a configured ${
              entity.is4k ? '4K' : 'non-4K'
            } Radarr server, falling back to the default server`,
            {
              label: 'Media Request',
              requestId: entity.id,
              mediaId: entity.media.id,
            }
          );
        } else if (radarrSettings && !radarrSettings.isDefault) {
          logger.info(
            `Request has an override server: ${radarrSettings.name}`,
            {
              label: 'Media Request',
              requestId: entity.id,
              mediaId: entity.media.id,
            }
          );
        }

        if (!radarrSettings) {
          return await this.handleUnresolvedServer(entity, manager, 'Radarr');
        }

        const defaults = resolveServiceDefaults(
          MediaType.MOVIE,
          radarrSettings,
          false
        );
        let rootFolder = defaults.rootFolder;
        let qualityProfile = defaults.profileId;
        let tags = defaults.tags;

        if (
          useRequestOverrides &&
          entity.rootFolder &&
          entity.rootFolder !== '' &&
          entity.rootFolder !== radarrSettings.activeDirectory
        ) {
          rootFolder = entity.rootFolder;
          logger.info(`Request has an override root folder: ${rootFolder}`, {
            label: 'Media Request',
            requestId: entity.id,
            mediaId: entity.media.id,
          });
        }

        if (
          useRequestOverrides &&
          entity.profileId &&
          entity.profileId !== radarrSettings.activeProfileId
        ) {
          qualityProfile = entity.profileId;
          logger.info(
            `Request has an override quality profile ID: ${qualityProfile}`,
            {
              label: 'Media Request',
              requestId: entity.id,
              mediaId: entity.media.id,
            }
          );
        }

        if (
          useRequestOverrides &&
          entity.tags &&
          !isEqual(entity.tags, radarrSettings.tags)
        ) {
          tags = entity.tags;
          logger.info(`Request has override tags`, {
            label: 'Media Request',
            requestId: entity.id,
            mediaId: entity.media.id,
            tagIds: tags,
          });
        }

        const media = await mediaRepository.findOne({
          where: { id: entity.media.id },
        });

        if (!media) {
          logger.error('Media data not found', {
            label: 'Media Request',
            requestId: entity.id,
            mediaId: entity.media.id,
          });
          return false;
        }

        if (
          media[entity.is4k ? 'status4k' : 'status'] === MediaStatus.AVAILABLE
        ) {
          logger.warn('Media already exists, marking request as COMPLETED', {
            label: 'Media Request',
            requestId: entity.id,
            mediaId: entity.media.id,
          });

          const requestRepository = manager.getRepository(MediaRequest);
          entity.status = MediaRequestStatus.COMPLETED;
          await requestRepository.save(entity);
          return true;
        }

        const tmdb = new TheMovieDb();
        const radarr = new RadarrAPI({
          apiKey: radarrSettings.apiKey,
          url: RadarrAPI.buildUrl(radarrSettings, '/api/v3'),
        });
        const movie = await tmdb.getMovie({ movieId: entity.media.tmdbId });
        tmdbLoaded = true;

        if (radarrSettings.tagRequests) {
          const radarrTags = await radarr.getTags();
          // old tags had space around the hyphen
          let userTag = radarrTags.find((v) =>
            v.label.startsWith(entity.requestedBy.id + ' - ')
          );
          // new tags do not have spaces around the hyphen, since spaces are not allowed anymore
          if (!userTag) {
            userTag = radarrTags.find((v) =>
              v.label.startsWith(entity.requestedBy.id + '-')
            );
          }
          if (!userTag) {
            logger.info(`Requester has no active tag. Creating new`, {
              label: 'Media Request',
              requestId: entity.id,
              mediaId: entity.media.id,
              userId: entity.requestedBy.id,
              newTag:
                entity.requestedBy.id +
                '-' +
                sanitizeDisplayName(entity.requestedBy.displayName),
            });
            userTag = await radarr.createTag({
              label:
                entity.requestedBy.id +
                '-' +
                sanitizeDisplayName(entity.requestedBy.displayName),
            });
          }
          if (userTag.id) {
            if (!tags?.find((v) => v === userTag?.id)) {
              tags?.push(userTag.id);
            }
          } else {
            logger.warn(`Requester has no tag and failed to add one`, {
              label: 'Media Request',
              requestId: entity.id,
              mediaId: entity.media.id,
              userId: entity.requestedBy.id,
              radarrServer: radarrSettings.hostname + ':' + radarrSettings.port,
            });
          }
        }

        const radarrMovieOptions: RadarrMovieOptions = {
          profileId: qualityProfile,
          qualityProfileId: qualityProfile,
          rootFolderPath: rootFolder,
          minimumAvailability: radarrSettings.minimumAvailability,
          title: movie.title,
          tmdbId: movie.id,
          year: Number(movie.release_date.slice(0, 4)),
          monitored: true,
          tags,
          searchNow: !radarrSettings.preventSearch,
        };

        // Run entity asynchronously so we don't wait for it on the UI side
        radarr
          .addMovie(radarrMovieOptions)
          .then(async (radarrMovie) => {
            // Needs its own repository as this runs detached from the request transaction
            const mediaRepository = getRepository(Media);
            // We grab media again here to make sure we have the latest version of it
            const media = await mediaRepository.findOne({
              where: { id: entity.media.id },
            });

            if (!media) {
              throw new Error('Media data not found');
            }

            media[entity.is4k ? 'externalServiceId4k' : 'externalServiceId'] =
              radarrMovie.id;
            media[
              entity.is4k ? 'externalServiceSlug4k' : 'externalServiceSlug'
            ] = radarrMovie.titleSlug;
            media[entity.is4k ? 'serviceId4k' : 'serviceId'] =
              radarrSettings?.id;
            await mediaRepository.save(media);
          })
          .catch(async (e) => {
            try {
              const requestRepository = getRepository(MediaRequest);

              if (entity.status !== MediaRequestStatus.FAILED) {
                entity.status = MediaRequestStatus.FAILED;
                entity.failureReason = isUnreachable(e)
                  ? MediaRequestFailureReason.SERVICE_UNREACHABLE
                  : MediaRequestFailureReason.DISPATCH_FAILED;
                await requestRepository.save(entity);
              }
            } catch (saveError) {
              logger.error('Failed to mark request as FAILED', {
                label: 'Media Request',
                requestId: entity.id,
                errorMessage:
                  saveError instanceof Error
                    ? saveError.message
                    : String(saveError),
              });
            }

            logger.warn(
              'Something went wrong sending movie request to Radarr, marking status as FAILED',
              {
                label: 'Media Request',
                requestId: entity.id,
                mediaId: entity.media.id,
                radarrMovieOptions,
              }
            );

            MediaRequest.sendNotification(
              entity,
              media,
              Notification.MEDIA_FAILED
            );
          })
          .finally(() => {
            radarr.clearCache({
              tmdbId: movie.id,
              externalId: entity.is4k
                ? media.externalServiceId4k
                : media.externalServiceId,
            });
          });
        logger.info('Sent request to Radarr', {
          label: 'Media Request',
          requestId: entity.id,
          mediaId: entity.media.id,
        });
      } catch (e) {
        const requestRepository = manager.getRepository(MediaRequest);
        const mediaRepository = manager.getRepository(Media);
        const media = await mediaRepository.findOne({
          where: { id: entity.media.id },
        });

        if (media) {
          entity.status = MediaRequestStatus.FAILED;
          entity.failureReason =
            tmdbLoaded && isUnreachable(e)
              ? MediaRequestFailureReason.SERVICE_UNREACHABLE
              : MediaRequestFailureReason.DISPATCH_FAILED;
          await requestRepository.save(entity);

          logger.warn(
            'Failed to send movie request to Radarr due to connection or configuration error, marking status as FAILED',
            {
              label: 'Media Request',
              requestId: entity.id,
              mediaId: entity.media.id,
              errorMessage: e.message,
            }
          );

          MediaRequest.sendNotification(
            entity,
            media,
            Notification.MEDIA_FAILED
          );
        }
      }
    }
    return false;
  }

  private async getOfficialTvdbSeasons(
    tvdbId: number
  ): Promise<TvdbOfficialSeason[] | null> {
    try {
      const tvdb = await Tvdb.getInstance();

      return await tvdb.getOfficialSeasons(tvdbId);
    } catch {
      return null;
    }
  }

  private async checkSeasonNumbering(
    entity: MediaRequest,
    manager: EntityManager,
    media: Media,
    series: TmdbTvDetails,
    listedTvdbId: number | null,
    tvdbId: number
  ): Promise<boolean> {
    // a season mapped by hand, even to 0, needs no year check
    const seasonsToCheck = entity.seasons
      .filter((season) => season.status !== MediaRequestStatus.COMPLETED)
      .map((season) => season.seasonNumber)
      .filter(
        (seasonNumber) =>
          seasonNumber > 0 &&
          media.seasons.find((season) => season.seasonNumber === seasonNumber)
            ?.dispatchedSeasonNumber == null
      );

    // season numbers can only be trusted when they came from the series being sent
    if (
      seasonsToCheck.length === 0 ||
      tvdbId === (listedTvdbId ?? series.external_ids.tvdb_id)
    ) {
      return true;
    }

    const tvdbSeasons = await this.getOfficialTvdbSeasons(tvdbId);
    const listedSeasons = listedTvdbId
      ? await this.getOfficialTvdbSeasons(listedTvdbId)
      : series.seasons.map((season) => ({
          seasonNumber: season.season_number,
          firstAired: season.air_date,
        }));

    if (!tvdbSeasons || !listedSeasons) {
      const requestRepository = manager.getRepository(MediaRequest);
      entity.status = MediaRequestStatus.FAILED;
      entity.failureReason =
        MediaRequestFailureReason.SEASON_NUMBERING_UNVERIFIED;
      await requestRepository.save(entity);

      logger.warn(
        'Could not confirm the TVDB season numbering for series request, marking status as FAILED',
        {
          label: 'Media Request',
          requestId: entity.id,
          mediaId: entity.media.id,
          tvdbId,
        }
      );

      MediaRequest.sendNotification(entity, media, Notification.MEDIA_FAILED);
      return false;
    }

    const unmatchedSeasons = seasonsToCheck.filter((seasonNumber) => {
      const airDate = listedSeasons.find(
        (season) => season.seasonNumber === seasonNumber
      )?.firstAired;
      const firstAired = tvdbSeasons.find(
        (season) => season.seasonNumber === seasonNumber
      )?.firstAired;

      // a broadcast after midnight can land a calendar day apart
      return !(
        airDate &&
        firstAired &&
        Math.abs(Date.parse(airDate) - Date.parse(firstAired)) <=
          24 * 60 * 60 * 1000
      );
    });

    if (tvdbSeasons.length > 0 && unmatchedSeasons.length > 0) {
      const requestRepository = manager.getRepository(MediaRequest);
      entity.status = MediaRequestStatus.FAILED;
      entity.failureReason =
        MediaRequestFailureReason.SEASON_NUMBERING_MISMATCH;
      // a retry can then tell which series the seasons are listed under
      entity.tvdbNumbering = listedTvdbId != null;
      entity.numberingTvdbId = listedTvdbId;
      await requestRepository.save(entity);

      logger.warn(
        'Requested seasons do not match the TVDB season numbering, marking status as FAILED',
        {
          label: 'Media Request',
          requestId: entity.id,
          mediaId: entity.media.id,
          tvdbId,
          unmatchedSeasons,
        }
      );

      MediaRequest.sendNotification(entity, media, Notification.MEDIA_FAILED);
      return false;
    }

    return true;
  }

  // returns the ID the row holds afterwards, which may not be the one given
  private async fillMissingTvdbId(
    manager: EntityManager,
    mediaId: number,
    tvdbId: number
  ): Promise<number | undefined> {
    const mediaRepository = manager.getRepository(Media);
    // only the empty column is written, so a concurrent scan's changes survive
    const { affected } = await mediaRepository.update(
      { id: mediaId, tvdbId: IsNull() },
      { tvdbId }
    );

    if (affected) {
      return tvdbId;
    }

    const media = await mediaRepository.findOne({ where: { id: mediaId } });

    return media?.tvdbId ?? undefined;
  }

  public async sendToSonarr(
    entity: MediaRequest,
    manager: EntityManager
  ): Promise<boolean> {
    if (
      entity.status === MediaRequestStatus.APPROVED &&
      entity.type === MediaType.TV
    ) {
      let tmdbLoaded = false;

      try {
        // Resending completed seasons makes Sonarr re-monitor and search deleted ones
        if (
          entity.seasons?.length > 0 &&
          entity.seasons.every(
            (season) => season.status === MediaRequestStatus.COMPLETED
          )
        ) {
          entity.status = MediaRequestStatus.COMPLETED;
          await manager.getRepository(MediaRequest).save(entity);
          return true;
        }

        const mediaRepository = manager.getRepository(Media);
        const settings = getSettings();
        if (settings.sonarr.length === 0 && !settings.sonarr[0]) {
          return await this.handleUnresolvedServer(entity, manager, 'Sonarr');
        }

        const { service: sonarrSettings, fellBack } = resolveService(
          settings.sonarr,
          entity.is4k,
          entity.serverId
        );
        const useRequestOverrides = !fellBack;

        if (fellBack) {
          logger.warn(
            `Request server ID ${entity.serverId} is not a configured ${
              entity.is4k ? '4K' : 'non-4K'
            } Sonarr server, falling back to the default server`,
            {
              label: 'Media Request',
              requestId: entity.id,
              mediaId: entity.media.id,
            }
          );
        } else if (sonarrSettings && !sonarrSettings.isDefault) {
          logger.info(
            `Request has an override server: ${sonarrSettings.name}`,
            {
              label: 'Media Request',
              requestId: entity.id,
              mediaId: entity.media.id,
            }
          );
        }

        if (!sonarrSettings) {
          return await this.handleUnresolvedServer(entity, manager, 'Sonarr');
        }

        const media = await mediaRepository.findOne({
          where: { id: entity.media.id },
        });

        if (!media) {
          throw new Error('Media data not found');
        }

        if (this.isRequestAvailable(entity, media)) {
          logger.warn('Media already exists, marking request as COMPLETED', {
            label: 'Media Request',
            requestId: entity.id,
            mediaId: entity.media.id,
          });

          const requestRepository = manager.getRepository(MediaRequest);
          entity.status = MediaRequestStatus.COMPLETED;
          entity.seasons.forEach((season) => {
            season.status = MediaRequestStatus.COMPLETED;
          });
          await requestRepository.save(entity);
          return true;
        }

        const tmdb = new TheMovieDb();
        const sonarr = new SonarrAPI({
          apiKey: sonarrSettings.apiKey,
          url: SonarrAPI.buildUrl(sonarrSettings, '/api/v3'),
        });
        const series = await tmdb.getTvShow({ tvId: media.tmdbId });
        tmdbLoaded = true;

        // the scanner matches Sonarr series to rows by the stored ID, so it wins over TMDB's
        let tvdbId =
          entity.overrideTvdbId ?? media.tvdbId ?? series.external_ids.tvdb_id;

        if (!tvdbId) {
          // TheTVDB being unavailable must not skip the Sonarr fallback
          const tvdb = await Tvdb.getInstance().catch(() => null);
          tvdbId =
            (await tvdb?.resolveTvdbId(media.tmdbId)) ??
            (await sonarr.getSeriesByTmdbId(media.tmdbId))?.tvdbId;
        }

        if (!tvdbId) {
          const requestRepository = manager.getRepository(MediaRequest);
          entity.status = MediaRequestStatus.FAILED;
          entity.failureReason = MediaRequestFailureReason.TVDB_ID_UNRESOLVED;
          await requestRepository.save(entity);

          logger.warn(
            'Could not resolve a TVDB ID for series request, marking status as FAILED',
            {
              label: 'Media Request',
              requestId: entity.id,
              mediaId: entity.media.id,
              tmdbId: media.tmdbId,
            }
          );

          MediaRequest.sendNotification(
            entity,
            media,
            Notification.MEDIA_FAILED
          );
          return false;
        }

        const isAnime = isAnimeMedia(series);
        const tvdbNumbering =
          entity.tvdbNumbering ??
          getSettings().metadataSettings[isAnime ? 'anime' : 'tv'] ===
            MetadataProviderType.TVDB;
        // TheTVDB lists seasons under TMDB's TVDB ID, else its own match, and serves TMDB's with neither
        const listedTvdbId =
          entity.numberingTvdbId ??
          (tvdbNumbering
            ? (series.external_ids.tvdb_id ??
              (await Tvdb.getInstance()
                .then((tvdb) => tvdb.resolveTvdbId(series.id))
                .catch(() => null)))
            : null);

        if (
          !(await this.checkSeasonNumbering(
            entity,
            manager,
            media,
            series,
            listedTvdbId,
            tvdbId
          ))
        ) {
          return false;
        }

        // written only after the season check, so a rejected request never redirects a scan
        if (entity.overrideTvdbId) {
          if (media.tvdbId !== entity.overrideTvdbId) {
            await mediaRepository.update(media.id, {
              tvdbId: entity.overrideTvdbId,
            });

            // mappings on other seasons were confirmed against the previous series
            const staleMappings = media.seasons
              .filter(
                (season) =>
                  season.dispatchedSeasonNumber != null &&
                  !entity.seasons.some(
                    (requested) =>
                      requested.seasonNumber === season.seasonNumber
                  )
              )
              .map((season) => season.id);

            if (staleMappings.length) {
              await manager
                .getRepository(Season)
                .update(staleMappings, { dispatchedSeasonNumber: null });
            }
          }
        } else if (!media.tvdbId) {
          const storedTvdbId = await this.fillMissingTvdbId(
            manager,
            media.id,
            tvdbId
          );

          // a request created meanwhile can store its own ID first
          if (storedTvdbId && storedTvdbId !== tvdbId) {
            if (
              !(await this.checkSeasonNumbering(
                entity,
                manager,
                media,
                series,
                listedTvdbId,
                storedTvdbId
              ))
            ) {
              return false;
            }

            tvdbId = storedTvdbId;
          }
        }

        // mappings translate into this series' numbering, which TheTVDB's own seasons of it already use
        const applyMappings = listedTvdbId !== tvdbId;

        // seriesType only controls how Sonarr parses/numbers episodes
        // it is sent in the addSeries payload and must not gate anime routing
        let seriesType: SonarrSeries['seriesType'] =
          sonarrSettings.seriesType ?? 'standard';

        if (isAnime) {
          seriesType = sonarrSettings.animeSeriesType ?? 'anime';
        }

        const defaults = resolveServiceDefaults(
          MediaType.TV,
          sonarrSettings,
          isAnime
        );
        let rootFolder = defaults.rootFolder;
        let qualityProfile = defaults.profileId;
        let languageProfile = defaults.languageProfileId;
        let tags = defaults.tags;

        if (
          useRequestOverrides &&
          entity.rootFolder &&
          entity.rootFolder !== '' &&
          entity.rootFolder !== rootFolder
        ) {
          rootFolder = entity.rootFolder;
          logger.info(`Request has an override root folder: ${rootFolder}`, {
            label: 'Media Request',
            requestId: entity.id,
            mediaId: entity.media.id,
          });
        }

        if (
          useRequestOverrides &&
          entity.profileId &&
          entity.profileId !== qualityProfile
        ) {
          qualityProfile = entity.profileId;
          logger.info(
            `Request has an override quality profile ID: ${qualityProfile}`,
            {
              label: 'Media Request',
              requestId: entity.id,
              mediaId: entity.media.id,
            }
          );
        }

        if (
          useRequestOverrides &&
          entity.languageProfileId &&
          entity.languageProfileId !== languageProfile
        ) {
          languageProfile = entity.languageProfileId;
          logger.info(
            `Request has an override language profile ID: ${languageProfile}`,
            {
              label: 'Media Request',
              requestId: entity.id,
              mediaId: entity.media.id,
            }
          );
        }

        if (useRequestOverrides && entity.tags && !isEqual(entity.tags, tags)) {
          tags = entity.tags;
          logger.info(`Request has override tags`, {
            label: 'Media Request',
            requestId: entity.id,
            mediaId: entity.media.id,
            tagIds: tags,
          });
        }

        if (sonarrSettings.tagRequests) {
          const sonarrTags = await sonarr.getTags();
          // old tags had space around the hyphen
          let userTag = sonarrTags.find((v) =>
            v.label.startsWith(entity.requestedBy.id + ' - ')
          );
          // new tags do not have spaces around the hyphen, since spaces are not allowed anymore
          if (!userTag) {
            userTag = sonarrTags.find((v) =>
              v.label.startsWith(entity.requestedBy.id + '-')
            );
          }
          if (!userTag) {
            logger.info(`Requester has no active tag. Creating new`, {
              label: 'Media Request',
              requestId: entity.id,
              mediaId: entity.media.id,
              userId: entity.requestedBy.id,
              newTag:
                entity.requestedBy.id +
                '-' +
                sanitizeDisplayName(entity.requestedBy.displayName),
            });
            userTag = await sonarr.createTag({
              label:
                entity.requestedBy.id +
                '-' +
                sanitizeDisplayName(entity.requestedBy.displayName),
            });
          }
          if (userTag.id) {
            if (!tags?.find((v) => v === userTag?.id)) {
              tags?.push(userTag.id);
            }
          } else {
            logger.warn(`Requester has no tag and failed to add one`, {
              label: 'Media Request',
              requestId: entity.id,
              mediaId: entity.media.id,
              userId: entity.requestedBy.id,
              sonarrServer: sonarrSettings.hostname + ':' + sonarrSettings.port,
            });
          }
        }

        const sonarrSeriesOptions: AddSeriesOptions = {
          profileId: qualityProfile,
          languageProfileId: languageProfile,
          rootFolderPath: rootFolder,
          title: series.name,
          tvdbid: tvdbId,
          seasons: entity.seasons
            .filter((season) => season.status !== MediaRequestStatus.COMPLETED)
            .map(
              (season) =>
                (applyMappings
                  ? media.seasons.find(
                      (s) => s.seasonNumber === season.seasonNumber
                    )?.dispatchedSeasonNumber
                  : undefined) ?? season.seasonNumber
            ),
          seasonFolder: sonarrSettings.enableSeasonFolders,
          seriesType,
          tags,
          monitored: true,
          monitorNewItems: sonarrSettings.monitorNewItems,
          searchNow: !sonarrSettings.preventSearch,
        };

        const linkSeries = async (sonarrSeries: SonarrSeries) => {
          // Needs its own repository as this runs detached from the request transaction
          const mediaRepository = getRepository(Media);
          // We grab media again here to make sure we have the latest version of it
          const media = await mediaRepository.findOne({
            where: { id: entity.media.id },
          });

          if (!media) {
            throw new Error('Media data not found');
          }

          media[entity.is4k ? 'externalServiceId4k' : 'externalServiceId'] =
            sonarrSeries.id;
          media[entity.is4k ? 'externalServiceSlug4k' : 'externalServiceSlug'] =
            sonarrSeries.titleSlug;
          media[entity.is4k ? 'serviceId4k' : 'serviceId'] = sonarrSettings?.id;
          await mediaRepository.save(media);
        };

        // Run entity asynchronously so we don't wait for it on the UI side
        sonarr
          .addSeries(sonarrSeriesOptions)
          .then(linkSeries)
          .catch(async (e) => {
            if (e instanceof SonarrMissingSeasonsError && e.series) {
              await linkSeries(e.series).catch((linkError) => {
                logger.error('Failed to save the Sonarr series link', {
                  label: 'Media Request',
                  requestId: entity.id,
                  errorMessage:
                    linkError instanceof Error
                      ? linkError.message
                      : String(linkError),
                });
              });
            }

            try {
              const requestRepository = getRepository(MediaRequest);

              if (entity.status !== MediaRequestStatus.FAILED) {
                entity.status = MediaRequestStatus.FAILED;
                entity.failureReason = isUnreachable(e)
                  ? MediaRequestFailureReason.SERVICE_UNREACHABLE
                  : MediaRequestFailureReason.DISPATCH_FAILED;
                await requestRepository.save(entity);
              }
            } catch (saveError) {
              logger.error('Failed to mark request as FAILED', {
                label: 'Media Request',
                requestId: entity.id,
                errorMessage:
                  saveError instanceof Error
                    ? saveError.message
                    : String(saveError),
              });
            }

            logger.warn(
              'Something went wrong sending series request to Sonarr, marking status as FAILED',
              {
                label: 'Media Request',
                requestId: entity.id,
                mediaId: entity.media.id,
                sonarrSeriesOptions,
              }
            );

            MediaRequest.sendNotification(
              entity,
              media,
              Notification.MEDIA_FAILED
            );
          })
          .finally(() => {
            sonarr.clearCache({
              tvdbId,
              externalId: entity.is4k
                ? media.externalServiceId4k
                : media.externalServiceId,
              title: series.name,
            });
          });
        logger.info('Sent request to Sonarr', {
          label: 'Media Request',
          requestId: entity.id,
          mediaId: entity.media.id,
        });
      } catch (e) {
        const requestRepository = manager.getRepository(MediaRequest);
        const mediaRepository = manager.getRepository(Media);
        const media = await mediaRepository.findOne({
          where: { id: entity.media.id },
        });

        if (media) {
          entity.status = MediaRequestStatus.FAILED;
          entity.failureReason =
            tmdbLoaded && isUnreachable(e)
              ? MediaRequestFailureReason.SERVICE_UNREACHABLE
              : MediaRequestFailureReason.DISPATCH_FAILED;
          await requestRepository.save(entity);

          logger.warn(
            'Failed to send series request to Sonarr due to connection or configuration error, marking status as FAILED',
            {
              label: 'Media Request',
              requestId: entity.id,
              mediaId: entity.media.id,
              errorMessage: e.message,
            }
          );

          MediaRequest.sendNotification(
            entity,
            media,
            Notification.MEDIA_FAILED
          );
        }
      }
    }
    return false;
  }

  public async updateParentStatus(
    manager: EntityManager,
    entity: MediaRequest
  ): Promise<void> {
    const mediaRepository = manager.getRepository(Media);
    const media = await mediaRepository.findOne({
      where: { id: entity.media.id },
    });
    if (!media) {
      logger.error('Media data not found', {
        label: 'Media Request',
        requestId: entity.id,
        mediaId: entity.media.id,
      });
      return;
    }

    const statusKey = entity.is4k ? 'status4k' : 'status';
    const seasonRequestRepository = manager.getRepository(SeasonRequest);
    const requestRepository = manager.getRepository(MediaRequest);

    if (
      // only approved requests are sent, so a failed one is past approval too
      entity.status === MediaRequestStatus.APPROVED ||
      entity.status === MediaRequestStatus.FAILED
    ) {
      // checked as it writes, so a blocklist set since the read above is kept
      await mediaRepository.update(
        {
          id: media.id,
          [statusKey]: Not(
            In([
              MediaStatus.AVAILABLE,
              MediaStatus.PARTIALLY_AVAILABLE,
              MediaStatus.PROCESSING,
              MediaStatus.BLOCKLISTED,
            ])
          ),
        },
        { [statusKey]: MediaStatus.PROCESSING }
      );
    }

    if (
      media.mediaType === MediaType.MOVIE &&
      entity.status === MediaRequestStatus.DECLINED &&
      media[statusKey] !== MediaStatus.DELETED
    ) {
      media[statusKey] = MediaStatus.UNKNOWN;
      await mediaRepository.save(media);
    }

    /**
     * If the media type is TV, and we are declining a request,
     * we must check if its the only pending request and that
     * there the current media status is just pending (meaning no
     * other requests have yet to be approved)
     */
    if (
      media.mediaType === MediaType.TV &&
      entity.status === MediaRequestStatus.DECLINED &&
      media[statusKey] === MediaStatus.PENDING
    ) {
      const pendingCount = await requestRepository.count({
        where: {
          media: { id: media.id },
          status: MediaRequestStatus.PENDING,
          is4k: entity.is4k,
          id: Not(entity.id),
        },
      });

      if (pendingCount === 0) {
        // Re-fetch media without requests to avoid cascade issues
        const freshMedia = await mediaRepository.findOne({
          where: { id: media.id },
        });
        if (freshMedia) {
          freshMedia[statusKey] = MediaStatus.UNKNOWN;
          await mediaRepository.save(freshMedia);
        }
      }
    }

    // Reset season statuses when a TV request is declined
    if (
      media.mediaType === MediaType.TV &&
      entity.status === MediaRequestStatus.DECLINED
    ) {
      const seasonRepository = manager.getRepository(Season);
      const actualSeasons = await seasonRepository.find({
        where: { media: { id: media.id } },
      });

      for (const seasonRequest of entity.seasons) {
        seasonRequest.status = MediaRequestStatus.DECLINED;
        await seasonRequestRepository.save(seasonRequest);

        const season = actualSeasons.find(
          (s) => s.seasonNumber === seasonRequest.seasonNumber
        );

        if (season && season[statusKey] === MediaStatus.PENDING) {
          const otherActiveRequests = await requestRepository
            .createQueryBuilder('request')
            .leftJoinAndSelect('request.seasons', 'season')
            .where('request.mediaId = :mediaId', { mediaId: media.id })
            .andWhere('request.id != :requestId', { requestId: entity.id })
            .andWhere('request.is4k = :is4k', { is4k: entity.is4k })
            .andWhere('request.status NOT IN (:...statuses)', {
              statuses: [
                MediaRequestStatus.DECLINED,
                MediaRequestStatus.COMPLETED,
              ],
            })
            .andWhere('season.seasonNumber = :seasonNumber', {
              seasonNumber: season.seasonNumber,
            })
            .getCount();

          if (otherActiveRequests === 0) {
            season[statusKey] = MediaStatus.UNKNOWN;
            await seasonRepository.save(season);
          }
        }
      }
    }

    // Approve child seasons if parent is approved
    if (
      media.mediaType === MediaType.TV &&
      (entity.status === MediaRequestStatus.APPROVED ||
        entity.status === MediaRequestStatus.FAILED)
    ) {
      for (const season of entity.seasons) {
        if (season.status === MediaRequestStatus.COMPLETED) {
          continue;
        }

        season.status = MediaRequestStatus.APPROVED;
        await seasonRequestRepository.save(season);
      }
    }
  }

  public async handleRemoveParentUpdate(
    manager: EntityManager,
    entity: MediaRequest
  ): Promise<void> {
    const fullMedia = await manager.findOneOrFail(Media, {
      where: { id: entity.media.id },
      relations: { requests: { seasons: true }, seasons: true },
    });

    const hasActive = fullMedia.requests.some(
      (request) =>
        !request.is4k &&
        request.status !== MediaRequestStatus.COMPLETED &&
        request.status !== MediaRequestStatus.DECLINED
    );
    const hasActive4k = fullMedia.requests.some(
      (request) =>
        request.is4k &&
        request.status !== MediaRequestStatus.COMPLETED &&
        request.status !== MediaRequestStatus.DECLINED
    );

    const needsStatusUpdate =
      !hasActive &&
      fullMedia.status !== MediaStatus.AVAILABLE &&
      fullMedia.status !== MediaStatus.PARTIALLY_AVAILABLE;

    const needs4kStatusUpdate =
      !hasActive4k &&
      fullMedia.status4k !== MediaStatus.AVAILABLE &&
      fullMedia.status4k !== MediaStatus.PARTIALLY_AVAILABLE;

    if (needsStatusUpdate || needs4kStatusUpdate) {
      // Re-fetch WITHOUT requests to avoid cascade issues on save
      const cleanMedia = await manager.findOneOrFail(Media, {
        where: { id: entity.media.id },
      });

      if (needsStatusUpdate) {
        const hadCompleted = fullMedia.requests.some(
          (r) => !r.is4k && r.status === MediaRequestStatus.COMPLETED
        );
        cleanMedia.status = hadCompleted
          ? MediaStatus.DELETED
          : MediaStatus.UNKNOWN;
      }

      if (needs4kStatusUpdate) {
        const hadCompleted4k = fullMedia.requests.some(
          (r) => r.is4k && r.status === MediaRequestStatus.COMPLETED
        );
        cleanMedia.status4k = hadCompleted4k
          ? MediaStatus.DELETED
          : MediaStatus.UNKNOWN;
      }

      await manager.save(cleanMedia);
    }

    // Reset stale seasons or re-requests fail ("No seasons available to request")
    if (fullMedia.mediaType === MediaType.TV) {
      const statusKey = entity.is4k ? 'status4k' : 'status';
      const removedSeasonNumbers = new Set(
        entity.seasons.map((s) => s.seasonNumber)
      );
      const activeSeasonNumbers = new Set(
        fullMedia.requests
          .filter(
            (request) =>
              request.is4k === entity.is4k &&
              request.status !== MediaRequestStatus.COMPLETED &&
              request.status !== MediaRequestStatus.DECLINED
          )
          .flatMap((request) => request.seasons.map((s) => s.seasonNumber))
      );

      const changedSeasons: Season[] = [];
      for (const season of fullMedia.seasons) {
        if (
          (season[statusKey] === MediaStatus.PENDING ||
            season[statusKey] === MediaStatus.PROCESSING) &&
          removedSeasonNumbers.has(season.seasonNumber) &&
          !activeSeasonNumbers.has(season.seasonNumber)
        ) {
          season[statusKey] = MediaStatus.UNKNOWN;
          changedSeasons.push(season);
        }
      }
      if (changedSeasons.length) {
        await manager.save(changedSeasons);
      }
    }
  }

  public async afterUpdate(event: UpdateEvent<MediaRequest>): Promise<void> {
    if (!event.entity) {
      return;
    }

    let alreadyNotified = false;
    try {
      alreadyNotified = await this.sendToRadarr(
        event.entity as MediaRequest,
        event.manager
      );
      alreadyNotified ||= await this.sendToSonarr(
        event.entity as MediaRequest,
        event.manager
      );
    } catch (e) {
      logger.error('Error while sending to *arr in afterUpdate subscriber', {
        label: 'Media Request',
        requestId: (event.entity as MediaRequest).id,
        errorMessage: e instanceof Error ? e.message : String(e),
      });
    }

    try {
      await withNestedTransaction(event.manager, async (manager) => {
        await this.updateParentStatus(manager, event.entity as MediaRequest);
      });

      if (
        !alreadyNotified &&
        event.entity.status === MediaRequestStatus.COMPLETED
      ) {
        if (event.entity.media.mediaType === MediaType.MOVIE) {
          await this.notifyAvailableMovie(event.entity as MediaRequest, event);
        }
        if (event.entity.media.mediaType === MediaType.TV) {
          await this.notifyAvailableSeries(event.entity as MediaRequest, event);
        }
      }
    } catch (e) {
      logger.error(
        'Error while updating parent status in afterUpdate subscriber',
        {
          label: 'Media Request',
          requestId: (event.entity as MediaRequest).id,
          errorMessage: e instanceof Error ? e.message : String(e),
        }
      );
    }
  }

  public async afterInsert(event: InsertEvent<MediaRequest>): Promise<void> {
    if (!event.entity) {
      return;
    }

    try {
      await this.sendToRadarr(event.entity as MediaRequest, event.manager);
      await this.sendToSonarr(event.entity as MediaRequest, event.manager);
    } catch (e) {
      logger.error('Error while sending to *arr in afterInsert subscriber', {
        label: 'Media Request',
        requestId: (event.entity as MediaRequest).id,
        errorMessage: e instanceof Error ? e.message : String(e),
      });
    }

    try {
      await withNestedTransaction(event.manager, async (manager) => {
        await this.updateParentStatus(manager, event.entity as MediaRequest);
      });
    } catch (e) {
      logger.error(
        'Error while updating parent status in afterInsert subscriber',
        {
          label: 'Media Request',
          requestId: (event.entity as MediaRequest).id,
          errorMessage: e instanceof Error ? e.message : String(e),
        }
      );
    }
  }

  public async afterRemove(event: RemoveEvent<MediaRequest>): Promise<void> {
    if (!event.entity) {
      return;
    }

    await this.handleRemoveParentUpdate(
      event.manager as EntityManager,
      event.entity as MediaRequest
    );
  }

  public listenTo(): typeof MediaRequest {
    return MediaRequest;
  }
}
