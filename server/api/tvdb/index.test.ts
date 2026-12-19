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
