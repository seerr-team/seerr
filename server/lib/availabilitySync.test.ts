import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import type {
  JellyfinLibraryItem,
  JellyfinLibraryItemExtended,
  JellyfinMediaSource,
} from '@server/api/jellyfin';
import JellyfinAPI from '@server/api/jellyfin';
import type { PlexMetadata } from '@server/api/plexapi';
import PlexAPI from '@server/api/plexapi';
import type { RadarrMovie } from '@server/api/servarr/radarr';
import RadarrAPI from '@server/api/servarr/radarr';
import type { SonarrSeason, SonarrSeries } from '@server/api/servarr/sonarr';
import SonarrAPI from '@server/api/servarr/sonarr';
import TheMovieDb from '@server/api/themoviedb';
import type {
  TmdbTvDetails,
  TmdbTvSeasonResult,
} from '@server/api/themoviedb/interfaces';
import {
  MediaRequestStatus,
  MediaStatus,
  MediaType,
} from '@server/constants/media';
import { MediaServerType } from '@server/constants/server';
import { getRepository } from '@server/datasource';
import Media from '@server/entity/Media';
import MediaRequest from '@server/entity/MediaRequest';
import Season from '@server/entity/Season';
import { User } from '@server/entity/User';
import availabilitySync from '@server/lib/availabilitySync';
import type { RadarrSettings, SonarrSettings } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import { setupTestDb } from '@server/test/db';

// --- Mock JellyfinAPI ---
let getSystemInfoImpl: () => Promise<Record<string, unknown>> = async () => ({
  ServerName: 'Test',
});
let getItemDataImpl: (
  id: string
) => Promise<JellyfinLibraryItemExtended | undefined> = async () => undefined;
let getSeasonsImpl: (
  seriesID: string
) => Promise<JellyfinLibraryItem[]> = async () => [];
let getEpisodesImpl: (
  seriesID: string,
  seasonID: string,
  options?: { includeMediaInfo?: boolean }
) => Promise<JellyfinLibraryItem[]> = async () => [];

Object.defineProperty(JellyfinAPI.prototype, 'getSystemInfo', {
  get() {
    return async () => getSystemInfoImpl();
  },
  set() {},
  configurable: true,
});

Object.defineProperty(JellyfinAPI.prototype, 'getItemData', {
  get() {
    return async (id: string) => getItemDataImpl(id);
  },
  set() {},
  configurable: true,
});

Object.defineProperty(JellyfinAPI.prototype, 'getSeasons', {
  get() {
    return async (seriesID: string) => getSeasonsImpl(seriesID);
  },
  set() {},
  configurable: true,
});

Object.defineProperty(JellyfinAPI.prototype, 'getEpisodes', {
  get() {
    return async (
      seriesID: string,
      seasonID: string,
      options?: { includeMediaInfo?: boolean }
    ) => getEpisodesImpl(seriesID, seasonID, options);
  },
  set() {},
  configurable: true,
});

Object.defineProperty(JellyfinAPI.prototype, 'setUserId', {
  get() {
    return () => {};
  },
  set() {},
  configurable: true,
});

// --- Mock PlexAPI ---
function plexNotFoundError(): Error & { response: { status: number } } {
  return Object.assign(new Error('Request failed with status code 404'), {
    response: { status: 404 },
    isAxiosError: true,
    toJSON: () => ({}),
    name: 'AxiosError',
  });
}

function rethrowPlexTestError(error: unknown): never {
  if (error instanceof Error && error.message === '404') {
    throw plexNotFoundError();
  }
  throw error;
}

let getMetadataImpl: (
  key: string,
  options?: { includeChildren?: boolean }
) => Promise<PlexMetadata> = async () => {
  throw plexNotFoundError();
};
let getChildrenMetadataImpl: (
  key: string
) => Promise<PlexMetadata[]> = async () => [];

Object.defineProperty(PlexAPI.prototype, 'getMetadata', {
  get() {
    return async (key: string, options?: { includeChildren?: boolean }) => {
      try {
        return await getMetadataImpl(key, options);
      } catch (error) {
        rethrowPlexTestError(error);
      }
    };
  },
  set() {},
  configurable: true,
});

Object.defineProperty(PlexAPI.prototype, 'getChildrenMetadata', {
  get() {
    return async (key: string) => {
      try {
        return await getChildrenMetadataImpl(key);
      } catch (error) {
        rethrowPlexTestError(error);
      }
    };
  },
  set() {},
  configurable: true,
});

// --- Mock SonarrAPI ---
let getSeriesByIdImpl: (id: number) => Promise<SonarrSeries> = async () => {
  throw new Error('404');
};

Object.defineProperty(SonarrAPI.prototype, 'getSeriesById', {
  get() {
    return async (id: number) => getSeriesByIdImpl(id);
  },
  set() {},
  configurable: true,
});

// --- Mock RadarrAPI ---
let getMovieImpl: (id: number) => Promise<RadarrMovie> = async () => {
  throw new Error('404');
};

Object.defineProperty(RadarrAPI.prototype, 'getMovie', {
  get() {
    return async ({ id }: { id: number }) => getMovieImpl(id);
  },
  set() {},
  configurable: true,
});

// --- Mock TheMovieDb ---
let getTvShowImpl: (args: {
  tvId: number;
  language?: string;
}) => Promise<TmdbTvDetails> = async () => fakeTmdbShow(1);
let getShowByTvdbIdImpl: (args: {
  tvdbId: number;
  language?: string;
}) => Promise<TmdbTvDetails> = async () => fakeTmdbShow(1);

Object.defineProperty(TheMovieDb.prototype, 'getTvShowForScan', {
  get() {
    return async (args: { tvId: number; language?: string }) =>
      getTvShowImpl(args);
  },
  set() {},
  configurable: true,
});

Object.defineProperty(TheMovieDb.prototype, 'getShowByTvdbIdForScan', {
  get() {
    return async (args: { tvdbId: number; language?: string }) =>
      getShowByTvdbIdImpl(args);
  },
  set() {},
  configurable: true,
});

// getTvShowForScan is assigned in the constructor, so the prototype stub misses
// the instance availabilitySync built when it was first imported
Object.defineProperty(availabilitySync.tmdb, 'getTvShowForScan', {
  value: async (args: { tvId: number; language?: string }) =>
    getTvShowImpl(args),
  configurable: true,
});

// --- Helpers ---

function fakeTmdbShow(
  tmdbId: number,
  seasons: TmdbTvSeasonResult[] = [
    {
      id: 1,
      air_date: '2024-01-01',
      episode_count: 10,
      name: 'Season 1',
      overview: '',
      season_number: 1,
    },
  ]
): TmdbTvDetails {
  return {
    id: tmdbId,
    content_ratings: { results: [] },
    created_by: [],
    episode_run_time: [],
    first_air_date: '2024-01-01',
    genres: [],
    homepage: '',
    in_production: false,
    languages: ['en'],
    last_air_date: '2024-01-01',
    name: 'Test Show',
    networks: [],
    number_of_episodes: 10,
    number_of_seasons: seasons.length,
    origin_country: ['US'],
    original_language: 'en',
    original_name: 'Test Show',
    overview: '',
    popularity: 0,
    production_companies: [],
    production_countries: [],
    spoken_languages: [],
    seasons,
    status: 'Ended',
    type: 'Scripted',
    vote_average: 0,
    vote_count: 0,
    aggregate_credits: { cast: [] },
    credits: { crew: [] },
    external_ids: {},
    keywords: { results: [] },
    videos: { results: [] },
  };
}

setupTestDb();

function configureSonarr(overrides: Partial<SonarrSettings>[] = [{}]): void {
  const settings = getSettings();
  settings.sonarr = overrides.map((o, i) => ({
    id: i,
    name: `Sonarr ${i}`,
    hostname: 'localhost',
    port: 8989,
    apiKey: 'test-key',
    baseUrl: '',
    useSsl: false,
    activeProfileId: 1,
    activeDirectory: '/tv',
    activeLanguageProfileId: 1,
    activeAnimeProfileId: undefined,
    activeAnimeDirectory: '',
    activeAnimeLanguageProfileId: undefined,
    animeTags: [],
    is4k: false,
    enableSeasonFolders: true,
    tags: [],
    isDefault: i === 0,
    syncEnabled: true,
    preventSearch: false,
    externalUrl: '',
    ...o,
  })) as SonarrSettings[];
  settings.radarr = [];
}

function configureRadarr(overrides: Partial<RadarrSettings>[] = [{}]): void {
  const settings = getSettings();
  settings.radarr = overrides.map((o, i) => ({
    id: i,
    name: `Radarr ${i}`,
    hostname: 'localhost',
    port: 7878,
    apiKey: 'test-key',
    baseUrl: '',
    useSsl: false,
    activeProfileId: 1,
    activeProfileName: 'Default',
    activeDirectory: '/movies',
    minimumAvailability: 'released',
    tags: [],
    is4k: false,
    isDefault: i === 0,
    syncEnabled: true,
    preventSearch: false,
    tagRequests: false,
    overrideRule: [],
    externalUrl: '',
    ...o,
  })) as RadarrSettings[];
  settings.sonarr = [];
}

function configureJellyfin(): void {
  const settings = getSettings();
  settings.main.mediaServerType = MediaServerType.JELLYFIN;
  settings.jellyfin = {
    ...settings.jellyfin,
    apiKey: 'test-api-key',
  };
}

function configurePlex(): void {
  const settings = getSettings();
  settings.main.mediaServerType = MediaServerType.PLEX;
}

// --- Jellyfin helpers ---
function fakeJellyfinSeason(
  seasonNumber: number,
  id?: string
): JellyfinLibraryItem {
  return {
    Name: `Season ${seasonNumber}`,
    Id: id ?? `jellyfin-season-${seasonNumber}-id`,
    IndexNumber: seasonNumber,
    Type: 'Season' as const,
    HasSubtitles: false,
    LocationType: 'FileSystem' as const,
    MediaType: 'Video',
  };
}

function fakeJellyfinEpisodes(count: number): JellyfinLibraryItem[] {
  return Array.from({ length: count }, (_, i) => ({
    Name: `Episode ${i + 1}`,
    Id: `ep-${i}`,
    IndexNumber: i + 1,
    Type: 'Episode' as const,
    HasSubtitles: false,
    LocationType: 'FileSystem' as const,
    MediaType: 'Video',
  }));
}

function fakeJellyfinShow(
  id: string,
  tmdbId: string
): JellyfinLibraryItemExtended {
  return {
    Name: 'Test Show',
    Id: id,
    Type: 'Series',
    HasSubtitles: false,
    LocationType: 'FileSystem',
    MediaType: 'Video',
    ProviderIds: { Tmdb: tmdbId },
  };
}

function fakeJellyfinMovie(
  id: string,
  tmdbId: string,
  mediaSources?: JellyfinMediaSource[]
): JellyfinLibraryItemExtended {
  return {
    Name: 'Test Movie',
    Id: id,
    Type: 'Movie',
    HasSubtitles: false,
    LocationType: 'FileSystem',
    MediaType: 'Video',
    ProviderIds: { Tmdb: tmdbId },
    MediaSources: mediaSources,
  };
}

// --- Plex helpers ---
function fakePlexSeason(seasonNumber: number, ratingKey: string): PlexMetadata {
  return {
    ratingKey,
    guid: `plex://season/${ratingKey}`,
    type: 'season',
    title: `Season ${seasonNumber}`,
    Guid: [],
    index: seasonNumber,
    leafCount: 0,
    viewedLeafCount: 0,
    addedAt: 0,
    updatedAt: 0,
    Media: [],
  };
}

function fakePlexEpisodes(count: number): PlexMetadata[] {
  return Array.from({ length: count }, (_, i) => ({
    ratingKey: `ep-${i}`,
    guid: `plex://episode/ep-${i}`,
    type: 'movie' as const,
    title: `Episode ${i + 1}`,
    Guid: [],
    index: i + 1,
    leafCount: 0,
    viewedLeafCount: 0,
    addedAt: 0,
    updatedAt: 0,
    Media: [
      {
        id: i,
        duration: 2400,
        bitrate: 4000,
        width: 1920,
        height: 1080,
        aspectRatio: 1.78,
        audioChannels: 2,
        audioCodec: 'aac',
        videoCodec: 'h264',
        videoResolution: '1080',
        container: 'mkv',
        videoFrameRate: '24p',
        videoProfile: 'high',
      },
    ],
  }));
}

function fakePlex4kEpisodes(count: number): PlexMetadata[] {
  return Array.from({ length: count }, (_, i) => ({
    ratingKey: `ep4k-${i}`,
    guid: `plex://episode/ep4k-${i}`,
    type: 'movie' as const,
    title: `Episode ${i + 1}`,
    Guid: [],
    index: i + 1,
    leafCount: 0,
    viewedLeafCount: 0,
    addedAt: 0,
    updatedAt: 0,
    Media: [
      {
        id: i,
        duration: 2400,
        bitrate: 20000,
        width: 3840,
        height: 2160,
        aspectRatio: 1.78,
        audioChannels: 6,
        audioCodec: 'eac3',
        videoCodec: 'hevc',
        videoResolution: '4k',
        container: 'mkv',
        videoFrameRate: '24p',
        videoProfile: 'main 10',
      },
    ],
  }));
}

function fakePlexShow(ratingKey: string): PlexMetadata {
  return {
    ratingKey,
    guid: `plex://show/${ratingKey}`,
    type: 'show',
    title: 'Test Show',
    Guid: [],
    index: 1,
    leafCount: 0,
    viewedLeafCount: 0,
    addedAt: 0,
    updatedAt: 0,
    Media: [],
  };
}

function fakePlexMovie(
  ratingKey: string,
  media: PlexMetadata['Media']
): PlexMetadata {
  return {
    ratingKey,
    guid: `plex://movie/${ratingKey}`,
    type: 'movie',
    title: 'Test Movie',
    Guid: [],
    index: 1,
    leafCount: 0,
    viewedLeafCount: 0,
    addedAt: 0,
    updatedAt: 0,
    Media: media,
  };
}

function fakePlexMedia(
  file: string,
  width: number,
  videoResolution: string
): PlexMetadata['Media'][number] {
  return {
    id: width,
    duration: 2400,
    bitrate: 4000,
    width,
    height: width >= 2000 ? 2160 : 1080,
    aspectRatio: 1.78,
    audioChannels: 2,
    audioCodec: 'aac',
    videoCodec: 'h264',
    videoResolution,
    container: 'mkv',
    videoFrameRate: '24p',
    videoProfile: 'high',
    Part: [{ file }],
  };
}

function fakeJellyfinMediaSource(
  path: string,
  width: number
): JellyfinMediaSource {
  return {
    Protocol: 'File',
    Id: `${path}-${width}`,
    Path: path,
    Type: 'Default',
    VideoType: 'VideoFile',
    MediaStreams: [
      {
        Codec: 'h264',
        Type: 'Video',
        Width: width,
        Height: width >= 2000 ? 2160 : 1080,
        DisplayTitle: `${width}p`,
      },
    ],
  };
}

// --- Sonarr helpers ---
function fakeSonarrSeasons(
  totalSeasons: number,
  seasonsWithFiles: Record<number, number>
): SonarrSeason[] {
  return Array.from({ length: totalSeasons }, (_, i) => ({
    seasonNumber: i + 1,
    monitored: true,
    statistics: {
      episodeFileCount: seasonsWithFiles[i + 1] ?? 0,
      totalEpisodeCount: 10,
      episodeCount: 10,
      percentOfEpisodes: seasonsWithFiles[i + 1] ? 100 : 0,
      sizeOnDisk: seasonsWithFiles[i + 1] ? 7516192768 : 0,
      previousAiring: undefined,
    },
  }));
}

describe('AvailabilitySync', () => {
  beforeEach(async () => {
    getSystemInfoImpl = async () => ({ ServerName: 'Test' });
    getItemDataImpl = async () => undefined;
    getSeasonsImpl = async () => [];
    getEpisodesImpl = async () => [];
    getMetadataImpl = async () => {
      throw new Error('404');
    };
    getChildrenMetadataImpl = async () => [];
    getSeriesByIdImpl = async () => {
      throw new Error('404');
    };
    getMovieImpl = async () => {
      throw new Error('404');
    };
    getTvShowImpl = async ({ tvId }) =>
      fakeTmdbShow(
        tvId,
        Array.from({ length: 4 }, (_, i) => ({
          id: i + 1,
          air_date: '2024-01-01',
          episode_count: 10,
          name: `Season ${i + 1}`,
          overview: '',
          season_number: i + 1,
        }))
      );
    getShowByTvdbIdImpl = async ({ tvdbId }) =>
      fakeTmdbShow(
        tvdbId,
        Array.from({ length: 4 }, (_, i) => ({
          id: i + 1,
          air_date: '2024-01-01',
          episode_count: 10,
          name: `Season ${i + 1}`,
          overview: '',
          season_number: i + 1,
        }))
      );
    getSettings().main.ignoredPathPatterns = [];

    const userRepository = getRepository(User);
    const existingAdmin = await userRepository.findOne({ where: { id: 1 } });
    if (!existingAdmin) {
      const admin = new User();
      admin.id = 1;
      admin.plexToken = 'test-plex-token';
      admin.jellyfinUserId = 'admin-user-id';
      admin.jellyfinDeviceId = 'admin-device-id';
      admin.email = 'admin@test.com';
      admin.permissions = 2;
      admin.username = 'admin';
      await userRepository.save(admin);
    }
  });

  describe('TV season availability - Jellyfin', () => {
    it('should mark deleted seasons as DELETED when only some seasons exist in Jellyfin and Sonarr', async () => {
      configureJellyfin();
      configureSonarr([{ syncEnabled: true }]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 1408;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.jellyfinMediaId = 'jellyfin-house-id';
      media.externalServiceId = 100;
      media.seasons = [];

      for (let i = 1; i <= 8; i++) {
        media.seasons.push(
          new Season({
            seasonNumber: i,
            status: MediaStatus.AVAILABLE,
            status4k: MediaStatus.UNKNOWN,
          })
        );
      }

      await mediaRepository.save(media);

      getItemDataImpl = async (id: string) => {
        if (id === 'jellyfin-house-id') {
          return fakeJellyfinShow('jellyfin-house-id', '1408');
        }
        return undefined;
      };

      getSeasonsImpl = async (seriesID: string) => {
        if (seriesID === 'jellyfin-house-id') {
          return [fakeJellyfinSeason(6)];
        }
        return [];
      };

      getEpisodesImpl = async (_seriesID: string, seasonID: string) => {
        if (seasonID === 'jellyfin-season-6-id') {
          return fakeJellyfinEpisodes(10);
        }
        return [];
      };

      getSeriesByIdImpl = async (id: number) => {
        if (id === 100) {
          return {
            tvdbId: 73255,
            id: 100,
            title: 'House',
            titleSlug: 'house',
            monitored: true,
            statistics: {
              episodeFileCount: 21,
              totalEpisodeCount: 10,
              episodeCount: 10,
              percentOfEpisodes: 100,
              sizeOnDisk: 0,
              seasonCount: 8,
            },
            seasons: fakeSonarrSeasons(8, { 6: 10 }),
          } as unknown as SonarrSeries;
        }
        throw new Error('404');
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 1408 },
        relations: ['seasons'],
      });

      const s6 = updated.seasons.find((s) => s.seasonNumber === 6);
      assert.strictEqual(
        s6?.status,
        MediaStatus.AVAILABLE,
        'Season 6 should remain AVAILABLE'
      );

      for (const season of updated.seasons) {
        if (season.seasonNumber !== 6) {
          assert.strictEqual(
            season.status,
            MediaStatus.DELETED,
            `Season ${season.seasonNumber} should be DELETED but was ${season.status}`
          );
        }
      }

      assert.strictEqual(
        updated.status,
        MediaStatus.PARTIALLY_AVAILABLE,
        'Show should be PARTIALLY_AVAILABLE after season removal'
      );
    });

    it('should still mark deleted seasons when externalServiceId is null (no Sonarr link)', async () => {
      configureJellyfin();
      configureSonarr([{ syncEnabled: true }]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 1409;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.jellyfinMediaId = 'jellyfin-house2-id';
      media.externalServiceId = undefined as unknown as number;
      media.seasons = [];

      for (let i = 1; i <= 8; i++) {
        media.seasons.push(
          new Season({
            seasonNumber: i,
            status: MediaStatus.AVAILABLE,
            status4k: MediaStatus.UNKNOWN,
          })
        );
      }

      await mediaRepository.save(media);

      getItemDataImpl = async (id: string) => {
        if (id === 'jellyfin-house2-id') {
          return fakeJellyfinShow('jellyfin-house2-id', '1409');
        }
        return undefined;
      };

      getSeasonsImpl = async (seriesID: string) => {
        if (seriesID === 'jellyfin-house2-id') {
          return [fakeJellyfinSeason(6, 'jellyfin-house2-s6-id')];
        }
        return [];
      };

      getEpisodesImpl = async (_seriesID: string, seasonID: string) => {
        if (seasonID === 'jellyfin-house2-s6-id') {
          return fakeJellyfinEpisodes(21);
        }
        return [];
      };

      getSeriesByIdImpl = async () => {
        throw new Error('404');
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 1409 },
        relations: ['seasons'],
      });

      const s6 = updated.seasons.find((s) => s.seasonNumber === 6);
      assert.strictEqual(
        s6?.status,
        MediaStatus.AVAILABLE,
        'Season 6 should remain AVAILABLE'
      );

      for (const season of updated.seasons) {
        if (season.seasonNumber !== 6) {
          assert.strictEqual(
            season.status,
            MediaStatus.DELETED,
            `Season ${season.seasonNumber} should be DELETED but was ${season.status}`
          );
        }
      }

      assert.strictEqual(
        updated.status,
        MediaStatus.PARTIALLY_AVAILABLE,
        'Show should be PARTIALLY_AVAILABLE after season removal'
      );
    });

    it('should mark deleted seasons even when Jellyfin returns empty season metadata entries (real-world behavior)', async () => {
      configureJellyfin();
      configureSonarr([{ syncEnabled: true }]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 1410;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.jellyfinMediaId = 'jellyfin-house3-id';
      media.externalServiceId = 101;
      media.seasons = [];

      for (let i = 1; i <= 8; i++) {
        media.seasons.push(
          new Season({
            seasonNumber: i,
            status: MediaStatus.AVAILABLE,
            status4k: MediaStatus.UNKNOWN,
          })
        );
      }

      await mediaRepository.save(media);

      getItemDataImpl = async (id: string) => {
        if (id === 'jellyfin-house3-id') {
          return fakeJellyfinShow('jellyfin-house3-id', '1410');
        }
        return undefined;
      };

      // MOCK REAL BEHAVIOR: Jellyfin returns ALL 8 season metadata entries
      // even though only season 6 has actual episode files.
      getSeasonsImpl = async (seriesID: string) => {
        if (seriesID === 'jellyfin-house3-id') {
          return Array.from({ length: 8 }, (_, i) =>
            fakeJellyfinSeason(i + 1, `jellyfin-house3-s${i + 1}-id`)
          );
        }
        return [];
      };

      // Only season 6 has actual episodes
      getEpisodesImpl = async (_seriesID: string, seasonID: string) => {
        if (seasonID === 'jellyfin-house3-s6-id') {
          return fakeJellyfinEpisodes(21);
        }
        return [];
      };

      getSeriesByIdImpl = async (id: number) => {
        if (id === 101) {
          return {
            tvdbId: 73255,
            id: 101,
            title: 'House',
            titleSlug: 'house',
            monitored: true,
            statistics: {
              episodeFileCount: 21,
              totalEpisodeCount: 177,
              episodeCount: 177,
              percentOfEpisodes: 11.86,
              sizeOnDisk: 0,
              seasonCount: 8,
            },
            seasons: fakeSonarrSeasons(8, { 6: 21 }),
          } as unknown as SonarrSeries;
        }
        throw new Error('404');
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 1410 },
        relations: ['seasons'],
      });

      const s6 = updated.seasons.find((s) => s.seasonNumber === 6);
      assert.strictEqual(
        s6?.status,
        MediaStatus.AVAILABLE,
        'Season 6 should remain AVAILABLE'
      );

      for (const season of updated.seasons) {
        if (season.seasonNumber !== 6) {
          assert.strictEqual(
            season.status,
            MediaStatus.DELETED,
            `Season ${season.seasonNumber} should be DELETED but was ${season.status}`
          );
        }
      }

      assert.strictEqual(
        updated.status,
        MediaStatus.PARTIALLY_AVAILABLE,
        'Show should be PARTIALLY_AVAILABLE after season removal'
      );
    });

    it('should assume season exists when getEpisodes fails (safe fallback)', async () => {
      configureJellyfin();
      configureSonarr([{ syncEnabled: true }]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 1411;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.jellyfinMediaId = 'jellyfin-house4-id';
      media.externalServiceId = 102;
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.UNKNOWN,
        }),
      ];

      await mediaRepository.save(media);

      getItemDataImpl = async (id: string) => {
        if (id === 'jellyfin-house4-id') {
          return fakeJellyfinShow('jellyfin-house4-id', '1411');
        }
        return undefined;
      };

      getSeasonsImpl = async (seriesID: string) => {
        if (seriesID === 'jellyfin-house4-id') {
          return [fakeJellyfinSeason(1, 'jellyfin-house4-s1-id')];
        }
        return [];
      };

      getEpisodesImpl = async () => {
        throw new Error('Connection refused');
      };

      getSeriesByIdImpl = async (id: number) => {
        if (id === 102) {
          return {
            tvdbId: 99999,
            id: 102,
            title: 'House 4',
            titleSlug: 'house-4',
            monitored: true,
            statistics: {
              episodeFileCount: 10,
              totalEpisodeCount: 10,
              episodeCount: 10,
              percentOfEpisodes: 100,
              sizeOnDisk: 0,
              seasonCount: 1,
            },
            seasons: fakeSonarrSeasons(1, { 1: 10 }),
          } as unknown as SonarrSeries;
        }
        throw new Error('404');
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 1411 },
        relations: ['seasons'],
      });

      assert.strictEqual(
        updated.seasons[0].status,
        MediaStatus.AVAILABLE,
        'Season should remain AVAILABLE when getEpisodes fails'
      );
      assert.strictEqual(
        updated.status,
        MediaStatus.AVAILABLE,
        'Show should remain AVAILABLE when getEpisodes fails'
      );
    });

    it('should mark show as PARTIALLY_AVAILABLE when some seasons are available and some are unknown', async () => {
      configureJellyfin();
      configureSonarr([{ syncEnabled: true }]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 1412;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.jellyfinMediaId = 'jellyfin-partial-id';
      media.externalServiceId = 103;
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.UNKNOWN,
        }),
        new Season({
          seasonNumber: 2,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.UNKNOWN,
        }),
        new Season({
          seasonNumber: 3,
          status: MediaStatus.UNKNOWN,
          status4k: MediaStatus.UNKNOWN,
        }),
        new Season({
          seasonNumber: 4,
          status: MediaStatus.UNKNOWN,
          status4k: MediaStatus.UNKNOWN,
        }),
      ];

      await mediaRepository.save(media);

      getItemDataImpl = async (id: string) => {
        if (id === 'jellyfin-partial-id') {
          return fakeJellyfinShow('jellyfin-partial-id', '1412');
        }
        return undefined;
      };

      getSeasonsImpl = async (seriesID: string) => {
        if (seriesID === 'jellyfin-partial-id') {
          return [
            fakeJellyfinSeason(1, 'jellyfin-partial-s1-id'),
            fakeJellyfinSeason(2, 'jellyfin-partial-s2-id'),
          ];
        }
        return [];
      };

      getEpisodesImpl = async (_seriesID: string, seasonID: string) => {
        if (seasonID === 'jellyfin-partial-s1-id') {
          return fakeJellyfinEpisodes(10);
        }
        if (seasonID === 'jellyfin-partial-s2-id') {
          return fakeJellyfinEpisodes(10);
        }
        return [];
      };

      getSeriesByIdImpl = async (id: number) => {
        if (id === 103) {
          return {
            tvdbId: 99997,
            id: 103,
            title: 'Partial Show',
            titleSlug: 'partial-show',
            monitored: true,
            statistics: {
              episodeFileCount: 20,
              totalEpisodeCount: 40,
              episodeCount: 40,
              percentOfEpisodes: 50,
              sizeOnDisk: 0,
              seasonCount: 4,
            },
            seasons: fakeSonarrSeasons(4, { 1: 10, 2: 10 }),
          } as unknown as SonarrSeries;
        }
        throw new Error('404');
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 1412 },
        relations: ['seasons'],
      });

      assert.strictEqual(
        updated.status,
        MediaStatus.PARTIALLY_AVAILABLE,
        'Show should be PARTIALLY_AVAILABLE when some seasons are available and some are unknown'
      );
    });

    it('should not probe or clear retained Plex rating keys during a Jellyfin sync', async () => {
      configureJellyfin();
      configureSonarr([{ syncEnabled: true }]);

      const mediaRepository = getRepository(Media);
      const media = new Media();
      media.tmdbId = 1413;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.jellyfinMediaId = 'jellyfin-retain-plex-id';
      media.ratingKey = 'retained-plex-rk';
      media.plexRatingKeys = ['retained-plex-rk'];
      media.externalServiceId = 413;
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.UNKNOWN,
        }),
      ];
      await mediaRepository.save(media);

      let plexMetadataCalls = 0;
      getMetadataImpl = async () => {
        plexMetadataCalls += 1;
        throw new Error('404');
      };

      getItemDataImpl = async (id: string) => {
        if (id === 'jellyfin-retain-plex-id') {
          return fakeJellyfinShow('jellyfin-retain-plex-id', '1413');
        }
        return undefined;
      };

      getSeasonsImpl = async (seriesID: string) => {
        if (seriesID === 'jellyfin-retain-plex-id') {
          return [fakeJellyfinSeason(1, 'jellyfin-retain-plex-s1-id')];
        }
        return [];
      };

      getEpisodesImpl = async (_seriesID: string, seasonID: string) => {
        if (seasonID === 'jellyfin-retain-plex-s1-id') {
          return fakeJellyfinEpisodes(10);
        }
        return [];
      };

      getSeriesByIdImpl = async (id: number) => {
        if (id === 413) {
          return {
            tvdbId: 1413,
            id: 413,
            title: 'Retained Plex Keys',
            titleSlug: 'retained-plex-keys',
            monitored: true,
            statistics: {
              episodeFileCount: 10,
              totalEpisodeCount: 10,
              episodeCount: 10,
              percentOfEpisodes: 100,
              sizeOnDisk: 0,
              seasonCount: 1,
            },
            seasons: fakeSonarrSeasons(1, { 1: 10 }),
          } as unknown as SonarrSeries;
        }
        throw new Error('404');
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 1413 },
        relations: ['seasons'],
      });

      assert.strictEqual(
        plexMetadataCalls,
        0,
        'Jellyfin sync must not probe Plex for retained rating keys'
      );
      assert.deepStrictEqual(updated.plexRatingKeys, ['retained-plex-rk']);
      assert.strictEqual(updated.ratingKey, 'retained-plex-rk');
      assert.strictEqual(updated.status, MediaStatus.AVAILABLE);
      assert.strictEqual(updated.seasons[0].status, MediaStatus.AVAILABLE);
    });
  });

  describe('TV season availability - Plex', () => {
    it('should mark deleted seasons when Plex returns empty season metadata entries', async () => {
      configurePlex();
      configureSonarr([{ syncEnabled: true }]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 2000;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.ratingKey = 'plex-house-rk';
      media.externalServiceId = 200;
      media.seasons = [];

      for (let i = 1; i <= 8; i++) {
        media.seasons.push(
          new Season({
            seasonNumber: i,
            status: MediaStatus.AVAILABLE,
            status4k: MediaStatus.UNKNOWN,
          })
        );
      }

      await mediaRepository.save(media);

      getMetadataImpl = async (key: string) => {
        if (key === 'plex-house-rk') {
          return fakePlexShow('plex-house-rk');
        }
        throw new Error('404');
      };

      // Plex returns ALL 8 season metadata entries,
      // but only season 6 has episode files
      getChildrenMetadataImpl = async (key: string) => {
        if (key === 'plex-house-rk') {
          return Array.from({ length: 8 }, (_, i) =>
            fakePlexSeason(i + 1, `plex-house-s${i + 1}-rk`)
          );
        }
        if (key === 'plex-house-s6-rk') {
          return fakePlexEpisodes(21);
        }
        return undefined as unknown as PlexMetadata[];
      };

      // Sonarr: only season 6 has files
      getSeriesByIdImpl = async (id: number) => {
        if (id === 200) {
          return {
            tvdbId: 73255,
            id: 200,
            title: 'House',
            titleSlug: 'house',
            monitored: true,
            statistics: {
              episodeFileCount: 21,
              totalEpisodeCount: 177,
              episodeCount: 177,
              percentOfEpisodes: 11.86,
              sizeOnDisk: 0,
              seasonCount: 8,
            },
            seasons: fakeSonarrSeasons(8, { 6: 21 }),
          } as unknown as SonarrSeries;
        }
        throw new Error('404');
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 2000 },
        relations: ['seasons'],
      });

      const s6 = updated.seasons.find((s) => s.seasonNumber === 6);
      assert.strictEqual(
        s6?.status,
        MediaStatus.AVAILABLE,
        'Season 6 should remain AVAILABLE'
      );

      for (const season of updated.seasons) {
        if (season.seasonNumber !== 6) {
          assert.strictEqual(
            season.status,
            MediaStatus.DELETED,
            `Season ${season.seasonNumber} should be DELETED but was ${season.status}`
          );
        }
      }

      assert.strictEqual(
        updated.status,
        MediaStatus.PARTIALLY_AVAILABLE,
        'Show should be PARTIALLY_AVAILABLE after season removal'
      );
    });

    it('should mark a deleted show as DELETED when a second standard Sonarr instance has a colliding externalServiceId', async () => {
      configurePlex();
      configureSonarr([{ syncEnabled: true }, { syncEnabled: true }]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 3000;
      media.tvdbId = 73255;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.ratingKey = 'gone-from-plex-rk';
      media.externalServiceId = 200;
      media.serviceId = 0;
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.UNKNOWN,
        }),
        new Season({
          seasonNumber: 2,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.UNKNOWN,
        }),
      ];

      await mediaRepository.save(media);

      // Probed once per standard instance with the same id (200): origin 404s
      // (deleted); the other instance has a different series at 200.
      let sonarrCall = 0;
      getSeriesByIdImpl = async (id: number) => {
        if (id !== 200) {
          throw new Error('404');
        }
        sonarrCall += 1;
        if (sonarrCall === 1) {
          throw new Error('404');
        }
        return {
          tvdbId: 999999,
          id: 200,
          title: 'Unrelated Colliding Series',
          titleSlug: 'unrelated-colliding-series',
          monitored: true,
          statistics: {
            episodeFileCount: 12,
            totalEpisodeCount: 12,
            episodeCount: 12,
            percentOfEpisodes: 100,
            sizeOnDisk: 0,
            seasonCount: 1,
          },
          seasons: fakeSonarrSeasons(1, { 1: 12 }),
        } as unknown as SonarrSeries;
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 3000 },
        relations: ['seasons'],
      });

      for (const season of updated.seasons) {
        assert.strictEqual(
          season.status,
          MediaStatus.DELETED,
          `Season ${season.seasonNumber} should be DELETED (collision must not keep it available) but was ${season.status}`
        );
      }

      assert.strictEqual(
        updated.status,
        MediaStatus.DELETED,
        'Show deleted from its origin instance and Plex must not be kept alive by a colliding externalServiceId on another standard instance'
      );
    });

    it('should assume season exists when getChildrenMetadata fails for episodes (safe fallback)', async () => {
      configurePlex();
      configureSonarr([{ syncEnabled: true }]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 2001;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.ratingKey = 'plex-house2-rk';
      media.externalServiceId = 201;
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.UNKNOWN,
        }),
      ];

      await mediaRepository.save(media);

      getMetadataImpl = async (key: string) => {
        if (key === 'plex-house2-rk') {
          return fakePlexShow('plex-house2-rk');
        }
        throw new Error('404');
      };

      getChildrenMetadataImpl = async (key: string) => {
        if (key === 'plex-house2-rk') {
          return [fakePlexSeason(1, 'plex-house2-s1-rk')];
        }
        throw new Error('Connection refused');
      };

      getSeriesByIdImpl = async (id: number) => {
        if (id === 201) {
          return {
            tvdbId: 99999,
            id: 201,
            title: 'House 2',
            titleSlug: 'house-2',
            monitored: true,
            statistics: {
              episodeFileCount: 10,
              totalEpisodeCount: 10,
              episodeCount: 10,
              percentOfEpisodes: 100,
              sizeOnDisk: 0,
              seasonCount: 1,
            },
            seasons: fakeSonarrSeasons(1, { 1: 10 }),
          } as unknown as SonarrSeries;
        }
        throw new Error('404');
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 2001 },
        relations: ['seasons'],
      });

      assert.strictEqual(
        updated.seasons[0].status,
        MediaStatus.AVAILABLE,
        'Season should remain AVAILABLE when getChildrenMetadata fails'
      );
      assert.strictEqual(
        updated.status,
        MediaStatus.AVAILABLE,
        'Show should remain AVAILABLE when getChildrenMetadata fails'
      );
    });

    it('should mark deleted seasons when only some seasons have episodes in Plex (no Sonarr link)', async () => {
      configurePlex();
      configureSonarr([{ syncEnabled: true }]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 2002;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.ratingKey = 'plex-house3-rk';
      media.externalServiceId = undefined as unknown as number;
      media.seasons = [];

      for (let i = 1; i <= 4; i++) {
        media.seasons.push(
          new Season({
            seasonNumber: i,
            status: MediaStatus.AVAILABLE,
            status4k: MediaStatus.UNKNOWN,
          })
        );
      }

      await mediaRepository.save(media);

      getMetadataImpl = async (key: string) => {
        if (key === 'plex-house3-rk') {
          return fakePlexShow('plex-house3-rk');
        }
        throw new Error('404');
      };

      getChildrenMetadataImpl = async (key: string) => {
        if (key === 'plex-house3-rk') {
          return Array.from({ length: 4 }, (_, i) =>
            fakePlexSeason(i + 1, `plex-house3-s${i + 1}-rk`)
          );
        }
        // Only seasons 2 and 4 have episodes
        if (key === 'plex-house3-s2-rk' || key === 'plex-house3-s4-rk') {
          return fakePlexEpisodes(10);
        }
        return [];
      };

      getSeriesByIdImpl = async () => {
        throw new Error('404');
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 2002 },
        relations: ['seasons'],
      });

      const s2 = updated.seasons.find((s) => s.seasonNumber === 2);
      const s4 = updated.seasons.find((s) => s.seasonNumber === 4);
      assert.strictEqual(
        s2?.status,
        MediaStatus.AVAILABLE,
        'Season 2 should remain AVAILABLE'
      );
      assert.strictEqual(
        s4?.status,
        MediaStatus.AVAILABLE,
        'Season 4 should remain AVAILABLE'
      );

      const s1 = updated.seasons.find((s) => s.seasonNumber === 1);
      const s3 = updated.seasons.find((s) => s.seasonNumber === 3);
      assert.strictEqual(
        s1?.status,
        MediaStatus.DELETED,
        'Season 1 should be DELETED'
      );
      assert.strictEqual(
        s3?.status,
        MediaStatus.DELETED,
        'Season 3 should be DELETED'
      );

      assert.strictEqual(
        updated.status,
        MediaStatus.PARTIALLY_AVAILABLE,
        'Show should be PARTIALLY_AVAILABLE after season removal'
      );
    });

    it('should not mark seasons DELETED when a show is split across a 1080p and a 4K Plex library', async () => {
      configurePlex();
      // No Sonarr configured for this user: only Plex is the source of truth.
      const settings = getSettings();
      settings.sonarr = [];
      settings.radarr = [];

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 2010;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      // Season 1 lives in the 1080p Plex library, S2-S4 live in the 4K
      // Plex library. Simulate the 4K copy scanning last and taking
      // ratingKey; both keys must still be checked.
      media.ratingKey = 'plex-split-4k-rk';
      media.ratingKey4k = 'plex-split-4k-rk';
      media.plexRatingKeys = ['plex-split-1080p-rk', 'plex-split-4k-rk'];
      media.seasons = [];

      for (let i = 1; i <= 4; i++) {
        media.seasons.push(
          new Season({
            seasonNumber: i,
            status: MediaStatus.AVAILABLE,
            status4k: MediaStatus.UNKNOWN,
          })
        );
      }

      await mediaRepository.save(media);

      getMetadataImpl = async (key: string) => {
        if (key === 'plex-split-1080p-rk') {
          return fakePlexShow('plex-split-1080p-rk');
        }
        if (key === 'plex-split-4k-rk') {
          return fakePlexShow('plex-split-4k-rk');
        }
        throw new Error('404');
      };

      getChildrenMetadataImpl = async (key: string) => {
        if (key === 'plex-split-1080p-rk') {
          return [fakePlexSeason(1, 'plex-split-1080p-s1-rk')];
        }
        if (key === 'plex-split-4k-rk') {
          return [
            fakePlexSeason(2, 'plex-split-4k-s2-rk'),
            fakePlexSeason(3, 'plex-split-4k-s3-rk'),
            fakePlexSeason(4, 'plex-split-4k-s4-rk'),
          ];
        }
        if (key === 'plex-split-1080p-s1-rk') {
          return fakePlexEpisodes(10);
        }
        if (
          key === 'plex-split-4k-s2-rk' ||
          key === 'plex-split-4k-s3-rk' ||
          key === 'plex-split-4k-s4-rk'
        ) {
          return fakePlex4kEpisodes(10);
        }
        return [];
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 2010 },
        relations: ['seasons'],
      });

      for (const season of updated.seasons) {
        assert.notStrictEqual(
          season.status,
          MediaStatus.DELETED,
          `Season ${season.seasonNumber} should not be DELETED`
        );
        assert.strictEqual(
          season.status,
          MediaStatus.AVAILABLE,
          `Season ${season.seasonNumber} should remain AVAILABLE`
        );
      }

      assert.strictEqual(
        updated.status,
        MediaStatus.AVAILABLE,
        'Show should remain AVAILABLE'
      );
    });

    it('should still mark seasons DELETED when neither rating key contains them (legacy single-ratingKey)', async () => {
      configurePlex();
      const settings = getSettings();
      settings.sonarr = [];
      settings.radarr = [];

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 2011;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      // Only the primary rating key is set (no ratingKey4k), exercising
      // the secondary-lookup branch when the fallback has nothing to find.
      media.ratingKey = 'plex-legacy-rk';
      media.seasons = [];

      for (let i = 1; i <= 4; i++) {
        media.seasons.push(
          new Season({
            seasonNumber: i,
            status: MediaStatus.AVAILABLE,
            status4k: MediaStatus.UNKNOWN,
          })
        );
      }

      await mediaRepository.save(media);

      getMetadataImpl = async (key: string) => {
        if (key === 'plex-legacy-rk') {
          return fakePlexShow('plex-legacy-rk');
        }
        throw new Error('404');
      };

      getChildrenMetadataImpl = async (key: string) => {
        if (key === 'plex-legacy-rk') {
          return [fakePlexSeason(2, 'plex-legacy-s2-rk')];
        }
        if (key === 'plex-legacy-s2-rk') {
          return fakePlexEpisodes(10);
        }
        return [];
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 2011 },
        relations: ['seasons'],
      });

      const s2 = updated.seasons.find((s) => s.seasonNumber === 2);
      assert.strictEqual(
        s2?.status,
        MediaStatus.AVAILABLE,
        'Season 2 should remain AVAILABLE'
      );

      for (const season of updated.seasons) {
        if (season.seasonNumber !== 2) {
          assert.strictEqual(
            season.status,
            MediaStatus.DELETED,
            `Season ${season.seasonNumber} should be DELETED`
          );
        }
      }

      assert.strictEqual(
        updated.status,
        MediaStatus.PARTIALLY_AVAILABLE,
        'Show should be PARTIALLY_AVAILABLE after season removal'
      );
    });

    it('should drop a stored Plex rating key when Plex returns 404 for it', async () => {
      configurePlex();
      const settings = getSettings();
      settings.sonarr = [];
      settings.radarr = [];

      const mediaRepository = getRepository(Media);
      const media = new Media();
      media.tmdbId = 2012;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.ratingKey = 'plex-dead-rk';
      media.ratingKey4k = 'plex-dead-rk';
      media.plexRatingKeys = ['plex-dead-rk', 'plex-live-rk'];
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.UNKNOWN,
        }),
      ];
      await mediaRepository.save(media);

      getMetadataImpl = async (key: string) => {
        if (key === 'plex-live-rk') {
          return fakePlexShow('plex-live-rk');
        }
        throw new Error('404');
      };

      getChildrenMetadataImpl = async (key: string) => {
        if (key === 'plex-live-rk') {
          return [fakePlexSeason(1, 'plex-live-s1-rk')];
        }
        if (key === 'plex-live-s1-rk') {
          return fakePlexEpisodes(10);
        }
        return [];
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 2012 },
        relations: ['seasons'],
      });

      assert.deepStrictEqual(updated.plexRatingKeys?.sort(), ['plex-live-rk']);
      assert.strictEqual(updated.seasons[0].status, MediaStatus.AVAILABLE);
      assert.strictEqual(updated.ratingKey, 'plex-dead-rk');
      assert.strictEqual(updated.ratingKey4k, 'plex-dead-rk');
    });

    it('should clear deep-link keys and plexRatingKeys when the last stored key 404s', async () => {
      configurePlex();
      const settings = getSettings();
      settings.sonarr = [];
      settings.radarr = [];

      const mediaRepository = getRepository(Media);
      const media = new Media();
      media.tmdbId = 2014;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.ratingKey = 'plex-only-dead-rk';
      media.plexRatingKeys = ['plex-only-dead-rk'];
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.UNKNOWN,
        }),
      ];
      await mediaRepository.save(media);

      getMetadataImpl = async () => {
        throw new Error('404');
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 2014 },
        relations: ['seasons'],
      });

      assert.deepStrictEqual(updated.plexRatingKeys, []);
      assert.strictEqual(updated.ratingKey, null);
      assert.strictEqual(updated.seasons[0].status, MediaStatus.DELETED);
      assert.strictEqual(updated.status, MediaStatus.DELETED);
    });

    it('should keep seasons when one rating key errors even if another key lacks them', async () => {
      configurePlex();
      const settings = getSettings();
      settings.sonarr = [];
      settings.radarr = [];

      const mediaRepository = getRepository(Media);
      const media = new Media();
      media.tmdbId = 2015;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.ratingKey = 'plex-live-partial-rk';
      media.plexRatingKeys = ['plex-error-rk', 'plex-live-partial-rk'];
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.UNKNOWN,
        }),
        new Season({
          seasonNumber: 2,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.UNKNOWN,
        }),
      ];
      await mediaRepository.save(media);

      getMetadataImpl = async (key: string) => {
        if (key === 'plex-error-rk') {
          throw new Error('ECONNRESET');
        }
        if (key === 'plex-live-partial-rk') {
          return fakePlexShow('plex-live-partial-rk');
        }
        throw new Error('404');
      };

      getChildrenMetadataImpl = async (key: string) => {
        if (key === 'plex-live-partial-rk') {
          return [fakePlexSeason(1, 'plex-live-partial-s1-rk')];
        }
        if (key === 'plex-live-partial-s1-rk') {
          return fakePlexEpisodes(10);
        }
        return [];
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 2015 },
        relations: ['seasons'],
      });
      const s1 = updated.seasons.find((s) => s.seasonNumber === 1);
      const s2 = updated.seasons.find((s) => s.seasonNumber === 2);

      assert.strictEqual(s1?.status, MediaStatus.AVAILABLE);
      assert.strictEqual(s2?.status, MediaStatus.AVAILABLE);
      assert.strictEqual(updated.status, MediaStatus.AVAILABLE);
      assert.deepStrictEqual(
        updated.plexRatingKeys?.slice().sort(),
        ['plex-error-rk', 'plex-live-partial-rk'].sort()
      );
    });

    it('should fail open when Plex returns a non-404 error for a stored rating key', async () => {
      configurePlex();
      const settings = getSettings();
      settings.sonarr = [];
      settings.radarr = [];

      const mediaRepository = getRepository(Media);
      const media = new Media();
      media.tmdbId = 2013;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.ratingKey = 'plex-error-rk';
      media.plexRatingKeys = ['plex-error-rk'];
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.UNKNOWN,
        }),
      ];
      await mediaRepository.save(media);

      getMetadataImpl = async () => {
        throw new Error('ECONNRESET');
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 2013 },
        relations: ['seasons'],
      });

      assert.strictEqual(updated.seasons[0].status, MediaStatus.AVAILABLE);
      assert.strictEqual(updated.status, MediaStatus.AVAILABLE);
      assert.deepStrictEqual(updated.plexRatingKeys, ['plex-error-rk']);
    });

    it('should treat an empty successful Plex metadata response as unverified, not missing', async () => {
      configurePlex();
      const settings = getSettings();
      settings.sonarr = [];
      settings.radarr = [];

      const mediaRepository = getRepository(Media);
      const media = new Media();
      media.tmdbId = 2016;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.ratingKey = 'plex-empty-meta-rk';
      media.plexRatingKeys = ['plex-empty-meta-rk'];
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.UNKNOWN,
        }),
      ];
      await mediaRepository.save(media);

      getMetadataImpl = async () => undefined as unknown as PlexMetadata;

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 2016 },
        relations: ['seasons'],
      });

      assert.strictEqual(
        updated.status,
        MediaStatus.AVAILABLE,
        'Empty successful Metadata must not mark the show deleted'
      );
      assert.strictEqual(
        updated.seasons[0].status,
        MediaStatus.AVAILABLE,
        'Empty successful Metadata must not mark seasons deleted'
      );
      assert.deepStrictEqual(
        updated.plexRatingKeys,
        ['plex-empty-meta-rk'],
        'Empty successful Metadata must not drop the rating key'
      );
      assert.strictEqual(updated.ratingKey, 'plex-empty-meta-rk');
    });
  });

  describe('movie availability - Radarr', () => {
    it('should mark a deleted movie as DELETED when a second standard Radarr instance has a colliding externalServiceId', async () => {
      configurePlex();
      configureRadarr([{ syncEnabled: true }, { syncEnabled: true }]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 5000;
      media.mediaType = MediaType.MOVIE;
      media.status = MediaStatus.AVAILABLE;
      media.ratingKey = 'gone-from-plex-rk';
      media.externalServiceId = 300;
      media.serviceId = 0;

      await mediaRepository.save(media);

      // Probed once per standard instance with the same id (300): origin 404s
      // (deleted); the other instance has a different movie at 300.
      let radarrCall = 0;
      getMovieImpl = async (id: number) => {
        if (id !== 300) {
          throw new Error('404');
        }
        radarrCall += 1;
        if (radarrCall === 1) {
          throw new Error('404');
        }
        return {
          id: 300,
          tmdbId: 999999,
          title: 'Unrelated Colliding Movie',
          hasFile: true,
        } as unknown as RadarrMovie;
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 5000 },
      });

      assert.strictEqual(
        updated.status,
        MediaStatus.DELETED,
        'Movie deleted from its origin instance and Plex must not be kept alive by a colliding externalServiceId on another standard instance'
      );
    });
  });

  describe('movie availability - Plex 4K detection', () => {
    function fakePlexMovie(ratingKey: string, widths: number[]): PlexMetadata {
      return {
        ratingKey,
        guid: `plex://movie/${ratingKey}`,
        type: 'movie',
        title: 'Test Movie',
        Guid: [],
        index: 1,
        leafCount: 0,
        viewedLeafCount: 0,
        addedAt: 0,
        updatedAt: 0,
        Media: widths.map((width, i) => ({
          id: i,
          duration: 7200,
          bitrate: 20000,
          width,
          height: width >= 2000 ? 2160 : 1080,
          aspectRatio: 1.78,
          audioChannels: 6,
          audioCodec: 'eac3',
          videoCodec: width >= 2000 ? 'hevc' : 'h264',
          videoResolution: width >= 2000 ? '4k' : '1080',
          container: 'mkv',
          videoFrameRate: '24p',
          videoProfile: 'main 10',
        })),
      };
    }

    it('should keep the 4K status when both statuses share a Plex item that has a 4K version (merged versions)', async () => {
      configurePlex();
      configureRadarr([
        { syncEnabled: true },
        { is4k: true, syncEnabled: true },
      ]);

      const mediaRepository = getRepository(Media);

      // The Plex scanner writes the same rating key to both versions of a
      // merged item, and a prior deletion left no externalServiceId4k to
      // query, so retention rides on the Plex check alone.
      const media = new Media();
      media.tmdbId = 687163;
      media.mediaType = MediaType.MOVIE;
      media.status = MediaStatus.AVAILABLE;
      media.status4k = MediaStatus.AVAILABLE;
      media.ratingKey = 'merged-versions-rk';
      media.ratingKey4k = 'merged-versions-rk';
      await mediaRepository.save(media);

      getMetadataImpl = async (key: string) => {
        if (key === 'merged-versions-rk') {
          return fakePlexMovie('merged-versions-rk', [1920, 3840]);
        }
        throw new Error('404');
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 687163 },
      });

      assert.strictEqual(
        updated.status4k,
        MediaStatus.AVAILABLE,
        'A 4K version present on the media server must prevent 4K removal even when both statuses share one rating key'
      );
      assert.strictEqual(
        updated.status,
        MediaStatus.AVAILABLE,
        'The non-4K status must be unaffected'
      );
    });

    it('should still remove a stale 4K status when the shared Plex item has no 4K version', async () => {
      configurePlex();
      configureRadarr([
        { syncEnabled: true },
        { is4k: true, syncEnabled: true },
      ]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 687164;
      media.mediaType = MediaType.MOVIE;
      media.status = MediaStatus.AVAILABLE;
      media.status4k = MediaStatus.AVAILABLE;
      media.ratingKey = 'stale-4k-rk';
      media.ratingKey4k = 'stale-4k-rk';
      await mediaRepository.save(media);

      getMetadataImpl = async (key: string) => {
        if (key === 'stale-4k-rk') {
          return fakePlexMovie('stale-4k-rk', [1920]);
        }
        throw new Error('404');
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 687164 },
      });

      assert.strictEqual(
        updated.status4k,
        MediaStatus.DELETED,
        'A phantom 4K status on a 1080p-only item must still be removed'
      );
      assert.strictEqual(
        updated.status,
        MediaStatus.AVAILABLE,
        'The non-4K status must be kept'
      );
    });

    it('should keep a 4K-only movie referenced only by ratingKey4k', async () => {
      configurePlex();
      configureRadarr([
        { syncEnabled: true },
        { is4k: true, syncEnabled: true },
      ]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 687165;
      media.mediaType = MediaType.MOVIE;
      media.status = MediaStatus.UNKNOWN;
      media.status4k = MediaStatus.AVAILABLE;
      media.ratingKey4k = 'pure-4k-rk';
      await mediaRepository.save(media);

      getMetadataImpl = async (key: string) => {
        if (key === 'pure-4k-rk') {
          return fakePlexMovie('pure-4k-rk', [3840]);
        }
        throw new Error('404');
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 687165 },
      });

      assert.strictEqual(
        updated.status4k,
        MediaStatus.AVAILABLE,
        'A 4K-only item with a distinct rating key must be kept'
      );
    });

    it('should not remove a 4K movie when Plex has not yet analyzed the file (empty Media array)', async () => {
      configurePlex();
      configureRadarr([{ is4k: true, syncEnabled: true }]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 687166;
      media.mediaType = MediaType.MOVIE;
      media.status = MediaStatus.UNKNOWN;
      media.status4k = MediaStatus.AVAILABLE;
      media.ratingKey4k = 'analyzing-rk';
      await mediaRepository.save(media);

      getMetadataImpl = async (key: string) => {
        if (key === 'analyzing-rk') {
          return fakePlexMovie('analyzing-rk', []);
        }
        throw new Error('404');
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 687166 },
      });

      assert.strictEqual(
        updated.status4k,
        MediaStatus.AVAILABLE,
        'Metadata without analyzed versions proves nothing about the file and must not trigger removal'
      );
    });

    it('should keep 4K movie availability in Plex after the last 4K Radarr server is removed', async () => {
      configurePlex();
      configureRadarr([{ syncEnabled: true }]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 687180;
      media.mediaType = MediaType.MOVIE;
      media.status = MediaStatus.UNKNOWN;
      media.status4k = MediaStatus.AVAILABLE;
      media.ratingKey4k = 'orphan-4k-rk';
      await mediaRepository.save(media);

      getMetadataImpl = async (key: string) => {
        if (key === 'orphan-4k-rk') {
          return fakePlexMovie('orphan-4k-rk', [3840]);
        }
        throw new Error('404');
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 687180 },
      });

      assert.strictEqual(
        updated.status4k,
        MediaStatus.AVAILABLE,
        'Removing the last 4K Radarr server must not delete a 4K movie that still exists in Plex'
      );
    });

    it('should remove the non-4K status when the shared Plex item only has a 4K version left', async () => {
      configurePlex();
      configureRadarr([
        { syncEnabled: true },
        { is4k: true, syncEnabled: true },
      ]);

      const mediaRepository = getRepository(Media);

      // Merged item whose non-4K file was removed from disk: the item still
      // exists in Plex, but only with the 4K version.
      const media = new Media();
      media.tmdbId = 687170;
      media.mediaType = MediaType.MOVIE;
      media.status = MediaStatus.AVAILABLE;
      media.status4k = MediaStatus.AVAILABLE;
      media.ratingKey = 'shared-4k-only-rk';
      media.ratingKey4k = 'shared-4k-only-rk';
      await mediaRepository.save(media);

      getMetadataImpl = async (key: string) => {
        if (key === 'shared-4k-only-rk') {
          return fakePlexMovie('shared-4k-only-rk', [3840]);
        }
        throw new Error('404');
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 687170 },
      });

      assert.strictEqual(
        updated.status,
        MediaStatus.DELETED,
        'The non-4K status must be removed when the shared item no longer has a non-4K version'
      );
      assert.strictEqual(
        updated.status4k,
        MediaStatus.AVAILABLE,
        'The 4K status must be kept'
      );
    });
  });

  describe('movie deletion metadata handling', () => {
    it('should keep service metadata when deleting a 4K movie with an approved 4K request in flight', async () => {
      configurePlex();
      configureRadarr([{ is4k: true, syncEnabled: true }]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 687167;
      media.mediaType = MediaType.MOVIE;
      media.status = MediaStatus.UNKNOWN;
      media.status4k = MediaStatus.AVAILABLE;
      media.ratingKey4k = 'req-in-flight-rk';
      media.serviceId4k = 0;
      media.externalServiceId4k = 512;
      media.externalServiceSlug4k = 'test-movie';
      await mediaRepository.save(media);

      // Insert through a query builder with listeners disabled so
      // MediaRequestSubscriber.afterInsert does not try to reach Radarr.
      await getRepository(MediaRequest)
        .createQueryBuilder()
        .insert()
        .into(MediaRequest)
        .values({
          status: MediaRequestStatus.APPROVED,
          media: { id: media.id },
          requestedBy: { id: 1 },
          type: MediaType.MOVIE,
          is4k: true,
        })
        .callListeners(false)
        .execute();

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 687167 },
      });

      assert.strictEqual(updated.status4k, MediaStatus.DELETED);
      assert.strictEqual(
        updated.externalServiceId4k,
        512,
        'externalServiceId4k must be kept while an approved 4K request is in flight'
      );
      assert.strictEqual(updated.serviceId4k, 0);
      assert.strictEqual(updated.externalServiceSlug4k, 'test-movie');
      assert.strictEqual(
        updated.ratingKey4k,
        'req-in-flight-rk',
        'ratingKey4k must be kept while an approved 4K request is in flight'
      );
    });

    it('should null service metadata when deleting a 4K movie with no open request', async () => {
      configurePlex();
      configureRadarr([{ is4k: true, syncEnabled: true }]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 687168;
      media.mediaType = MediaType.MOVIE;
      media.status = MediaStatus.UNKNOWN;
      media.status4k = MediaStatus.AVAILABLE;
      media.ratingKey4k = 'no-request-rk';
      media.serviceId4k = 0;
      media.externalServiceId4k = 640;
      media.externalServiceSlug4k = 'another-movie';
      await mediaRepository.save(media);

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 687168 },
      });

      assert.strictEqual(updated.status4k, MediaStatus.DELETED);
      assert.strictEqual(updated.externalServiceId4k, null);
      assert.strictEqual(updated.serviceId4k, null);
      assert.strictEqual(updated.externalServiceSlug4k, null);
      assert.strictEqual(updated.ratingKey4k, null);
    });
  });

  describe('movie availability - scan-disabled servers', () => {
    it('should count a configured but scan-disabled 4K Radarr server as existence evidence', async () => {
      configurePlex();
      configureRadarr([
        { syncEnabled: true },
        { is4k: true, syncEnabled: false, port: 7879 },
      ]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 687169;
      media.mediaType = MediaType.MOVIE;
      media.status = MediaStatus.UNKNOWN;
      media.status4k = MediaStatus.AVAILABLE;
      media.ratingKey4k = 'not-in-plex-rk';
      media.serviceId4k = 1;
      media.externalServiceId4k = 700;
      await mediaRepository.save(media);

      getMovieImpl = async (id: number) => {
        if (id !== 700) {
          throw new Error('404');
        }
        return {
          id: 700,
          tmdbId: 687169,
          title: 'Test Movie',
          hasFile: true,
        } as unknown as RadarrMovie;
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 687169 },
      });

      assert.strictEqual(
        updated.status4k,
        MediaStatus.AVAILABLE,
        'A movie present on a configured 4K Radarr server must be kept even when that server has scanning disabled'
      );
    });
  });

  describe('show availability - merged Plex versions', () => {
    function fakeVersionedEpisode(
      ratingKey: string,
      widths: number[]
    ): PlexMetadata {
      return {
        ratingKey,
        guid: `plex://episode/${ratingKey}`,
        type: 'movie' as const,
        title: ratingKey,
        Guid: [],
        index: 1,
        leafCount: 0,
        viewedLeafCount: 0,
        addedAt: 0,
        updatedAt: 0,
        Media: widths.map((width, i) => ({
          id: i,
          duration: 2400,
          bitrate: width >= 2000 ? 20000 : 4000,
          width,
          height: width >= 2000 ? 2160 : 1080,
          aspectRatio: 1.78,
          audioChannels: 6,
          audioCodec: 'eac3',
          videoCodec: width >= 2000 ? 'hevc' : 'h264',
          videoResolution: width >= 2000 ? '4k' : '1080',
          container: 'mkv',
          videoFrameRate: '24p',
          videoProfile: width >= 2000 ? 'main 10' : 'high',
        })),
      };
    }

    it('should remove a stale 4K season status when the shared item has no 4K episodes for that season', async () => {
      configurePlex();
      configureSonarr([
        { syncEnabled: true },
        { is4k: true, syncEnabled: true },
      ]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 687171;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.status4k = MediaStatus.AVAILABLE;
      media.ratingKey = 'merged-show-rk';
      media.ratingKey4k = 'merged-show-rk';
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.AVAILABLE,
        }),
        new Season({
          seasonNumber: 2,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.AVAILABLE,
        }),
      ];
      await mediaRepository.save(media);

      getMetadataImpl = async (key: string) => {
        if (key === 'merged-show-rk') {
          return fakePlexShow('merged-show-rk');
        }
        throw new Error('404');
      };

      // Season 1 has a 4K version, season 2 only has a 1080p file left.
      getChildrenMetadataImpl = async (key: string) => {
        if (key === 'merged-show-rk') {
          return [fakePlexSeason(1, 'ms-s1-rk'), fakePlexSeason(2, 'ms-s2-rk')];
        }
        if (key === 'ms-s1-rk') {
          return [fakeVersionedEpisode('ms-s1-e1', [1920, 3840])];
        }
        if (key === 'ms-s2-rk') {
          return [fakeVersionedEpisode('ms-s2-e1', [1920])];
        }
        return [];
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 687171 },
        relations: ['seasons'],
      });
      const s1 = updated.seasons.find((s) => s.seasonNumber === 1);
      const s2 = updated.seasons.find((s) => s.seasonNumber === 2);

      assert.strictEqual(
        s2?.status4k,
        MediaStatus.DELETED,
        'A 4K season status without any 4K episode on the shared item must be removed'
      );
      assert.strictEqual(
        s1?.status4k,
        MediaStatus.AVAILABLE,
        'A season with a 4K episode must be kept'
      );
      assert.strictEqual(
        updated.status4k,
        MediaStatus.PARTIALLY_AVAILABLE,
        'The 4K show must roll up to partially available'
      );
      assert.strictEqual(s1?.status, MediaStatus.AVAILABLE);
      assert.strictEqual(s2?.status, MediaStatus.AVAILABLE);
      assert.strictEqual(updated.status, MediaStatus.AVAILABLE);
    });

    it('should remove a stale non-4K season status when the shared item only has 4K episodes for that season', async () => {
      configurePlex();
      configureSonarr([
        { syncEnabled: true },
        { is4k: true, syncEnabled: true },
      ]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 687172;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.status4k = MediaStatus.AVAILABLE;
      media.ratingKey = 'merged-show2-rk';
      media.ratingKey4k = 'merged-show2-rk';
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.AVAILABLE,
        }),
        new Season({
          seasonNumber: 2,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.AVAILABLE,
        }),
      ];
      await mediaRepository.save(media);

      getMetadataImpl = async (key: string) => {
        if (key === 'merged-show2-rk') {
          return fakePlexShow('merged-show2-rk');
        }
        throw new Error('404');
      };

      // Season 2's non-4K file was removed; only the 4K version remains.
      getChildrenMetadataImpl = async (key: string) => {
        if (key === 'merged-show2-rk') {
          return [
            fakePlexSeason(1, 'ms2-s1-rk'),
            fakePlexSeason(2, 'ms2-s2-rk'),
          ];
        }
        if (key === 'ms2-s1-rk') {
          return [fakeVersionedEpisode('ms2-s1-e1', [1920, 3840])];
        }
        if (key === 'ms2-s2-rk') {
          return [fakeVersionedEpisode('ms2-s2-e1', [3840])];
        }
        return [];
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 687172 },
        relations: ['seasons'],
      });
      const s1 = updated.seasons.find((s) => s.seasonNumber === 1);
      const s2 = updated.seasons.find((s) => s.seasonNumber === 2);

      assert.strictEqual(
        s2?.status,
        MediaStatus.DELETED,
        'A non-4K season status without any non-4K episode on the shared item must be removed'
      );
      assert.strictEqual(
        s2?.status4k,
        MediaStatus.AVAILABLE,
        'The 4K season status must be kept'
      );
      assert.strictEqual(
        updated.status,
        MediaStatus.PARTIALLY_AVAILABLE,
        'The non-4K show must roll up to partially available'
      );
      assert.strictEqual(s1?.status, MediaStatus.AVAILABLE);
      assert.strictEqual(s1?.status4k, MediaStatus.AVAILABLE);
      assert.strictEqual(updated.status4k, MediaStatus.AVAILABLE);
    });

    it('should keep a non-4K season with only 4K episodes when no 4K Sonarr server is configured', async () => {
      // Single-server setups track 4K files under the plain status;
      // without a 4K Sonarr the resolution check must stay disabled.
      configurePlex();
      configureSonarr([{ syncEnabled: true }]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 687173;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.ratingKey = 'single-4k-show-rk';
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.UNKNOWN,
        }),
      ];
      await mediaRepository.save(media);

      getMetadataImpl = async (key: string) => {
        if (key === 'single-4k-show-rk') {
          return fakePlexShow('single-4k-show-rk');
        }
        throw new Error('404');
      };

      getChildrenMetadataImpl = async (key: string) => {
        if (key === 'single-4k-show-rk') {
          return [fakePlexSeason(1, 's4k-s1-rk')];
        }
        if (key === 's4k-s1-rk') {
          return [fakeVersionedEpisode('s4k-s1-e1', [3840])];
        }
        return [];
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 687173 },
        relations: ['seasons'],
      });
      const s1 = updated.seasons.find((s) => s.seasonNumber === 1);

      assert.strictEqual(
        s1?.status,
        MediaStatus.AVAILABLE,
        'Without a 4K Sonarr server a 4K-only season must keep its non-4K status'
      );
      assert.strictEqual(updated.status, MediaStatus.AVAILABLE);
    });

    it('should not remove the 4K show status when episode metadata cannot be fetched for any season', async () => {
      configurePlex();
      configureSonarr([
        { syncEnabled: true },
        { is4k: true, syncEnabled: true },
      ]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 687174;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.status4k = MediaStatus.AVAILABLE;
      media.ratingKey = 'merged-show3-rk';
      media.ratingKey4k = 'merged-show3-rk';
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.AVAILABLE,
        }),
      ];
      await mediaRepository.save(media);

      getMetadataImpl = async (key: string) => {
        if (key === 'merged-show3-rk') {
          return fakePlexShow('merged-show3-rk');
        }
        throw new Error('404');
      };

      getChildrenMetadataImpl = async (key: string) => {
        if (key === 'merged-show3-rk') {
          return [fakePlexSeason(1, 'ms3-s1-rk')];
        }
        throw new Error('episode fetch failed');
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 687174 },
        relations: ['seasons'],
      });
      const s1 = updated.seasons.find((s) => s.seasonNumber === 1);

      assert.strictEqual(
        updated.status4k,
        MediaStatus.AVAILABLE,
        'Unverifiable episode metadata proves nothing about the files and must not trigger 4K removal'
      );
      assert.strictEqual(s1?.status4k, MediaStatus.AVAILABLE);
      assert.strictEqual(updated.status, MediaStatus.AVAILABLE);
      assert.strictEqual(s1?.status, MediaStatus.AVAILABLE);
    });

    it('should keep non-4K show availability when one season is 4K-only and another episode fetch fails', async () => {
      configurePlex();
      configureSonarr([
        { syncEnabled: true },
        { is4k: true, syncEnabled: true },
      ]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 687181;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.status4k = MediaStatus.AVAILABLE;
      media.ratingKey = 'partial-error-show-rk';
      media.ratingKey4k = 'partial-error-show-rk';
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.AVAILABLE,
        }),
        new Season({
          seasonNumber: 2,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.AVAILABLE,
        }),
      ];
      await mediaRepository.save(media);

      getMetadataImpl = async (key: string) => {
        if (key === 'partial-error-show-rk') {
          return fakePlexShow('partial-error-show-rk');
        }
        throw new Error('404');
      };

      getChildrenMetadataImpl = async (key: string) => {
        if (key === 'partial-error-show-rk') {
          return [fakePlexSeason(1, 'pe-s1-rk'), fakePlexSeason(2, 'pe-s2-rk')];
        }
        if (key === 'pe-s1-rk') {
          return [fakeVersionedEpisode('pe-s1-e1', [3840])];
        }
        if (key === 'pe-s2-rk') {
          throw new Error('ECONNRESET');
        }
        return [];
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 687181 },
        relations: ['seasons'],
      });

      assert.notStrictEqual(
        updated.status,
        MediaStatus.DELETED,
        'A failed episode fetch must fail open at show level even if another season only verified 4K'
      );
      assert.strictEqual(
        updated.status,
        MediaStatus.PARTIALLY_AVAILABLE,
        'The verified 4K-only season can still drop non-4K status while the failed season is preserved'
      );
      assert.strictEqual(updated.status4k, MediaStatus.AVAILABLE);
      const s1 = updated.seasons.find((s) => s.seasonNumber === 1);
      const s2 = updated.seasons.find((s) => s.seasonNumber === 2);
      assert.strictEqual(s1?.status, MediaStatus.DELETED);
      assert.strictEqual(s1?.status4k, MediaStatus.AVAILABLE);
      assert.strictEqual(s2?.status, MediaStatus.AVAILABLE);
      assert.strictEqual(s2?.status4k, MediaStatus.AVAILABLE);
    });

    it('should not treat unverified empty Media caches as proof a tier is missing', async () => {
      configurePlex();
      configureSonarr([
        { syncEnabled: true },
        { is4k: true, syncEnabled: true },
      ]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 687182;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.status4k = MediaStatus.AVAILABLE;
      media.ratingKey = 'empty-media-show-rk';
      media.ratingKey4k = 'empty-media-show-rk';
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.AVAILABLE,
        }),
      ];
      await mediaRepository.save(media);

      getMetadataImpl = async (key: string) => {
        if (key === 'empty-media-show-rk') {
          return fakePlexShow('empty-media-show-rk');
        }
        throw new Error('404');
      };

      getChildrenMetadataImpl = async (key: string) => {
        if (key === 'empty-media-show-rk') {
          return [fakePlexSeason(1, 'em-s1-rk')];
        }
        if (key === 'em-s1-rk') {
          return [fakeVersionedEpisode('em-s1-e1', [])];
        }
        return [];
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 687182 },
        relations: ['seasons'],
      });
      const s1 = updated.seasons.find((s) => s.seasonNumber === 1);

      assert.strictEqual(
        updated.status,
        MediaStatus.AVAILABLE,
        'Empty Media arrays must not let a later tier pass treat a cached miss as verified'
      );
      assert.strictEqual(updated.status4k, MediaStatus.AVAILABLE);
      assert.strictEqual(s1?.status, MediaStatus.AVAILABLE);
      assert.strictEqual(s1?.status4k, MediaStatus.AVAILABLE);
    });

    it('should keep non-4K show availability when a verified 4K-only season sits beside an unverified season', async () => {
      configurePlex();
      configureSonarr([
        { syncEnabled: true },
        { is4k: true, syncEnabled: true },
      ]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 687183;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.status4k = MediaStatus.AVAILABLE;
      media.ratingKey = 'mixed-verified-show-rk';
      media.ratingKey4k = 'mixed-verified-show-rk';
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.AVAILABLE,
        }),
        new Season({
          seasonNumber: 2,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.AVAILABLE,
        }),
      ];
      await mediaRepository.save(media);

      getMetadataImpl = async (key: string) => {
        if (key === 'mixed-verified-show-rk') {
          return fakePlexShow('mixed-verified-show-rk');
        }
        throw new Error('404');
      };

      getChildrenMetadataImpl = async (key: string) => {
        if (key === 'mixed-verified-show-rk') {
          return [fakePlexSeason(1, 'mv-s1-rk'), fakePlexSeason(2, 'mv-s2-rk')];
        }
        if (key === 'mv-s1-rk') {
          return [fakeVersionedEpisode('mv-s1-e1', [3840])];
        }
        if (key === 'mv-s2-rk') {
          return [fakeVersionedEpisode('mv-s2-e1', [])];
        }
        return [];
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 687183 },
        relations: ['seasons'],
      });

      assert.notStrictEqual(
        updated.status,
        MediaStatus.DELETED,
        'A verified 4K-only season must not prove the non-4K tier is gone while another season is still unverified'
      );
      assert.strictEqual(updated.status4k, MediaStatus.AVAILABLE);
    });

    it('should not treat a same-season mix of verified and empty Media episodes as proof a tier is missing', async () => {
      configurePlex();
      configureSonarr([
        { syncEnabled: true },
        { is4k: true, syncEnabled: true },
      ]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 687184;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.status4k = MediaStatus.AVAILABLE;
      media.ratingKey = 'same-season-mixed-rk';
      media.ratingKey4k = 'same-season-mixed-rk';
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.AVAILABLE,
        }),
      ];
      await mediaRepository.save(media);

      getMetadataImpl = async (key: string) => {
        if (key === 'same-season-mixed-rk') {
          return fakePlexShow('same-season-mixed-rk');
        }
        throw new Error('404');
      };

      getChildrenMetadataImpl = async (key: string) => {
        if (key === 'same-season-mixed-rk') {
          return [fakePlexSeason(1, 'ssm-s1-rk')];
        }
        if (key === 'ssm-s1-rk') {
          return [
            fakeVersionedEpisode('ssm-s1-e1', [3840]),
            fakeVersionedEpisode('ssm-s1-e2', []),
          ];
        }
        return [];
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 687184 },
        relations: ['seasons'],
      });
      const s1 = updated.seasons.find((s) => s.seasonNumber === 1);

      assert.strictEqual(
        updated.status,
        MediaStatus.AVAILABLE,
        'A width-3840 episode must not prove the non-4K tier is gone while another episode in the same season has empty Media'
      );
      assert.strictEqual(updated.status4k, MediaStatus.AVAILABLE);
      assert.strictEqual(s1?.status, MediaStatus.AVAILABLE);
      assert.strictEqual(s1?.status4k, MediaStatus.AVAILABLE);
    });
  });

  describe('specials season handling', () => {
    const tmdbSeasonsWithSpecials = [
      {
        id: 100,
        air_date: '2024-01-01',
        episode_count: 3,
        name: 'Specials',
        overview: '',
        season_number: 0,
      },
      {
        id: 101,
        air_date: '2024-01-01',
        episode_count: 10,
        name: 'Season 1',
        overview: '',
        season_number: 1,
      },
    ];

    it('should not demote an available show when only the specials season is missing (Jellyfin)', async () => {
      configureJellyfin();
      configureSonarr([{ syncEnabled: true }]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 13862;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.jellyfinMediaId = 'jellyfin-shogun-id';
      media.externalServiceId = 300;
      media.seasons = [
        new Season({
          seasonNumber: 0,
          status: MediaStatus.UNKNOWN,
          status4k: MediaStatus.UNKNOWN,
        }),
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.UNKNOWN,
        }),
      ];

      await mediaRepository.save(media);

      getTvShowImpl = async () => fakeTmdbShow(13862, tmdbSeasonsWithSpecials);

      getItemDataImpl = async (id: string) => {
        if (id === 'jellyfin-shogun-id') {
          return fakeJellyfinShow('jellyfin-shogun-id', '13862');
        }
        return undefined;
      };

      getSeasonsImpl = async (seriesID: string) => {
        if (seriesID === 'jellyfin-shogun-id') {
          return [fakeJellyfinSeason(1, 'jellyfin-shogun-s1-id')];
        }
        return [];
      };

      getEpisodesImpl = async (_seriesID: string, seasonID: string) => {
        if (seasonID === 'jellyfin-shogun-s1-id') {
          return fakeJellyfinEpisodes(10);
        }
        return [];
      };

      getSeriesByIdImpl = async (id: number) => {
        if (id === 300) {
          return {
            tvdbId: 70814,
            id: 300,
            title: 'Shogun',
            titleSlug: 'shogun',
            monitored: true,
            statistics: {
              episodeFileCount: 10,
              totalEpisodeCount: 10,
              episodeCount: 10,
              percentOfEpisodes: 100,
              sizeOnDisk: 0,
              seasonCount: 1,
            },
            seasons: fakeSonarrSeasons(1, { 1: 10 }),
          } as unknown as SonarrSeries;
        }
        throw new Error('404');
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 13862 },
        relations: ['seasons'],
      });

      assert.strictEqual(
        updated.status,
        MediaStatus.AVAILABLE,
        'Show should stay AVAILABLE when only the specials season is missing'
      );
    });

    it('should not demote an available show when only the specials season is missing (Plex)', async () => {
      configurePlex();
      configureSonarr([{ syncEnabled: true }]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 13863;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.ratingKey = 'plex-shogun-rk';
      media.externalServiceId = 301;
      media.seasons = [
        new Season({
          seasonNumber: 0,
          status: MediaStatus.UNKNOWN,
          status4k: MediaStatus.UNKNOWN,
        }),
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.UNKNOWN,
        }),
      ];

      await mediaRepository.save(media);

      getTvShowImpl = async () => fakeTmdbShow(13863, tmdbSeasonsWithSpecials);

      getMetadataImpl = async (key: string) => {
        if (key === 'plex-shogun-rk') {
          return fakePlexShow('plex-shogun-rk');
        }
        throw new Error('404');
      };

      getChildrenMetadataImpl = async (key: string) => {
        if (key === 'plex-shogun-rk') {
          return [fakePlexSeason(1, 'plex-shogun-s1-rk')];
        }
        if (key === 'plex-shogun-s1-rk') {
          return fakePlexEpisodes(10);
        }
        return [];
      };

      getSeriesByIdImpl = async (id: number) => {
        if (id === 301) {
          return {
            tvdbId: 70814,
            id: 301,
            title: 'Shogun',
            titleSlug: 'shogun',
            monitored: true,
            statistics: {
              episodeFileCount: 10,
              totalEpisodeCount: 10,
              episodeCount: 10,
              percentOfEpisodes: 100,
              sizeOnDisk: 0,
              seasonCount: 1,
            },
            seasons: fakeSonarrSeasons(1, { 1: 10 }),
          } as unknown as SonarrSeries;
        }
        throw new Error('404');
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 13863 },
        relations: ['seasons'],
      });

      assert.strictEqual(
        updated.status,
        MediaStatus.AVAILABLE,
        'Show should stay AVAILABLE when only the specials season is missing'
      );
    });

    it('should mark a removed specials season as DELETED without demoting the show (Jellyfin)', async () => {
      configureJellyfin();
      configureSonarr([{ syncEnabled: true }]);

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 13864;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.jellyfinMediaId = 'jellyfin-specials-id';
      media.externalServiceId = 302;
      media.seasons = [
        new Season({
          seasonNumber: 0,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.UNKNOWN,
        }),
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.UNKNOWN,
        }),
      ];

      await mediaRepository.save(media);

      getTvShowImpl = async () => fakeTmdbShow(13864, tmdbSeasonsWithSpecials);

      getItemDataImpl = async (id: string) => {
        if (id === 'jellyfin-specials-id') {
          return fakeJellyfinShow('jellyfin-specials-id', '13864');
        }
        return undefined;
      };

      getSeasonsImpl = async (seriesID: string) => {
        if (seriesID === 'jellyfin-specials-id') {
          return [fakeJellyfinSeason(1, 'jellyfin-specials-s1-id')];
        }
        return [];
      };

      getEpisodesImpl = async (_seriesID: string, seasonID: string) => {
        if (seasonID === 'jellyfin-specials-s1-id') {
          return fakeJellyfinEpisodes(10);
        }
        return [];
      };

      getSeriesByIdImpl = async (id: number) => {
        if (id === 302) {
          return {
            tvdbId: 70814,
            id: 302,
            title: 'Shogun',
            titleSlug: 'shogun',
            monitored: true,
            statistics: {
              episodeFileCount: 10,
              totalEpisodeCount: 10,
              episodeCount: 10,
              percentOfEpisodes: 100,
              sizeOnDisk: 0,
              seasonCount: 1,
            },
            seasons: fakeSonarrSeasons(1, { 1: 10 }),
          } as unknown as SonarrSeries;
        }
        throw new Error('404');
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 13864 },
        relations: ['seasons'],
      });

      const specials = updated.seasons.find((s) => s.seasonNumber === 0);
      assert.strictEqual(
        specials?.status,
        MediaStatus.DELETED,
        'Removed specials season should be marked DELETED'
      );

      assert.strictEqual(
        updated.status,
        MediaStatus.AVAILABLE,
        'Show should stay AVAILABLE when only specials were removed'
      );
    });
  });

  describe('ignored 4K path handling', () => {
    it('removes stale Plex 4K movie availability when only ignored 4K media remains', async () => {
      configurePlex();
      getSettings().main.ignoredPathPatterns = ['placeholders/'];

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 3000;
      media.mediaType = MediaType.MOVIE;
      media.status = MediaStatus.UNKNOWN;
      media.status4k = MediaStatus.AVAILABLE;
      media.ratingKey4k = 'plex-mixed-movie-rk';
      await mediaRepository.save(media);

      getMetadataImpl = async (key: string) => {
        if (key === 'plex-mixed-movie-rk') {
          return fakePlexMovie('plex-mixed-movie-rk', [
            fakePlexMedia(
              '/library/movies/Test Movie (2024)/movie.mkv',
              1920,
              '1080'
            ),
            fakePlexMedia(
              '/library/movies/placeholders/Test Movie (2024)-4k.mkv',
              3840,
              '4k'
            ),
          ]);
        }

        throw new Error('404');
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 3000 },
      });

      assert.strictEqual(updated.status4k, MediaStatus.DELETED);
      assert.strictEqual(updated.ratingKey4k, null);
    });

    it('removes stale Plex 4K season availability when only ignored 4K media remains', async () => {
      configurePlex();
      getSettings().main.ignoredPathPatterns = ['placeholders/'];

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 3004;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.UNKNOWN;
      media.status4k = MediaStatus.AVAILABLE;
      media.ratingKey4k = 'plex-mixed-show-rk';
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.UNKNOWN,
          status4k: MediaStatus.AVAILABLE,
        }),
      ];
      await mediaRepository.save(media);

      getMetadataImpl = async (key: string) => {
        if (key === 'plex-mixed-show-rk') {
          return fakePlexShow('plex-mixed-show-rk');
        }

        throw new Error('404');
      };

      getChildrenMetadataImpl = async (key: string) => {
        if (key === 'plex-mixed-show-rk') {
          return [fakePlexSeason(1, 'plex-mixed-show-s1-rk')];
        }

        if (key === 'plex-mixed-show-s1-rk') {
          return [
            {
              ratingKey: 'plex-mixed-show-s1-e1-rk',
              guid: 'plex://episode/plex-mixed-show-s1-e1-rk',
              type: 'movie' as const,
              title: 'Episode 1',
              Guid: [],
              index: 1,
              leafCount: 0,
              viewedLeafCount: 0,
              addedAt: 0,
              updatedAt: 0,
              Media: [
                fakePlexMedia(
                  '/library/shows/Test Show/Season 01/S01E01.mkv',
                  1920,
                  '1080'
                ),
                fakePlexMedia(
                  '/library/shows/placeholders/Test Show/Season 01/S01E01-4k.mkv',
                  3840,
                  '4k'
                ),
              ],
            },
          ];
        }

        return [];
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 3004 },
        relations: ['seasons'],
      });

      assert.strictEqual(updated.status4k, MediaStatus.DELETED);
      assert.strictEqual(updated.ratingKey4k, null);
      assert.strictEqual(updated.seasons[0].status4k, MediaStatus.DELETED);
    });

    it('keeps Plex 4K show availability when another season lookup fails during 4K validation', async () => {
      configurePlex();
      getSettings().main.ignoredPathPatterns = ['placeholders/'];

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 3005;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.UNKNOWN;
      media.status4k = MediaStatus.AVAILABLE;
      media.ratingKey4k = 'plex-4k-fallback-rk';
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.UNKNOWN,
          status4k: MediaStatus.AVAILABLE,
        }),
      ];
      await mediaRepository.save(media);

      getMetadataImpl = async (key: string) => {
        if (key === 'plex-4k-fallback-rk') {
          return fakePlexShow('plex-4k-fallback-rk');
        }

        throw new Error('404');
      };

      getChildrenMetadataImpl = async (key: string) => {
        if (key === 'plex-4k-fallback-rk') {
          return [
            fakePlexSeason(1, 'plex-4k-fallback-s1-rk'),
            fakePlexSeason(2, 'plex-4k-fallback-s2-rk'),
          ];
        }

        if (key === 'plex-4k-fallback-s1-rk') {
          throw new Error('Connection refused');
        }

        if (key === 'plex-4k-fallback-s2-rk') {
          return [
            {
              ratingKey: 'plex-4k-fallback-s2-e1-rk',
              guid: 'plex://episode/plex-4k-fallback-s2-e1-rk',
              type: 'movie' as const,
              title: 'Episode 1',
              Guid: [],
              index: 1,
              leafCount: 0,
              viewedLeafCount: 0,
              addedAt: 0,
              updatedAt: 0,
              Media: [
                fakePlexMedia(
                  '/library/shows/Test Show/Season 02/S02E01.mkv',
                  1920,
                  '1080'
                ),
              ],
            },
          ];
        }

        return [];
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 3005 },
        relations: ['seasons'],
      });

      assert.strictEqual(updated.status4k, MediaStatus.AVAILABLE);
      assert.strictEqual(updated.ratingKey4k, 'plex-4k-fallback-rk');
      assert.strictEqual(updated.seasons[0].status4k, MediaStatus.AVAILABLE);
    });

    it('removes stale Jellyfin 4K movie availability when only ignored 4K sources remain', async () => {
      configureJellyfin();
      getSettings().main.ignoredPathPatterns = ['placeholders/'];

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 3003;
      media.mediaType = MediaType.MOVIE;
      media.status = MediaStatus.UNKNOWN;
      media.status4k = MediaStatus.AVAILABLE;
      media.jellyfinMediaId4k = 'jellyfin-mixed-movie-id';
      await mediaRepository.save(media);

      getItemDataImpl = async (id: string) => {
        if (id === 'jellyfin-mixed-movie-id') {
          return fakeJellyfinMovie('jellyfin-mixed-movie-id', '3003', [
            fakeJellyfinMediaSource(
              '/library/movies/Test Movie (2024)/movie.mkv',
              1920
            ),
            fakeJellyfinMediaSource(
              '/library/movies/placeholders/Test Movie (2024)-4k.mkv',
              3840
            ),
          ]);
        }

        return undefined;
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 3003 },
      });

      assert.strictEqual(updated.status4k, MediaStatus.DELETED);
      assert.strictEqual(updated.jellyfinMediaId4k, null);
    });

    it('keeps Jellyfin 4K movie availability without a reported width when no patterns are set', async () => {
      configureJellyfin();

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 3006;
      media.mediaType = MediaType.MOVIE;
      media.status = MediaStatus.UNKNOWN;
      media.status4k = MediaStatus.AVAILABLE;
      media.jellyfinMediaId4k = 'jellyfin-no-width-movie-id';
      await mediaRepository.save(media);

      getItemDataImpl = async (id: string) => {
        if (id === 'jellyfin-no-width-movie-id') {
          return fakeJellyfinMovie('jellyfin-no-width-movie-id', '3006', [
            fakeJellyfinMediaSource('/library/movies/Test Movie-4k.mkv', 0),
          ]);
        }

        return undefined;
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 3006 },
      });

      assert.strictEqual(updated.status4k, MediaStatus.AVAILABLE);
      assert.strictEqual(
        updated.jellyfinMediaId4k,
        'jellyfin-no-width-movie-id'
      );
    });

    it('removes stale Jellyfin 4K season availability when only ignored 4K sources remain', async () => {
      configureJellyfin();
      getSettings().main.ignoredPathPatterns = ['placeholders/'];
      let includeMediaInfoRequested = false;

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 3001;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.status4k = MediaStatus.AVAILABLE;
      media.jellyfinMediaId = 'jellyfin-mixed-show-id';
      media.jellyfinMediaId4k = 'jellyfin-mixed-show-id';
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.AVAILABLE,
        }),
      ];
      await mediaRepository.save(media);

      getItemDataImpl = async (id: string) => {
        if (id === 'jellyfin-mixed-show-id') {
          return fakeJellyfinShow('jellyfin-mixed-show-id', '3001');
        }

        return undefined;
      };

      getSeasonsImpl = async (seriesID: string) => {
        if (seriesID === 'jellyfin-mixed-show-id') {
          return [fakeJellyfinSeason(1, 'jellyfin-mixed-show-s1-id')];
        }

        return [];
      };

      getEpisodesImpl = async (
        _seriesID: string,
        seasonID: string,
        options?: { includeMediaInfo?: boolean }
      ) => {
        if (seasonID === 'jellyfin-mixed-show-s1-id') {
          includeMediaInfoRequested = options?.includeMediaInfo === true;

          return [
            {
              Name: 'Episode 1',
              Id: 'jellyfin-mixed-show-s1-e1-id',
              IndexNumber: 1,
              Type: 'Episode' as const,
              HasSubtitles: false,
              LocationType: 'FileSystem' as const,
              MediaType: 'Video',
              MediaSources: [
                fakeJellyfinMediaSource(
                  '/library/shows/Test Show/Season 01/S01E01.mkv',
                  1920
                ),
                fakeJellyfinMediaSource(
                  '/library/shows/placeholders/Test Show/Season 01/S01E01-4k.mkv',
                  3840
                ),
              ],
            } as JellyfinLibraryItemExtended,
          ];
        }

        return [];
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 3001 },
        relations: ['seasons'],
      });

      assert.strictEqual(updated.status, MediaStatus.AVAILABLE);
      assert.strictEqual(updated.status4k, MediaStatus.DELETED);
      assert.strictEqual(updated.jellyfinMediaId4k, null);
      assert.strictEqual(updated.seasons[0].status, MediaStatus.AVAILABLE);
      assert.strictEqual(updated.seasons[0].status4k, MediaStatus.DELETED);
      assert.strictEqual(includeMediaInfoRequested, true);
    });

    it('keeps Jellyfin 4K season availability when an unignored 4K source remains', async () => {
      configureJellyfin();
      getSettings().main.ignoredPathPatterns = ['placeholders/'];

      const mediaRepository = getRepository(Media);

      const media = new Media();
      media.tmdbId = 3002;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.status4k = MediaStatus.AVAILABLE;
      media.jellyfinMediaId = 'jellyfin-4k-show-id';
      media.jellyfinMediaId4k = 'jellyfin-4k-show-id';
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.AVAILABLE,
        }),
      ];
      await mediaRepository.save(media);

      getItemDataImpl = async (id: string) => {
        if (id === 'jellyfin-4k-show-id') {
          return fakeJellyfinShow('jellyfin-4k-show-id', '3002');
        }

        return undefined;
      };

      getSeasonsImpl = async (seriesID: string) => {
        if (seriesID === 'jellyfin-4k-show-id') {
          return [fakeJellyfinSeason(1, 'jellyfin-4k-show-s1-id')];
        }

        return [];
      };

      getEpisodesImpl = async (_seriesID: string, seasonID: string) => {
        if (seasonID === 'jellyfin-4k-show-s1-id') {
          return [
            {
              Name: 'Episode 1',
              Id: 'jellyfin-4k-show-s1-e1-id',
              IndexNumber: 1,
              Type: 'Episode' as const,
              HasSubtitles: false,
              LocationType: 'FileSystem' as const,
              MediaType: 'Video',
              MediaSources: [
                fakeJellyfinMediaSource(
                  '/library/shows/Test Show/Season 01/S01E01-4k.mkv',
                  3840
                ),
                fakeJellyfinMediaSource(
                  '/library/shows/placeholders/Test Show/Season 01/S01E01-placeholder.mkv',
                  1920
                ),
              ],
            } as JellyfinLibraryItemExtended,
          ];
        }

        return [];
      };

      await availabilitySync.run();

      const updated = await mediaRepository.findOneOrFail({
        where: { tmdbId: 3002 },
        relations: ['seasons'],
      });

      assert.strictEqual(updated.status, MediaStatus.AVAILABLE);
      assert.strictEqual(updated.status4k, MediaStatus.AVAILABLE);
      assert.strictEqual(updated.jellyfinMediaId4k, 'jellyfin-4k-show-id');
      assert.strictEqual(updated.seasons[0].status, MediaStatus.AVAILABLE);
      assert.strictEqual(updated.seasons[0].status4k, MediaStatus.AVAILABLE);
    });
  });

  describe('season listing ambiguity handling', () => {
    it('keeps Jellyfin show existence when season metadata is non-empty but non-matching', async () => {
      configureJellyfin();

      const media = new Media();
      media.tmdbId = 4001;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.jellyfinMediaId = 'jellyfin-ambiguous-show-id';
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.UNKNOWN,
        }),
      ];

      getItemDataImpl = async (id: string) => {
        if (id === 'jellyfin-ambiguous-show-id') {
          return fakeJellyfinShow('jellyfin-ambiguous-show-id', '4001');
        }

        return undefined;
      };

      getSeasonsImpl = async (seriesID: string) => {
        if (seriesID === 'jellyfin-ambiguous-show-id') {
          return [fakeJellyfinSeason(2, 'jellyfin-ambiguous-show-s2-id')];
        }

        return [];
      };

      const sync = availabilitySync as unknown as {
        jellyfinClient: JellyfinAPI;
        jellyfinSeasonsCache: Record<string, JellyfinLibraryItem[]>;
        jellyfinEpisodeExistsCache: Record<string, boolean>;
        mediaExistsInJellyfin: (
          media: Media,
          is4k: boolean
        ) => Promise<{
          existsInJellyfin: boolean;
          seasonsMap?: Map<number, boolean>;
        }>;
      };

      sync.jellyfinClient = new JellyfinAPI(
        'http://localhost',
        'test-api-key',
        'test-device-id'
      );
      sync.jellyfinSeasonsCache = {};
      sync.jellyfinEpisodeExistsCache = {};

      const result = await sync.mediaExistsInJellyfin(media, false);

      assert.strictEqual(result.existsInJellyfin, true);
      assert.strictEqual(result.seasonsMap?.size ?? 0, 0);
    });
  });

  describe('ignored path handling', () => {
    // These tests call the exists checks directly, so reset the caches run() sets up
    beforeEach(() => {
      Object.assign(availabilitySync, {
        plexSeasonsCache: {},
        plexEpisodeExistsCache: {},
        plexMetadataCache: {},
        plexRatingKeyProbeCache: {},
        jellyfinSeasonsCache: {},
        jellyfinEpisodeExistsCache: {},
      });
    });

    it('does not keep a non-4K Plex show whose only episodes are ignored', async () => {
      configurePlex();
      getSettings().main.ignoredPathPatterns = ['placeholders/'];

      const media = new Media();
      media.tmdbId = 4002;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.ratingKey = 'plex-ignored-show-rk';
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.UNKNOWN,
        }),
      ];

      getMetadataImpl = async (key: string) => {
        if (key === 'plex-ignored-show-rk') {
          return fakePlexShow('plex-ignored-show-rk');
        }

        throw new Error('404');
      };

      getChildrenMetadataImpl = async (key: string) => {
        if (key === 'plex-ignored-show-rk') {
          return [fakePlexSeason(1, 'plex-ignored-show-s1-rk')];
        }

        if (key === 'plex-ignored-show-s1-rk') {
          return [
            {
              ...fakePlexEpisodes(1)[0],
              Media: [
                fakePlexMedia(
                  '/library/shows/placeholders/Test Show/Season 01/S01E01.mkv',
                  1920,
                  '1080'
                ),
              ],
            },
          ];
        }

        return [];
      };

      const sync = availabilitySync as unknown as {
        plexClient: PlexAPI;
        enable4kShow: boolean;
        mediaExistsInPlex: (
          media: Media,
          is4k: boolean
        ) => Promise<{
          existsInPlex: boolean;
          seasonsMap?: Map<number, boolean>;
        }>;
      };

      sync.plexClient = new PlexAPI({ plexToken: 'test-plex-token' });
      sync.enable4kShow = false;

      const result = await sync.mediaExistsInPlex(media, false);

      assert.strictEqual(result.existsInPlex, false);
      assert.strictEqual(result.seasonsMap?.size ?? 0, 0);
    });

    const jellyfinSync = availabilitySync as unknown as {
      jellyfinClient: JellyfinAPI;
      enable4kMovie: boolean;
      enable4kShow: boolean;
      mediaExistsInJellyfin: (
        media: Media,
        is4k: boolean
      ) => Promise<{
        existsInJellyfin: boolean;
        seasonsMap?: Map<number, boolean>;
      }>;
    };

    // Seerr tracks season 1 as available. Jellyfin lists one season per path,
    // each holding a single episode with that file path (null: no media
    // source info).
    async function checkJellyfinShow(
      tmdbId: number,
      episodePaths: (string | null)[],
      {
        is4k = false,
        patterns = ['placeholders/'],
        width = 1920,
        unnumberedSeasons = false,
      } = {}
    ) {
      configureJellyfin();
      getSettings().main.ignoredPathPatterns = patterns;

      const showId = `jellyfin-ignored-show-${tmdbId}`;
      const seasonId = (index: number) => `${showId}-s${index + 1}`;

      const media = new Media();
      media.tmdbId = tmdbId;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.status4k = is4k ? MediaStatus.AVAILABLE : MediaStatus.UNKNOWN;
      media[is4k ? 'jellyfinMediaId4k' : 'jellyfinMediaId'] = showId;
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: media.status4k,
        }),
      ];

      getItemDataImpl = async (id: string) =>
        id === showId ? fakeJellyfinShow(showId, String(tmdbId)) : undefined;
      getSeasonsImpl = async (seriesID: string) =>
        seriesID === showId
          ? episodePaths.map((_, i) => ({
              ...fakeJellyfinSeason(i + 1, seasonId(i)),
              ...(unnumberedSeasons && { IndexNumber: undefined }),
            }))
          : [];
      getEpisodesImpl = async (_seriesID: string, id: string) => {
        const index = episodePaths.findIndex((_, i) => seasonId(i) === id);
        if (index === -1) {
          return [];
        }

        const path = episodePaths[index];
        return [
          {
            ...fakeJellyfinEpisodes(1)[0],
            Id: `${id}-e1`,
            ...(path && {
              MediaSources: [fakeJellyfinMediaSource(path, width)],
            }),
          } as JellyfinLibraryItemExtended,
        ];
      };

      jellyfinSync.jellyfinClient = new JellyfinAPI(
        'http://localhost',
        'test-api-key',
        'test-device-id'
      );

      return jellyfinSync.mediaExistsInJellyfin(media, is4k);
    }

    async function jellyfinShowExists(
      ...args: Parameters<typeof checkJellyfinShow>
    ): Promise<boolean> {
      return (await checkJellyfinShow(...args)).existsInJellyfin;
    }

    it('keeps a Jellyfin show when an untracked season still has unignored episodes', async () => {
      assert.strictEqual(
        await jellyfinShowExists(4100, [
          '/tv/placeholders/Test Show/S01E01.mkv',
          '/tv/Test Show/S02E01.mkv',
        ]),
        true
      );
    });

    it('does not keep a Jellyfin show whose only episodes are ignored', async () => {
      assert.strictEqual(
        await jellyfinShowExists(4101, [
          '/tv/placeholders/Test Show/S01E01.mkv',
        ]),
        false
      );
    });

    it('keeps a Jellyfin show when Jellyfin lists no seasons', async () => {
      assert.strictEqual(await jellyfinShowExists(4102, []), true);
    });

    it('keeps a Jellyfin show whose episodes have no media source info', async () => {
      assert.strictEqual(await jellyfinShowExists(4104, [null]), true);
    });

    it('keeps a Jellyfin show when its seasons are unnumbered', async () => {
      assert.strictEqual(
        await jellyfinShowExists(
          4105,
          ['/tv/placeholders/Test Show/S01E01.mkv', '/tv/Test Show/S02E01.mkv'],
          { unnumberedSeasons: true }
        ),
        true
      );
    });

    it('keeps a 4K Jellyfin season without a reported width when no patterns are set', async () => {
      const { seasonsMap } = await checkJellyfinShow(
        4106,
        ['/tv/Test Show/S01E01.mkv'],
        { is4k: true, patterns: [], width: 0 }
      );
      assert.strictEqual(seasonsMap?.get(1), true);
    });

    it('keeps a 4K Jellyfin season without a reported width when no path matched', async () => {
      const { seasonsMap } = await checkJellyfinShow(
        4107,
        ['/tv/Test Show/S01E01.mkv'],
        { is4k: true, width: 0 }
      );
      assert.strictEqual(seasonsMap?.get(1), true);
    });

    it('keeps a Jellyfin movie without media source info', async () => {
      configureJellyfin();

      const media = new Media();
      media.tmdbId = 4103;
      media.mediaType = MediaType.MOVIE;
      media.status = MediaStatus.AVAILABLE;
      media.jellyfinMediaId = 'jellyfin-no-sources-movie';

      getItemDataImpl = async (id: string) =>
        id === 'jellyfin-no-sources-movie'
          ? fakeJellyfinMovie(id, '4103')
          : undefined;

      jellyfinSync.jellyfinClient = new JellyfinAPI(
        'http://localhost',
        'test-api-key',
        'test-device-id'
      );

      const { existsInJellyfin } = await jellyfinSync.mediaExistsInJellyfin(
        media,
        false
      );
      assert.strictEqual(existsInJellyfin, true);
    });

    function newJellyfinClient(): JellyfinAPI {
      return new JellyfinAPI(
        'http://localhost',
        'test-api-key',
        'test-device-id'
      );
    }

    // One tracked season 1 in both tiers, sharing one Jellyfin item
    function jellyfinShowMedia(tmdbId: number, showId: string): Media {
      const media = new Media();
      media.tmdbId = tmdbId;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.status4k = MediaStatus.AVAILABLE;
      media.jellyfinMediaId = showId;
      media.jellyfinMediaId4k = showId;
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.AVAILABLE,
        }),
      ];
      return media;
    }

    it('caches a failed Jellyfin episode lookup as existing, as upstream does', async () => {
      configureJellyfin();
      getSettings().main.ignoredPathPatterns = [];

      const showId = 'jellyfin-flaky-show-4108';
      const media = jellyfinShowMedia(4108, showId);
      let episodeCalls = 0;

      getItemDataImpl = async (id: string) =>
        id === showId ? fakeJellyfinShow(showId, '4108') : undefined;
      getSeasonsImpl = async () => [fakeJellyfinSeason(1, `${showId}-s1`)];
      getEpisodesImpl = async () => {
        episodeCalls += 1;
        if (episodeCalls === 1) {
          throw new Error('timeout');
        }
        return [];
      };
      jellyfinSync.jellyfinClient = newJellyfinClient();

      await jellyfinSync.mediaExistsInJellyfin(media, false);
      const { seasonsMap } = await jellyfinSync.mediaExistsInJellyfin(
        media,
        true
      );

      assert.strictEqual(seasonsMap?.get(1), true);
      assert.strictEqual(episodeCalls, 1);
    });

    it('drops non-4K Jellyfin movie availability when only its 1080p file is ignored', async () => {
      configureJellyfin();
      getSettings().main.ignoredPathPatterns = ['placeholders/'];
      jellyfinSync.enable4kMovie = true;

      const media = new Media();
      media.tmdbId = 4109;
      media.mediaType = MediaType.MOVIE;
      media.status = MediaStatus.AVAILABLE;
      media.jellyfinMediaId = 'jellyfin-mixed-4109';

      getItemDataImpl = async (id: string) =>
        id === 'jellyfin-mixed-4109'
          ? fakeJellyfinMovie(id, '4109', [
              fakeJellyfinMediaSource(
                '/movies/placeholders/Test Movie.mkv',
                1920
              ),
              fakeJellyfinMediaSource('/movies/Test Movie-4k.mkv', 3840),
            ])
          : undefined;
      jellyfinSync.jellyfinClient = newJellyfinClient();

      try {
        const { existsInJellyfin } = await jellyfinSync.mediaExistsInJellyfin(
          media,
          false
        );
        assert.strictEqual(existsInJellyfin, false);
      } finally {
        jellyfinSync.enable4kMovie = false;
      }
    });

    // The patterns Agregarr sets on Seerr through the settings API
    const agregarrPatterns = [
      String.raw`\{edition-(Trailer|Placeholder|Coming Soon)\}\.mp4$`,
      String.raw`Season 00/S00E00\.Trailer\.mp4$`,
    ];

    it("drops 4K Jellyfin movie availability when only Agregarr's 1080p trailer remains", async () => {
      configureJellyfin();
      getSettings().main.ignoredPathPatterns = agregarrPatterns;

      const media = new Media();
      media.tmdbId = 4112;
      media.mediaType = MediaType.MOVIE;
      media.status4k = MediaStatus.AVAILABLE;
      media.jellyfinMediaId4k = 'jellyfin-placeholder-4112';

      getItemDataImpl = async (id: string) =>
        id === 'jellyfin-placeholder-4112'
          ? fakeJellyfinMovie(id, '4112', [
              fakeJellyfinMediaSource(
                '/movies/Up Movie (2027)/Up Movie (2027) {tmdb-4112} {edition-Trailer}.mp4',
                1920
              ),
            ])
          : undefined;
      jellyfinSync.jellyfinClient = newJellyfinClient();

      const { existsInJellyfin } = await jellyfinSync.mediaExistsInJellyfin(
        media,
        true
      );
      assert.strictEqual(existsInJellyfin, false);
    });

    it("drops 4K Jellyfin show availability when only Agregarr's Season 00 trailer remains", async () => {
      configureJellyfin();
      getSettings().main.ignoredPathPatterns = agregarrPatterns;

      const showId = 'jellyfin-placeholder-show-4113';
      const media = jellyfinShowMedia(4113, showId);

      getItemDataImpl = async (id: string) =>
        id === showId ? fakeJellyfinShow(showId, '4113') : undefined;
      getSeasonsImpl = async () => [fakeJellyfinSeason(0, `${showId}-s0`)];
      getEpisodesImpl = async () => [
        {
          ...fakeJellyfinEpisodes(1)[0],
          MediaSources: [
            fakeJellyfinMediaSource(
              '/tv/Up Show (2027)/Season 00/S00E00.Trailer.mp4',
              1920
            ),
          ],
        } as JellyfinLibraryItemExtended,
      ];
      jellyfinSync.jellyfinClient = newJellyfinClient();

      const { existsInJellyfin } = await jellyfinSync.mediaExistsInJellyfin(
        media,
        true
      );
      assert.strictEqual(existsInJellyfin, false);
    });

    it('keeps a Jellyfin show with empty seasons when no pattern matched', async () => {
      configureJellyfin();
      getSettings().main.ignoredPathPatterns = ['nomatch-xyz/'];

      const showId = 'jellyfin-empty-show-4110';
      const media = jellyfinShowMedia(4110, showId);

      getItemDataImpl = async (id: string) =>
        id === showId ? fakeJellyfinShow(showId, '4110') : undefined;
      getSeasonsImpl = async () => [fakeJellyfinSeason(1, `${showId}-s1`)];
      getEpisodesImpl = async () => [];
      jellyfinSync.jellyfinClient = newJellyfinClient();

      const { existsInJellyfin } = await jellyfinSync.mediaExistsInJellyfin(
        media,
        false
      );
      assert.strictEqual(existsInJellyfin, true);
    });

    it('keeps a non-4K Plex show with empty seasons when no pattern matched', async () => {
      configurePlex();
      getSettings().main.ignoredPathPatterns = ['nomatch-xyz/'];

      const media = new Media();
      media.tmdbId = 4111;
      media.mediaType = MediaType.TV;
      media.status = MediaStatus.AVAILABLE;
      media.ratingKey = 'plex-empty-show-rk';
      media.seasons = [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.AVAILABLE,
          status4k: MediaStatus.UNKNOWN,
        }),
      ];

      getMetadataImpl = async (key: string) => {
        if (key === 'plex-empty-show-rk') {
          return fakePlexShow('plex-empty-show-rk');
        }
        throw new Error('404');
      };
      getChildrenMetadataImpl = async (key: string) =>
        key === 'plex-empty-show-rk'
          ? [fakePlexSeason(1, 'plex-empty-show-s1-rk')]
          : [];

      const sync = availabilitySync as unknown as {
        plexClient: PlexAPI;
        enable4kShow: boolean;
        mediaExistsInPlex: (
          media: Media,
          is4k: boolean
        ) => Promise<{ existsInPlex: boolean }>;
      };
      sync.plexClient = new PlexAPI({ plexToken: 'test-plex-token' });
      sync.enable4kShow = false;

      const { existsInPlex } = await sync.mediaExistsInPlex(media, false);
      assert.strictEqual(existsInPlex, true);
    });

    // A shared Jellyfin item with 4K detection on, whose seasons hold one
    // episode per [path, width] source
    async function checkJellyfin4kShow(
      tmdbId: number,
      seasonEpisodes: Record<number, [string, number][]>,
      is4k: boolean,
      trackedSeasons = [1]
    ) {
      configureJellyfin();
      getSettings().main.ignoredPathPatterns = ['placeholders/'];
      jellyfinSync.enable4kShow = true;

      const showId = `jellyfin-4k-show-${tmdbId}`;
      const media = jellyfinShowMedia(tmdbId, showId);
      media.seasons = trackedSeasons.map(
        (seasonNumber) =>
          new Season({
            seasonNumber,
            status: MediaStatus.AVAILABLE,
            status4k: MediaStatus.AVAILABLE,
          })
      );
      const seasonId = (n: number) => `${showId}-s${n}`;

      getItemDataImpl = async (id: string) =>
        id === showId ? fakeJellyfinShow(showId, String(tmdbId)) : undefined;
      getSeasonsImpl = async () =>
        Object.keys(seasonEpisodes).map((n) =>
          fakeJellyfinSeason(Number(n), seasonId(Number(n)))
        );
      getEpisodesImpl = async (_seriesID: string, id: string) => {
        const entry = Object.entries(seasonEpisodes).find(
          ([n]) => seasonId(Number(n)) === id
        );
        return (entry?.[1] ?? []).map(
          ([path, width], i) =>
            ({
              ...fakeJellyfinEpisodes(i + 1)[i],
              Id: `${id}-e${i + 1}`,
              MediaSources: [fakeJellyfinMediaSource(path, width)],
            }) as JellyfinLibraryItemExtended
        );
      };
      jellyfinSync.jellyfinClient = newJellyfinClient();

      try {
        return await jellyfinSync.mediaExistsInJellyfin(media, is4k);
      } finally {
        jellyfinSync.enable4kShow = false;
      }
    }

    it('drops a 4K Jellyfin season when its only 4K file is ignored and another episode is 1080p', async () => {
      const { seasonsMap } = await checkJellyfin4kShow(
        4114,
        {
          1: [
            ['/tv/placeholders/Show/Season 01/S01E01.mkv', 3840],
            ['/tv/Show/Season 01/S01E02.mkv', 1920],
          ],
        },
        true
      );
      assert.strictEqual(seasonsMap?.get(1), undefined);
    });

    it('drops 4K Jellyfin show availability when only 1080p files remain in other seasons', async () => {
      const { existsInJellyfin } = await checkJellyfin4kShow(
        4115,
        {
          1: [['/tv/placeholders/Show/Season 01/S01E01.mkv', 3840]],
          2: [['/tv/Show/Season 02/S02E01.mkv', 1920]],
        },
        true
      );
      assert.strictEqual(existsInJellyfin, false);
    });

    it('drops 4K Jellyfin show availability when a tracked season only has 1080p files left', async () => {
      const { existsInJellyfin, seasonsMap } = await checkJellyfin4kShow(
        4117,
        {
          1: [['/tv/placeholders/Show/Season 01/S01E01.mkv', 3840]],
          2: [['/tv/Show/Season 02/S02E01.mkv', 1920]],
        },
        true,
        [1, 2]
      );
      assert.strictEqual(existsInJellyfin, false);
      assert.strictEqual(seasonsMap?.size, 0);
    });

    it('keeps the non-4K Jellyfin show tier when real 1080p files remain in other seasons', async () => {
      const { existsInJellyfin } = await checkJellyfin4kShow(
        4116,
        {
          1: [['/tv/placeholders/Show/Season 01/S01E01.mkv', 1920]],
          2: [['/tv/Show/Season 02/S02E01.mkv', 1920]],
        },
        false
      );
      assert.strictEqual(existsInJellyfin, true);
    });
  });
});
