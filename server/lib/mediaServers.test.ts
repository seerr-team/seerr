import animeList from '@server/api/animelist';
import PlexTvAPI from '@server/api/plextv';
import { MediaStatus, MediaType } from '@server/constants/media';
import { MediaServerType } from '@server/constants/server';
import { getRepository } from '@server/datasource';
import Media from '@server/entity/Media';
import availabilitySync from '@server/lib/availabilitySync';
import mediaServerNotifier from '@server/lib/mediaServerNotifier';
import { jellyfinFullScanner } from '@server/lib/scanners/jellyfin';
import { plexFullScanner } from '@server/lib/scanners/plex';
import type {
  AdditionalMediaServer,
  Library,
  RadarrSettings,
  SonarrSettings,
} from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import { setupTestDb } from '@server/test/db';
import type { FakeServer } from '@server/test/fakeServer';
import { startFakeServer } from '@server/test/fakeServer';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

mock.method(animeList, 'sync', async () => undefined);

const TMDB_SHOW = {
  id: 200,
  name: 'Split Show',
  seasons: [1, 2].map((season_number) => ({ season_number, episode_count: 1 })),
  external_ids: { tvdb_id: 300 },
  keywords: { results: [] },
};

for (const { tmdb } of [
  plexFullScanner,
  jellyfinFullScanner,
  availabilitySync,
]) {
  Object.defineProperty(tmdb, 'getTvShowForScan', {
    value: async () => TMDB_SHOW,
    configurable: true,
  });
}

// Do not wait between bundles
Object.defineProperty(jellyfinFullScanner, 'updateRate', { value: 0 });

setupTestDb();

const MOVIES: Library = {
  id: '1',
  name: 'Movies',
  enabled: true,
  type: 'movie',
};
const SHOWS: Library = { id: '2', name: 'Shows', enabled: true, type: 'show' };
const DISABLED: Library = {
  id: '3',
  name: 'Kids',
  enabled: false,
  type: 'movie',
};

const PLEX_FILE = [{ width: 1920, videoResolution: '1080' }];
const JELLYFIN_FILE = [{ MediaStreams: [{ Type: 'Video', Width: 1920 }] }];

const container = (value: object) => ({ MediaContainer: value });

const plexMovie = (ratingKey: string, tmdbId: number) => ({
  ratingKey,
  title: `Movie ${tmdbId}`,
  type: 'movie',
  guid: `tmdb://${tmdbId}`,
  addedAt: 1,
  Media: PLEX_FILE,
});

const plexRoutes = (items: ReturnType<typeof plexMovie>[]) => ({
  '/library/sections': container({ Directory: [] }),
  '/library/sections/1/all': container({
    totalSize: items.length,
    Metadata: items,
  }),
  '/library/sections/2/all': container({ totalSize: 0, Metadata: [] }),
  ...Object.fromEntries(
    items.map((item) => [
      `/library/metadata/${item.ratingKey}`,
      container({ Metadata: [item] }),
    ])
  ),
});

const additionalServer = (
  fake: FakeServer,
  overrides: Partial<AdditionalMediaServer> = {}
): AdditionalMediaServer => ({
  id: 'second',
  type: MediaServerType.PLEX,
  name: 'Second',
  serverId: 'second-machine',
  ip: '127.0.0.1',
  port: fake.port,
  useSsl: false,
  urlBase: '',
  externalUrl: '',
  token: '',
  libraries: [MOVIES, SHOWS],
  ...overrides,
});

const findMedia = (tmdbId: number, mediaType = MediaType.MOVIE) =>
  getRepository(Media).findOneOrFail({ where: { tmdbId, mediaType } });

describe('Multiple media servers', () => {
  let primary: FakeServer;
  let second: FakeServer;
  let third: FakeServer;

  beforeEach(async () => {
    [primary, second, third] = await Promise.all([
      startFakeServer(),
      startFakeServer(),
      startFakeServer(),
    ]);

    const settings = getSettings();
    settings.main.mediaServerType = MediaServerType.PLEX;
    settings.plex = {
      name: 'Primary',
      machineId: 'primary-machine',
      ip: '127.0.0.1',
      port: primary.port,
      useSsl: false,
      libraries: [MOVIES, SHOWS, DISABLED],
    };
    settings.mediaServers = [];
    settings.radarr = [];
    settings.sonarr = [];
  });

  afterEach(async () => {
    await Promise.all([primary.close(), second.close(), third.close()]);
  });

  describe('scanning', () => {
    it('records which server has a title without mixing up their item IDs', async () => {
      // Plex rating keys are small numbers, so servers do reuse them
      primary.routes = plexRoutes([plexMovie('7', 101)]);
      second.routes = plexRoutes([plexMovie('7', 102), plexMovie('8', 101)]);
      getSettings().mediaServers = [
        additionalServer(second, { token: 'second-token' }),
      ];

      await plexFullScanner.run();

      const both = await findMedia(101);
      assert.equal(both.status, MediaStatus.AVAILABLE);
      assert.equal(both.ratingKey, '7');
      assert.deepEqual(both.plexRatingKeys, ['7']);
      assert.deepEqual(both.mediaServerItems, [
        { serverId: 'second', itemId: '8', is4k: false },
      ]);

      const onlySecond = await findMedia(102);
      assert.equal(onlySecond.status, MediaStatus.AVAILABLE);
      assert.equal(onlySecond.ratingKey, null);
      assert.equal(onlySecond.mediaUrl, undefined);
      assert.deepEqual(onlySecond.mediaServerLinks, [
        {
          serverName: 'Second',
          url: 'https://app.plex.tv/desktop#!/server/second-machine/details?key=%2Flibrary%2Fmetadata%2F7',
          iOSUrl:
            'plex://preplay/?metadataKey=%2Flibrary%2Fmetadata%2F7&server=second-machine',
          is4k: false,
        },
      ]);

      assert.equal(primary.headers[0]['x-plex-token'], '1234');
      assert.equal(second.headers[0]['x-plex-token'], 'second-token');
    });

    it('still scans the other servers when one is unreachable', async () => {
      primary.isDown = true;
      second.isDown = true;
      third.routes = plexRoutes([plexMovie('9', 103)]);
      getSettings().mediaServers = [
        additionalServer(second),
        additionalServer(third, { id: 'third' }),
      ];

      await plexFullScanner.run();

      assert.equal((await findMedia(103)).status, MediaStatus.AVAILABLE);
      assert.equal(plexFullScanner.status().running, false);
    });
  });

  describe('a show split over Plex and Jellyfin', () => {
    beforeEach(async () => {
      const show = {
        ratingKey: '20',
        title: 'Split Show',
        type: 'show',
        guid: 'tmdb://200',
        addedAt: 1,
        Children: { Metadata: [{ ratingKey: '21', index: 1 }] },
      };

      primary.routes = {
        ...plexRoutes([]),
        '/library/sections/2/all': container({
          totalSize: 1,
          Metadata: [show],
        }),
        '/library/metadata/20': container({ Metadata: [show] }),
        '/library/metadata/20/children': container({
          Metadata: show.Children.Metadata,
        }),
        '/library/metadata/21/children': container({
          Metadata: [{ ratingKey: '22', Media: PLEX_FILE }],
        }),
      };
      second.routes = {
        '/Items': {
          Items: [
            {
              Id: 'show-id',
              Name: 'Split Show',
              Type: 'Series',
              ProviderIds: { Tmdb: '200' },
            },
          ],
        },
        '/Shows/show-id/Seasons': {
          Items: [{ Id: 'season-2', IndexNumber: 2 }],
        },
        '/Shows/show-id/Episodes': {
          Items: [
            { Id: 'ep', SeasonId: 'season-2', MediaSources: JELLYFIN_FILE },
          ],
        },
      };
      getSettings().mediaServers = [
        additionalServer(second, {
          type: MediaServerType.JELLYFIN,
          token: 'api-key',
          libraries: [SHOWS],
        }),
      ];

      await plexFullScanner.run();
      await jellyfinFullScanner.run();
    });

    const statuses = async () => {
      const media = await findMedia(200, MediaType.TV);
      return [
        media.status,
        ...media.seasons
          .sort((a, b) => a.seasonNumber - b.seasonNumber)
          .map((season) => season.status),
      ];
    };

    it('is fully available once both servers are scanned', async () => {
      assert.deepEqual(await statuses(), [
        MediaStatus.AVAILABLE,
        MediaStatus.AVAILABLE,
        MediaStatus.AVAILABLE,
      ]);
      assert.match(second.headers[0].authorization ?? '', /Token="api-key"/);

      await availabilitySync.run();

      assert.deepEqual(await statuses(), [
        MediaStatus.AVAILABLE,
        MediaStatus.AVAILABLE,
        MediaStatus.AVAILABLE,
      ]);
    });

    it('keeps its seasons while the additional server is unreachable', async () => {
      second.isDown = true;

      await availabilitySync.run();

      assert.deepEqual(await statuses(), [
        MediaStatus.AVAILABLE,
        MediaStatus.AVAILABLE,
        MediaStatus.AVAILABLE,
      ]);
    });

    it('loses only the season that disappeared', async () => {
      second.routes = { '/Items': { Items: [] } };

      await availabilitySync.run();

      assert.deepEqual(await statuses(), [
        MediaStatus.PARTIALLY_AVAILABLE,
        MediaStatus.AVAILABLE,
        MediaStatus.DELETED,
      ]);
    });
  });

  describe('availability of movies', () => {
    beforeEach(async () => {
      primary.routes = plexRoutes([plexMovie('7', 101)]);
      second.routes = plexRoutes([plexMovie('8', 101)]);
      getSettings().mediaServers = [additionalServer(second)];
      await plexFullScanner.run();
    });

    it('stays available until it is gone from every server', async () => {
      primary.routes = plexRoutes([]);
      await availabilitySync.run();
      assert.equal((await findMedia(101)).status, MediaStatus.AVAILABLE);

      second.routes = plexRoutes([]);
      await availabilitySync.run();
      const media = await findMedia(101);
      assert.equal(media.status, MediaStatus.DELETED);
      assert.equal(media.mediaServerItems, null);
    });

    it('ignores servers that were removed from the settings', async () => {
      primary.routes = plexRoutes([]);
      getSettings().mediaServers = [];

      await availabilitySync.run();

      assert.equal((await findMedia(101)).status, MediaStatus.DELETED);
    });
  });

  describe('finished downloads', () => {
    let radarr: FakeServer;
    let sonarr: FakeServer;

    const refreshes = (fake: FakeServer) =>
      fake.requests.filter((request) => /refresh/i.test(request)).sort();

    beforeEach(async () => {
      [radarr, sonarr] = await Promise.all([
        startFakeServer({ '/api/v3/history/since': [] }),
        startFakeServer({ '/api/v3/history/since': [] }),
      ]);
      primary.routes = {
        '/library/sections/1/refresh': {},
        '/library/sections/2/refresh': {},
      };
      second.routes = primary.routes;
      third.routes = { '/Items/1/Refresh': {}, '/Items/2/Refresh': {} };

      const settings = getSettings();
      // Scanning is off on purpose: it must not turn notifications off
      const dvr = { hostname: '127.0.0.1', apiKey: 'key', syncEnabled: false };
      settings.radarr = [
        { ...dvr, id: 0, name: 'Radarr', port: radarr.port },
      ] as RadarrSettings[];
      settings.sonarr = [
        { ...dvr, id: 0, name: 'Sonarr', port: sonarr.port },
      ] as SonarrSettings[];
      settings.mediaServers = [
        additionalServer(second),
        additionalServer(third, {
          id: 'third',
          type: MediaServerType.JELLYFIN,
          token: 'api-key',
        }),
      ];
    });

    afterEach(async () => {
      await Promise.all([radarr.close(), sonarr.close()]);
    });

    const addHistory = (fake: FakeServer, id: number, eventType: string) => {
      fake.routes['/api/v3/history/since'] = [
        ...(fake.routes['/api/v3/history/since'] as object[]),
        { id, eventType, date: new Date().toISOString() },
      ];
    };

    it('tells every server once about an imported movie', async () => {
      addHistory(radarr, 1, 'downloadFolderImported');
      await mediaServerNotifier.run();
      assert.deepEqual(refreshes(primary), [], 'old imports are not news');

      addHistory(radarr, 2, 'downloadFolderImported');
      await mediaServerNotifier.run();
      await mediaServerNotifier.run();

      assert.deepEqual(refreshes(primary), ['GET /library/sections/1/refresh']);
      assert.deepEqual(refreshes(second), ['GET /library/sections/1/refresh']);
      assert.deepEqual(
        refreshes(third).map((request) => request.split('?')[0]),
        ['POST /Items/1/Refresh', 'POST /Items/2/Refresh']
      );
    });

    it('refreshes the show libraries for an imported episode', async () => {
      await mediaServerNotifier.run();
      addHistory(sonarr, 1, 'downloadFolderImported');
      await mediaServerNotifier.run();

      assert.deepEqual(refreshes(primary), ['GET /library/sections/2/refresh']);
      assert.deepEqual(refreshes(second), ['GET /library/sections/2/refresh']);
      assert.equal(refreshes(third).length, 2);
    });

    it('ignores downloads that were only grabbed or failed', async () => {
      await mediaServerNotifier.run();
      addHistory(radarr, 1, 'grabbed');
      addHistory(radarr, 2, 'downloadFailed');
      await mediaServerNotifier.run();

      for (const fake of [primary, second, third]) {
        assert.deepEqual(refreshes(fake), []);
      }
    });

    it('notifies the reachable servers and retries the others', async () => {
      await mediaServerNotifier.run();
      second.isDown = true;
      addHistory(radarr, 1, 'downloadFolderImported');
      await mediaServerNotifier.run();

      assert.equal(refreshes(primary).length, 1);
      assert.equal(refreshes(third).length, 2);

      second.isDown = false;
      second.requests = [];
      await mediaServerNotifier.run();
      await mediaServerNotifier.run();

      assert.equal(refreshes(second).length, 1);
      assert.equal(refreshes(primary).length, 1);
    });
  });

  it('grants Plex access to users of an additional Plex server', async () => {
    mock.method(PlexTvAPI.prototype, 'getUsers', async () => ({
      MediaContainer: {
        User: ['second-machine', 'unrelated-machine'].map(
          (machineIdentifier, index) => ({
            $: { id: String(index + 1) },
            Server: [{ $: { machineIdentifier } }],
          })
        ),
      },
    }));
    const plexTv = new PlexTvAPI('token');

    assert.equal(await plexTv.checkUserAccess(1), false);

    getSettings().mediaServers = [additionalServer(second)];

    assert.equal(await plexTv.checkUserAccess(1), true);
    assert.equal(await plexTv.checkUserAccess(2), false);
  });
});
