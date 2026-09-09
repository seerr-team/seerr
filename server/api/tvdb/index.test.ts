import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';

import ExternalAPI from '@server/api/externalapi';
import type TheMovieDb from '@server/api/themoviedb';
import type {
  TmdbSeasonWithEpisodes,
  TmdbTvDetails,
} from '@server/api/themoviedb/interfaces';
import Tvdb from '@server/api/tvdb';

type ApiMethod = (...args: unknown[]) => Promise<unknown>;

const tmdbShow = {
  id: 87012,
  name: 'The Great British Bake Off',
  external_ids: { tvdb_id: 184871 },
  seasons: [],
} as unknown as TmdbTvDetails;

const tmdbSeason = {
  id: 1,
  name: 'Season 1',
  season_number: 1,
  episodes: [],
} as unknown as TmdbSeasonWithEpisodes;

function tvdbWithFailingLogin(): Tvdb {
  mock.method(
    ExternalAPI.prototype as unknown as { post: ApiMethod },
    'post',
    async () => {
      throw new Error('connect ECONNREFUSED');
    }
  );

  const tvdb = new Tvdb();
  const tmdb = (tvdb as unknown as { tmdb: TheMovieDb }).tmdb;

  mock.method(tmdb, 'getTvShow', async () => tmdbShow);
  mock.method(tmdb, 'getTvSeason', async () => tmdbSeason);

  return tvdb;
}

describe('Tvdb TMDB fallback', () => {
  afterEach(() => mock.restoreAll());

  it('returns the TMDB show when TheTVDB is unreachable', async () => {
    const tvdb = tvdbWithFailingLogin();

    assert.strictEqual(await tvdb.getTvShow({ tvId: 87012 }), tmdbShow);
  });

  it('returns the TMDB season when TheTVDB is unreachable', async () => {
    const tvdb = tvdbWithFailingLogin();

    assert.strictEqual(
      await tvdb.getTvSeason({ tvId: 87012, seasonNumber: 1 }),
      tmdbSeason
    );
  });
});

const gbboExtended = {
  data: {
    id: 184871,
    name: 'The Great British Bake Off',
    remoteIds: [
      { id: 'tt1877368', type: 2, sourceName: 'IMDB' },
      { id: '87012', type: 12, sourceName: 'TheMovieDB.com' },
      { id: '2950', type: 19, sourceName: 'TV Maze' },
    ],
  },
};

function seriesResult(id: number, name = 'Series') {
  return { series: { id, name } };
}

function stubApi(routes: Record<string, unknown>) {
  mock.method(
    ExternalAPI.prototype as unknown as { post: ApiMethod },
    'post',
    async () => ({ data: { token: 'test-token' } })
  );

  return mock.method(
    ExternalAPI.prototype as unknown as { get: ApiMethod },
    'get',
    async (endpoint: string) => {
      if (!(endpoint in routes)) {
        throw new Error(`Unstubbed TVDB endpoint: ${endpoint}`);
      }

      const route = routes[endpoint];

      if (route instanceof Error) {
        throw route;
      }

      return route;
    }
  ).mock;
}

describe('Tvdb resolveTvdbId', () => {
  afterEach(() => mock.restoreAll());

  it('resolves a series whose remote IDs contain the TMDB series ID', async () => {
    stubApi({
      '/search/remoteid/87012': {
        data: [
          { people: { id: 277107, name: 'Tomokazu Sugita' } },
          seriesResult(184871, 'The Great British Bake Off'),
          { movie: { id: 152027, name: 'Il va pleuvoir sur Conakry' } },
        ],
      },
      '/series/184871/extended': gbboExtended,
    });

    assert.strictEqual(await new Tvdb().resolveTvdbId(87012), 184871);
  });

  it('rejects a series that matched on another source ID space', async () => {
    stubApi({
      '/search/remoteid/2950': { data: [seriesResult(184871)] },
      '/series/184871/extended': gbboExtended,
    });

    assert.strictEqual(await new Tvdb().resolveTvdbId(2950), null);
  });

  it('rejects a match on a TMDB source type other than series', async () => {
    stubApi({
      '/search/remoteid/87012': { data: [seriesResult(184871)] },
      '/series/184871/extended': {
        data: {
          id: 184871,
          remoteIds: [
            { id: '87012', type: 10, sourceName: 'TheMovieDB.com' },
            { id: '87012', type: 15, sourceName: 'TheMovieDB.com' },
          ],
        },
      },
    });

    assert.strictEqual(await new Tvdb().resolveTvdbId(87012), null);
  });

  it('returns null when more than one series matches', async () => {
    const remoteIds = [{ id: '87012', type: 12, sourceName: 'TheMovieDB.com' }];

    stubApi({
      '/search/remoteid/87012': {
        data: [seriesResult(184871), seriesResult(999999)],
      },
      '/series/184871/extended': { data: { id: 184871, remoteIds } },
      '/series/999999/extended': { data: { id: 999999, remoteIds } },
    });

    assert.strictEqual(await new Tvdb().resolveTvdbId(87012), null);
  });

  it('returns null instead of throwing when the lookup fails', async () => {
    stubApi({ '/search/remoteid/87012': new Error('connect ECONNREFUSED') });

    assert.strictEqual(await new Tvdb().resolveTvdbId(87012), null);
  });
});
