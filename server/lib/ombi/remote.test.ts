import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fetchHistory, readOmbi, validAddress } from './remote';
import { readExport, variantsFor } from './source';

const user = { id: 'a', userName: 'Taylor', userType: 2, providerUserId: '17' };
const common = {
  id: 1,
  requestedUserId: 'a',
  requestedUser: user,
  requestedDate: '2022-01-02T03:04:05Z',
  approved: true,
  available: false,
  denied: null,
};
const movie = {
  ...common,
  title: 'Movie',
  theMovieDbId: 41,
  imdbId: null,
  has4KRequest: true,
  requestedDate4k: '2022-01-03T03:04:05Z',
  approved4K: false,
  available4K: false,
  denied4K: true,
};
const child = {
  ...common,
  parentRequestId: 8,
  seasonRequests: [
    {
      childRequestId: 1,
      seasonNumber: 1,
      episodes: [{ requested: true }, { requested: false }],
    },
  ],
};
const show = {
  id: 8,
  title: 'Show',
  externalProviderId: 49,
  tvDbId: 17,
  imdbId: null,
  childRequests: [
    child,
    {
      ...child,
      id: 2,
      seasonRequests: [{ childRequestId: 2, seasonNumber: 2, episodes: [] }],
    },
  ],
};

// v1 identity does not expose provider IDs, v1 TV reports total=0,
// and the useful provider ID is on the nested requestedUser record.
function fixture(overrides: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = {
    requestretry: [],
    'identity/Users': [
      {
        id: 'a',
        userType: 2,
        userName: 'Taylor',
        emailAddress: 'private',
        claims: [],
      },
    ],
    'request/movie/total': 1,
    'request/tv/total': 1,
    'request/movie/50/0/1/0/0': { total: 1, collection: [movie] },
    'request/tv/50/0/1/0/0': { total: 0, collection: [show] },
    ...overrides,
  };
  return async (path: string) => {
    assert.ok(Object.hasOwn(data, path), path);
    return data[path];
  };
}
describe('Ombi v1 connector', () => {
  it('checks admin-only access before reading requests', async () => {
    await assert.rejects(
      fetchHistory(fixture({ requestretry: {} }), true),
      /access/
    );
    assert.deepEqual(await fetchHistory(fixture(), true), {
      movies: 1,
      shows: 1,
    });
  });
  it('projects only history, preserving children, provider IDs and separate 4K states', async () => {
    const result = await fetchHistory(fixture(), false);
    assert.ok(result.source);
    assert.ok(!result.source.includes('private'));
    const { users, movies, shows, seasons } = readExport(result.source, true);
    assert.equal(users.get('a')?.providerId, '17');
    assert.equal(shows.size, 2);
    assert.equal(seasons.get(1)?.[0].requested, 1);
    assert.equal(seasons.get(2)?.[0].episodes, 0);
    const item = movies.get(1);
    assert.ok(item);
    assert.deepEqual(
      variantsFor(item).map((r) => [r.is4k, r.date, r.denied]),
      [
        [false, common.requestedDate, null],
        [true, movie.requestedDate4k, 1],
      ]
    );
  });
  it('checks exact and partial pages, rejects duplicates, short pages and changed totals', async () => {
    const collection = Array.from({ length: 50 }, (_, i) => ({
      ...movie,
      id: i + 1,
    }));
    const page = (last: unknown[]) =>
      fixture({
        'request/movie/total': 51,
        'request/movie/50/0/1/0/0': { total: 51, collection },
        'request/movie/50/50/1/0/0': { total: 51, collection: last },
      });
    const result = await fetchHistory(page([{ ...movie, id: 51 }]), false);
    assert.ok(result.source);
    assert.equal(readExport(result.source).movies.size, 51);
    await assert.rejects(fetchHistory(page([movie]), false), /incomplete/);
    await assert.rejects(fetchHistory(page([]), false), /incomplete/);
    const get = fixture();
    let calls = 0;
    await assert.rejects(
      fetchHistory(
        async (path) => (path === 'request/tv/total' ? ++calls : get(path)),
        false
      ),
      /incomplete/
    );
  });
  it('accepts standard-only history only for the verified pre-4K schema', async () => {
    const legacy = { ...common, title: 'Film', theMovieDbId: 41, imdbId: null };
    const get = (version: string, collection: unknown[] = [legacy]) =>
      fixture({
        'status/info': version,
        'request/movie/total': collection.length,
        'request/movie/50/0/1/0/0': { total: collection.length, collection },
      });
    const result = await fetchHistory(get('4.10.2'), false);
    assert.ok(result.source);
    const item = readExport(result.source).movies.get(1);
    assert.ok(item);
    assert.deepEqual(
      variantsFor(item).map((row) => row.is4k),
      [false]
    );
    await assert.rejects(fetchHistory(get('4.53.10'), false), /incomplete/);
    await assert.rejects(
      fetchHistory(get('4.10.2', [legacy, { ...movie, id: 2 }]), false),
      /incomplete/
    );
    await assert.rejects(
      fetchHistory(get('4.10.2', [{ ...legacy, approved4K: true }]), false)
    );
  });
  it('fails closed on missing 4K data, partial TV responses and mismatched owners', async () => {
    for (const malformed of [
      { ...movie, has4KRequest: undefined },
      { ...movie, requestedUserId: 'b' },
    ]) {
      await assert.rejects(
        fetchHistory(
          fixture({
            'request/movie/50/0/1/0/0': { total: 1, collection: [malformed] },
          }),
          false
        )
      );
    }
    for (const childRequests of [
      [],
      [child, child],
      [{ ...child, parentRequestId: 2 }],
      [{ ...child, seasonRequests: undefined }],
    ]) {
      await assert.rejects(
        fetchHistory(
          fixture({
            'request/tv/50/0/1/0/0': {
              total: 0,
              collection: [{ ...show, childRequests }],
            },
          }),
          false
        )
      );
    }
  });
  it('accepts private network addresses and requires TLS for public destinations', () => {
    for (const address of [
      '10.0.0.2',
      '172.17.0.2',
      '192.168.10.2',
      'fd12:3456::1',
    ])
      assert.ok(validAddress(address, false));
    for (const address of [
      '127.0.0.1',
      '169.254.169.254',
      '0.0.0.0',
      '224.1.1.1',
      '::1',
      '::ffff:7f00:1',
      'fe80::1',
      'fd00:ec2::254',
      '2002:7f00:1::',
    ])
      assert.ok(!validAddress(address, true));
    assert.ok(!validAddress('1.1.1.1', false));
    assert.ok(validAddress('1.1.1.1', true));
  });
  it('rejects unsafe URLs before making any outbound request', async () => {
    for (const url of [
      'file:///tmp/test',
      'http://127.1',
      'http://[::1]',
      'https://169.254.169.254',
      'http://user:pass@10.0.0.1',
      'http://10.0.0.1:2375',
      'http://10.0.0.1/#test',
      'http://10.0.0.1/?apikey=abc',
      'http://10.0.0.1/../other',
      'http://10.0.0.1/%2e%2e',
    ]) {
      await assert.rejects(readOmbi(url, 'unused', true), /address/);
    }
  });
});
