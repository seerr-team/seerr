import { getMetadataProvider } from '@server/api/metadata';
import type { SonarrSeries } from '@server/api/servarr/sonarr';
import SonarrAPI from '@server/api/servarr/sonarr';
import TheMovieDb from '@server/api/themoviedb';
import { ANIME_KEYWORD_ID } from '@server/api/themoviedb/constants';
import type {
  TmdbKeyword,
  TmdbTvDetails,
  TmdbTvScanDetails,
} from '@server/api/themoviedb/interfaces';
import { MediaStatus, MediaType } from '@server/constants/media';
import { getRepository } from '@server/datasource';
import Media from '@server/entity/Media';
import type {
  ProcessableSeason,
  RunnableScanner,
  StatusBase,
} from '@server/lib/scanners/baseScanner';
import BaseScanner from '@server/lib/scanners/baseScanner';
import type { SonarrSettings } from '@server/lib/settings';
import { MetadataProviderType, getSettings } from '@server/lib/settings';
import { appliesSeasonMappings } from '@server/utils/seasonHelpers';
import { uniqWith } from 'lodash';
import { IsNull } from 'typeorm';

type SyncStatus = StatusBase & {
  currentServer: SonarrSettings;
  servers: SonarrSettings[];
};

class SonarrScanner
  extends BaseScanner<SonarrSeries>
  implements RunnableScanner<SyncStatus>
{
  protected declineRequestsOnStatusReset = true;
  private servers: SonarrSettings[];
  private currentServer: SonarrSettings;
  private sonarrApi: SonarrAPI;
  private scannedTvdbIds: Set<number> = new Set();
  private scanned4kTvdbIds: Set<number> = new Set();
  // media.tvdbId can differ from the tvdbId Sonarr carries the series under.
  private scannedTmdbIds: Set<number> = new Set();
  private scanned4kTmdbIds: Set<number> = new Set();
  // series IDs repeat across servers, so each is keyed with its server's ID
  private scannedSeriesIds: Set<string> = new Set();
  // Season numbers keyed on tmdbId, as media.tvdbId can be null. Excludes unmonitored seasons.
  private processingTmdbIds: Map<number, Set<number>> = new Map();
  private processing4kTmdbIds: Map<number, Set<number>> = new Map();
  private failedTmdbIds: Set<number> = new Set();
  private failed4kTmdbIds: Set<number> = new Set();
  // A lookup can fail before its tmdbId is known, so failures are matched through other servers' lookups.
  private failedTvdbIds: Set<number> = new Set();
  private failed4kTvdbIds: Set<number> = new Set();
  private tmdbIdsByTvdbId: Map<number, Set<number>> = new Map();
  private didScanStandard = false;
  private didScan4k = false;
  private serverReturnedEmpty = false;
  private server4kReturnedEmpty = false;

  constructor() {
    super('Sonarr Scan', { bundleSize: 50 });
  }

  public status(): SyncStatus {
    return {
      running: this.running,
      progress: this.progress,
      total: this.items.length,
      currentServer: this.currentServer,
      servers: this.servers,
    };
  }

  public async run(): Promise<void> {
    const settings = getSettings();
    const sessionId = this.startRun();
    this.scannedTvdbIds.clear();
    this.scanned4kTvdbIds.clear();
    this.scannedTmdbIds.clear();
    this.scanned4kTmdbIds.clear();
    this.scannedSeriesIds.clear();
    this.processingTmdbIds.clear();
    this.processing4kTmdbIds.clear();
    this.failedTmdbIds.clear();
    this.failed4kTmdbIds.clear();
    this.failedTvdbIds.clear();
    this.failed4kTvdbIds.clear();
    this.tmdbIdsByTvdbId.clear();
    this.didScanStandard = false;
    this.didScan4k = false;
    this.serverReturnedEmpty = false;
    this.server4kReturnedEmpty = false;

    try {
      this.servers = uniqWith(settings.sonarr, (sonarrA, sonarrB) => {
        return (
          sonarrA.hostname === sonarrB.hostname &&
          sonarrA.port === sonarrB.port &&
          sonarrA.baseUrl === sonarrB.baseUrl
        );
      });

      for (const server of this.servers) {
        this.currentServer = server;
        if (server.syncEnabled) {
          this.log(
            `Beginning to process Sonarr server: ${server.name}`,
            'info'
          );

          this.sonarrApi = new SonarrAPI({
            apiKey: server.apiKey,
            url: SonarrAPI.buildUrl(server, '/api/v3'),
          });

          this.items = await this.sonarrApi.getSeries();

          const server4k = this.enable4kShow && server.is4k;
          if (server4k) {
            this.didScan4k = true;
          } else {
            this.didScanStandard = true;
          }

          if (this.items.length === 0) {
            if (server4k) {
              this.server4kReturnedEmpty = true;
            } else {
              this.serverReturnedEmpty = true;
            }
            this.log(
              `Sonarr server ${server.name} returned no series. Orphan cleanup for this profile type will be skipped.`,
              'warn'
            );
          }

          await this.loop(this.processSonarrSeries.bind(this), { sessionId });
        } else {
          this.log(`Sync not enabled. Skipping Sonarr server: ${server.name}`);
        }
      }

      // Only run cleanup if all servers of this profile type have sync enabled.
      // If any server is skipped, we can't distinguish truly orphaned media from
      // media that exists on an unscanned server (e.g. separate instances for
      // anime, regional content, or different languages).
      const allStandardScanned = this.servers
        .filter((s) => !this.enable4kShow || !s.is4k)
        .every((s) => s.syncEnabled);
      const all4kScanned = this.servers
        .filter((s) => this.enable4kShow && s.is4k)
        .every((s) => s.syncEnabled);

      if (!allStandardScanned) {
        this.didScanStandard = false;
      }
      if (!all4kScanned) {
        this.didScan4k = false;
      }

      if (this.serverReturnedEmpty) {
        this.didScanStandard = false;
      }
      if (this.server4kReturnedEmpty) {
        this.didScan4k = false;
      }

      await this.resolveStatusResets((media, is4k, seasonNumber) => {
        const scanComplete = is4k ? this.didScan4k : this.didScanStandard;
        const failedToScan =
          (is4k ? this.failed4kTmdbIds : this.failedTmdbIds).has(
            media.tmdbId
          ) ||
          [...(is4k ? this.failed4kTvdbIds : this.failedTvdbIds)].some(
            (tvdbId) => this.tmdbIdsByTvdbId.get(tvdbId)?.has(media.tmdbId)
          );
        const processingIds = is4k
          ? this.processing4kTmdbIds
          : this.processingTmdbIds;

        return (
          scanComplete &&
          !failedToScan &&
          (seasonNumber === undefined
            ? !processingIds.has(media.tmdbId)
            : !processingIds.get(media.tmdbId)?.has(seasonNumber))
        );
      });

      await this.cleanupOrphanedShows();
      this.log('Sonarr scan complete', 'info');
    } catch (e) {
      this.log('Scan interrupted', 'error', { errorMessage: e.message });
    } finally {
      this.endRun(sessionId);
    }
  }

  private async processSonarrSeries(sonarrSeries: SonarrSeries) {
    const server4k = this.enable4kShow && this.currentServer.is4k;
    if (server4k) {
      this.scanned4kTvdbIds.add(sonarrSeries.tvdbId);
    } else {
      this.scannedTvdbIds.add(sonarrSeries.tvdbId);
    }
    this.scannedSeriesIds.add(`${this.currentServer.id}-${sonarrSeries.id}`);

    const mediaRepository = getRepository(Media);

    // one Sonarr series can back several TMDB entries, each with its own
    // season aliases, so every matching row is processed on its own terms
    let rows: Media[];

    try {
      rows = await mediaRepository.find({
        where: [
          { mediaType: MediaType.TV, tvdbId: sonarrSeries.tvdbId },
          // a listing sent while another row held its TVDB ID is linked only by server, series ID and slug
          {
            mediaType: MediaType.TV,
            tvdbId: IsNull(),
            // a new server can take a deleted one's ID, so the slug confirms it is the same series
            ...(server4k
              ? {
                  serviceId4k: this.currentServer.id,
                  externalServiceId4k: sonarrSeries.id,
                  externalServiceSlug4k: sonarrSeries.titleSlug,
                }
              : {
                  serviceId: this.currentServer.id,
                  externalServiceId: sonarrSeries.id,
                  externalServiceSlug: sonarrSeries.titleSlug,
                }),
          },
        ],
      });
    } catch (e) {
      (server4k ? this.failed4kTvdbIds : this.failedTvdbIds).add(
        sonarrSeries.tvdbId
      );
      this.log('Failed to process Sonarr media', 'error', {
        errorMessage: e.message,
        title: sonarrSeries.title,
      });
      return;
    }

    if (!rows.length) {
      await this.processSeriesForMedia(sonarrSeries, server4k, undefined);
      return;
    }

    for (const media of rows) {
      await this.processSeriesForMedia(sonarrSeries, server4k, media);
    }
  }

  private async processSeriesForMedia(
    sonarrSeries: SonarrSeries,
    server4k: boolean,
    media: Media | undefined
  ) {
    try {
      const processableSeasons: ProcessableSeason[] = [];
      let tvShow: TmdbTvScanDetails | TmdbTvDetails;

      if (!media || !media.tmdbId) {
        tvShow = await this.tmdb.getShowByTvdbIdForScan({
          tvdbId: sonarrSeries.tvdbId,
        });
      } else {
        tvShow = await this.tmdb.getTvShowForScan({ tvId: media.tmdbId });
      }

      const tmdbId = tvShow.id;
      this.tmdbIdsByTvdbId.set(
        sonarrSeries.tvdbId,
        (
          this.tmdbIdsByTvdbId.get(sonarrSeries.tvdbId) ?? new Set<number>()
        ).add(tmdbId)
      );
      (server4k ? this.scanned4kTmdbIds : this.scannedTmdbIds).add(tmdbId);
      const providerType = tvShow.keywords.results.some(
        (keyword: TmdbKeyword) => keyword.id === ANIME_KEYWORD_ID
      )
        ? 'anime'
        : 'tv';
      const metadataProvider = await getMetadataProvider(providerType);
      const settings = getSettings();

      // getMetadataProvider falls back to TheMovieDb when TheTVDB can't be reached
      let tvdbSeasons: boolean | null =
        settings.metadataSettings[providerType] === MetadataProviderType.TVDB
          ? null
          : false;

      if (!(metadataProvider instanceof TheMovieDb)) {
        ({ show: tvShow, tvdbSeasons } =
          await metadataProvider.getTvShowWithSeasonSource({ tvId: tmdbId }));
      }

      if (
        tvdbSeasons === null &&
        media?.seasons.some((season) => season.dispatchedSeasonNumber != null)
      ) {
        throw new Error(
          'No TheTVDB season numbering for a show with a season mapping'
        );
      }

      const applyMappings = appliesSeasonMappings(
        tvdbSeasons,
        tvShow,
        sonarrSeries.tvdbId
      );

      const filteredSeasons = tvShow.seasons
        .filter(
          (sn) => settings.main.enableSpecialEpisodes || sn.season_number !== 0
        )
        .map((season) => {
          const external =
            (applyMappings
              ? media?.seasons.find(
                  (s) => s.seasonNumber === season.season_number
                )?.dispatchedSeasonNumber
              : undefined) ?? season.season_number;
          const sonarrSeason = sonarrSeries.seasons.find(
            (s) => s.seasonNumber === external
          );

          return {
            // TMDB's number, so a mapped season is never stored under Sonarr's
            seasonNumber: season.season_number,
            monitored: sonarrSeason?.monitored ?? false,
            statistics: sonarrSeason?.statistics ?? {
              episodeFileCount: 0,
              totalEpisodeCount: season.episode_count,
            },
          };
        });

      for (const season of filteredSeasons) {
        const totalAvailableEpisodes = season.statistics?.episodeFileCount ?? 0;

        processableSeasons.push({
          seasonNumber: season.seasonNumber,
          episodes: !server4k ? totalAvailableEpisodes : 0,
          episodes4k: server4k ? totalAvailableEpisodes : 0,
          totalEpisodes: season.statistics?.totalEpisodeCount ?? 0,
          processing: season.monitored && totalAvailableEpisodes === 0,
          is4kOverride: server4k,
        });
      }

      const processing = server4k
        ? this.processing4kTmdbIds
        : this.processingTmdbIds;

      for (const season of processableSeasons) {
        if (season.processing) {
          processing.set(
            tmdbId,
            (processing.get(tmdbId) ?? new Set<number>()).add(
              season.seasonNumber
            )
          );
        }
      }

      await this.processShow(tmdbId, sonarrSeries.tvdbId, processableSeasons, {
        serviceId: this.currentServer.id,
        externalServiceId: sonarrSeries.id,
        externalServiceSlug: sonarrSeries.titleSlug,
        title: sonarrSeries.title,
        is4k: server4k,
        matchedSeasons: media?.seasons,
      });
    } catch (e) {
      // scoped per row so one failure cannot skip the sibling entries
      if (media) {
        (server4k ? this.failed4kTmdbIds : this.failedTmdbIds).add(
          media.tmdbId
        );
      } else {
        (server4k ? this.failed4kTvdbIds : this.failedTvdbIds).add(
          sonarrSeries.tvdbId
        );
      }
      this.log('Failed to process Sonarr media', 'error', {
        errorMessage: e.message,
        title: sonarrSeries.title,
        tmdbId: media?.tmdbId,
      });
    }
  }

  private async existsInAnyServer(
    tvdbId: number,
    is4k: boolean
  ): Promise<boolean> {
    const servers = this.servers.filter(
      (server) =>
        server.syncEnabled && (this.enable4kShow && server.is4k) === is4k
    );

    for (const server of servers) {
      try {
        const api = new SonarrAPI({
          apiKey: server.apiKey,
          url: SonarrAPI.buildUrl(server, '/api/v3'),
        });
        const series = await api.getLibrarySeriesByTvdbId(tvdbId);

        if (series.some((show) => show.tvdbId === tvdbId)) {
          return true;
        }
      } catch (e) {
        this.log(
          `Could not confirm series ${tvdbId} against Sonarr server ${server.name}. Skipping cleanup for it.`,
          'warn',
          { errorMessage: e.message }
        );
        return true;
      }
    }

    return false;
  }

  private async existsOnServer(
    serverId: number,
    seriesId: number,
    is4k: boolean
  ): Promise<boolean> {
    // cleanup only runs once every server of the tier was scanned, so any other server is unconfirmed
    const server = this.servers.find(
      (server) =>
        server.id === serverId &&
        server.syncEnabled &&
        (this.enable4kShow && server.is4k) === is4k
    );

    if (!server) {
      return true;
    }

    try {
      const api = new SonarrAPI({
        apiKey: server.apiKey,
        url: SonarrAPI.buildUrl(server, '/api/v3'),
      });
      await api.getSeriesById(seriesId);

      return true;
    } catch (e) {
      // a connection error can mention 404 in its address, so only the wrapped response status counts
      if (e.cause?.response?.status === 404) {
        return false;
      }

      this.log(
        `Could not confirm series ${seriesId} against Sonarr server ${server.name}. Skipping cleanup for it.`,
        'warn',
        { errorMessage: e.message }
      );
      return true;
    }
  }

  private async isOrphaned(media: Media, is4k: boolean): Promise<boolean> {
    if (media.tvdbId) {
      return (
        !(is4k ? this.scanned4kTvdbIds : this.scannedTvdbIds).has(
          media.tvdbId
        ) &&
        !(is4k ? this.scanned4kTmdbIds : this.scannedTmdbIds).has(
          media.tmdbId
        ) &&
        !(await this.existsInAnyServer(media.tvdbId, is4k))
      );
    }

    // a title sent while another row held its TVDB ID is linked only by server and series ID
    const serverId = is4k ? media.serviceId4k : media.serviceId;
    const seriesId = is4k ? media.externalServiceId4k : media.externalServiceId;

    if (serverId == null || seriesId == null) {
      return false;
    }

    return (
      !this.scannedSeriesIds.has(`${serverId}-${seriesId}`) &&
      !(await this.existsOnServer(serverId, seriesId, is4k))
    );
  }

  private async cleanupOrphanedShows(): Promise<void> {
    const mediaRepository = getRepository(Media);

    if (this.didScanStandard) {
      const processingShows = await mediaRepository.find({
        where: { mediaType: MediaType.TV, status: MediaStatus.PROCESSING },
      });

      for (const processingShow of processingShows) {
        if (await this.isOrphaned(processingShow, false)) {
          // re-read after the Sonarr lookup so a status set during it, such as a blocklist, is kept
          const media = await mediaRepository.findOne({
            where: { id: processingShow.id, status: MediaStatus.PROCESSING },
            relations: { seasons: true, requests: { seasons: true } },
          });

          // a series linked during the lookup isn't the one found missing
          if (
            !media ||
            media.tvdbId !== processingShow.tvdbId ||
            media.serviceId !== processingShow.serviceId ||
            media.externalServiceId !== processingShow.externalServiceId
          ) {
            continue;
          }

          const keepTitle = this.hasFailedRequest(media, false);
          const failedSeasons = this.failedRequestSeasons(
            media.requests,
            false
          );

          if (!keepTitle) {
            media.status = MediaStatus.UNKNOWN;
          }
          for (const season of media.seasons) {
            if (
              season.status === MediaStatus.PROCESSING &&
              !failedSeasons.has(season.seasonNumber)
            ) {
              season.status = MediaStatus.UNKNOWN;
            }
          }
          await mediaRepository.save(media);

          if (!keepTitle) {
            this.log(
              `Show ${media.tmdbId} (tvdb: ${media.tvdbId}) not found in any Sonarr server. Status reset to UNKNOWN.`,
              'info'
            );
          }
          await this.declineOrphanedRequests(media, false);
        }
      }
    } else {
      this.log(
        'Skipping orphaned show cleanup: no standard Sonarr servers were scanned.',
        'info'
      );
    }

    if (this.didScan4k) {
      const processing4kShows = await mediaRepository.find({
        where: { mediaType: MediaType.TV, status4k: MediaStatus.PROCESSING },
      });

      for (const processingShow of processing4kShows) {
        if (await this.isOrphaned(processingShow, true)) {
          const media = await mediaRepository.findOne({
            where: { id: processingShow.id, status4k: MediaStatus.PROCESSING },
            relations: { seasons: true, requests: { seasons: true } },
          });

          if (
            !media ||
            media.tvdbId !== processingShow.tvdbId ||
            media.serviceId4k !== processingShow.serviceId4k ||
            media.externalServiceId4k !== processingShow.externalServiceId4k
          ) {
            continue;
          }

          const keepTitle = this.hasFailedRequest(media, true);
          const failedSeasons = this.failedRequestSeasons(media.requests, true);

          if (!keepTitle) {
            media.status4k = MediaStatus.UNKNOWN;
          }
          for (const season of media.seasons) {
            if (
              season.status4k === MediaStatus.PROCESSING &&
              !failedSeasons.has(season.seasonNumber)
            ) {
              season.status4k = MediaStatus.UNKNOWN;
            }
          }
          await mediaRepository.save(media);

          if (!keepTitle) {
            this.log(
              `Show ${media.tmdbId} (tvdb: ${media.tvdbId}) not found in any 4K Sonarr server. 4K status reset to UNKNOWN.`,
              'info'
            );
          }
          await this.declineOrphanedRequests(media, true);
        }
      }
    } else if (this.enable4kShow) {
      this.log(
        'Skipping orphaned 4K show cleanup: no 4K Sonarr servers were scanned.',
        'info'
      );
    }
  }
}

export const sonarrScanner = new SonarrScanner();
