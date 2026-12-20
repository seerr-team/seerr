import { ombiFileLimit } from '@server/constants/ombi';
import { lookup } from 'node:dns/promises';
import type { IncomingMessage } from 'node:http';
import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { z } from 'zod';
import { ExportLimitError } from './source';

export class OmbiConnectionError extends Error {
  constructor(
    public readonly reason:
      | 'address'
      | 'access'
      | 'incomplete'
      | 'timeout'
      | 'unreachable'
  ) {
    super(reason);
  }
}

// Private LAN and Docker addresses are intentional. Never connect to the
// server itself via loopback, link-local metadata services, or transition IPs.
const private4 = new BlockList();
private4.addSubnet('10.0.0.0', 8);
private4.addSubnet('172.16.0.0', 12);
private4.addSubnet('192.168.0.0', 16);
const unsafe4 = new BlockList();
for (const [ip, bits] of [
  ['0.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const)
  unsafe4.addSubnet(ip, bits);
const private6 = new BlockList();
private6.addSubnet('fc00::', 7, 'ipv6');
const public6 = new BlockList();
public6.addSubnet('2000::', 3, 'ipv6');
const unsafe6 = new BlockList();
unsafe6.addSubnet('2001::', 23, 'ipv6');
unsafe6.addSubnet('2001:db8::', 32, 'ipv6');
unsafe6.addSubnet('2002::', 16, 'ipv6');
unsafe6.addSubnet('fd00:ec2::', 32, 'ipv6');

export function validAddress(ip: string, tls: boolean) {
  if (isIP(ip) === 4) return !unsafe4.check(ip) && (tls || private4.check(ip));
  return (
    isIP(ip) === 6 &&
    !unsafe6.check(ip, 'ipv6') &&
    (private6.check(ip, 'ipv6') || (tls && public6.check(ip, 'ipv6')))
  );
}

type Get = (path: string) => Promise<unknown>;

async function client(address: string, key: string): Promise<Get> {
  if (
    !URL.canParse(address) ||
    !/^https?:\/\/[^/]/i.test(address) ||
    address.split('/').some((part) => part === '.' || part === '..')
  )
    throw new OmbiConnectionError('address');
  const url = new URL(address);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    /[%?#@\\\s]/.test(address) ||
    !/^\/[a-zA-Z0-9._~/-]*$/.test(url.pathname) ||
    [2375, 2376].includes(Number(url.port)) ||
    (url.port && Number(url.port) < 1024 && !['80', '443'].includes(url.port))
  )
    throw new OmbiConnectionError('address');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const tls = url.protocol === 'https:';
  const deadline = Date.now() + 60000;
  const ip = isIP(host)
    ? host
    : await Promise.race([
        lookup(host, { all: true }).then((results) => {
          if (
            !results.length ||
            results.some((r) => !validAddress(r.address, tls))
          )
            throw new OmbiConnectionError('address');
          return results[0].address;
        }),
        new Promise<never>((_, reject) =>
          AbortSignal.timeout(10000).addEventListener(
            'abort',
            () => reject(new OmbiConnectionError('timeout')),
            { once: true }
          )
        ),
      ]);
  if (!validAddress(ip, tls)) throw new OmbiConnectionError('address');
  let budget = 64 * 1024 * 1024;
  return async (path) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new OmbiConnectionError('timeout');
    const signal = AbortSignal.timeout(Math.min(remaining, 10000));
    // No shared Axios interceptors, cookies, proxies, DNS re-resolution or redirects.
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = (tls ? https : http)(
        {
          hostname: ip,
          port: url.port || undefined,
          servername: tls && !isIP(host) ? host : undefined,
          agent: false,
          signal,
          method: 'GET',
          path: url.pathname.replace(/\/+$/, '') + '/api/v1/' + path,
          headers: {
            Host: url.host,
            ApiKey: key,
            Accept: 'application/json',
          },
        },
        resolve
      );
      req.once('error', reject);
      req.end();
    });
    if (
      response.statusCode !== 200 ||
      response.headers['content-type']?.split(';')[0].trim().toLowerCase() !==
        'application/json'
    ) {
      response.destroy();
      throw new OmbiConnectionError(
        [401, 403].includes(response.statusCode ?? 0) ? 'access' : 'unreachable'
      );
    }
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of response) {
      bytes += chunk.length;
      budget -= chunk.length;
      if (bytes > 8 * 1024 * 1024 || budget < 0)
        throw new ExportLimitError('Response too large.');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  };
}

const id = z.int32().positive();
const count = z.int32().nonnegative();
const text = z.string().max(255);
const owner = z.object({
  id: text.min(1),
  userName: text.nullable(),
  userType: count,
});
const request = z.object({
  id,
  requestedUserId: text.nullable(),
  requestedDate: text,
  approved: z.boolean(),
  available: z.boolean(),
  denied: z.boolean().nullable(),
  requestedUser: z
    .object({
      id: text,
      userType: count,
      providerUserId: text.nullable().optional(),
    })
    .nullish(),
});
const media = {
  title: z.string().max(1024).nullable(),
  imdbId: text.nullable(),
};
const movieBase = request.extend({
  ...media,
  theMovieDbId: z.int32(),
});
const movie = z.union([
  movieBase.extend({
    has4KRequest: z.boolean(),
    requestedDate4k: text,
    approved4K: z.boolean(),
    available4K: z.boolean(),
    denied4K: z.boolean().nullable(),
  }),
  // Ombi 4.10.2 predates 4K. Never infer that from a partial response.
  movieBase.extend({
    has4KRequest: z.never().optional(),
    requestedDate4k: z.never().optional(),
    approved4K: z.never().optional(),
    available4K: z.never().optional(),
    denied4K: z.never().optional(),
  }),
]);
const series = z.object({
  ...media,
  id,
  externalProviderId: z.int32(),
  tvDbId: z.int32(),
  childRequests: z
    .array(
      request.extend({
        parentRequestId: id,
        seasonRequests: z
          .array(
            z.object({
              childRequestId: id,
              seasonNumber: count,
              episodes: z.array(z.object({ requested: z.boolean() })),
            })
          )
          .max(250),
      })
    )
    .min(1),
});

function incomplete(): never {
  throw new OmbiConnectionError('incomplete');
}
const pageSize = 50;
async function pages<T extends { id: number }>(
  get: Get,
  kind: 'movie' | 'tv',
  total: number,
  schema: z.ZodType<T>,
  consume: (row: T) => void
) {
  const seen = new Set<number>();
  const page = z.object({
    total: count,
    collection: z.array(schema).max(pageSize),
  });
  for (let offset = 0; ; offset += pageSize) {
    const { total: reported, collection } = page.parse(
      await get(`request/${kind}/${pageSize}/${offset}/1/0/0`)
    );
    // Ombi v1 TV returns zero in the envelope even when there are results.
    if (reported !== total && !(kind === 'tv' && reported === 0)) incomplete();
    if (collection.length !== Math.min(pageSize, Math.max(0, total - offset)))
      incomplete();
    for (const row of collection) {
      if (seen.has(row.id)) incomplete();
      seen.add(row.id);
      consume(row);
    }
    if (collection.length < pageSize) break;
  }
  if (
    seen.size !== total ||
    (await get('request/' + kind + '/total')) !== total
  )
    incomplete();
}

export async function fetchHistory(get: Get, testOnly: boolean) {
  // Identity/Users is also available to Power Users. This read-only route
  // requires Admin. Discard its contents without retaining failure details.
  if (!Array.isArray(await get('requestretry')))
    throw new OmbiConnectionError('access');
  const movies = count.parse(await get('request/movie/total'));
  const shows = count.parse(await get('request/tv/total'));
  if (movies + shows > 10000) throw new ExportLimitError('Too many requests.');
  if (testOnly) return { movies, shows };
  const users = new Map<
    string,
    {
      kind: string;
      id: string;
      name: string | null;
      provider: number;
      providerId: string | null;
    }
  >();
  for (const user of z
    .array(owner)
    .max(1000)
    .parse(await get('identity/Users'))) {
    if (users.has(user.id)) incomplete();
    users.set(user.id, {
      kind: 'user',
      id: user.id,
      name: user.userName,
      provider: user.userType,
      providerId: null,
    });
  }
  const rows: string[] = [];
  const seasons: string[] = [];
  const children = new Set<number>();
  function base(r: z.infer<typeof request>) {
    const user = users.get(r.requestedUserId ?? '');
    const nested = r.requestedUser;
    if (nested) {
      if (
        nested.id !== r.requestedUserId ||
        (user && user.provider !== nested.userType)
      )
        incomplete();
      if (user && nested.providerUserId) {
        if (user.providerId && user.providerId !== nested.providerUserId)
          incomplete();
        user.providerId = nested.providerUserId;
      }
    }
    return {
      id: r.id,
      user: r.requestedUserId,
      date: r.requestedDate,
      approved: +r.approved,
      available: +r.available,
      denied: r.denied === null ? null : +r.denied,
    };
  }
  let legacyMovies = 0;
  await pages(get, 'movie', movies, movie, (r) => {
    if (r.has4KRequest === undefined) legacyMovies++;
    rows.push(
      JSON.stringify({
        kind: 'movie',
        ...base(r),
        title: r.title,
        tmdb: r.theMovieDbId,
        imdb: r.imdbId,
        has4k: Number(r.has4KRequest ?? false),
        date4k: r.requestedDate4k ?? '',
        approved4k: Number(r.approved4K ?? false),
        available4k: Number(r.available4K ?? false),
        denied4k: r.denied4K == null ? null : +r.denied4K,
      })
    );
  });
  if (
    legacyMovies &&
    (legacyMovies !== movies || (await get('status/info')) !== '4.10.2')
  )
    incomplete();
  await pages(get, 'tv', shows, series, (show) => {
    for (const child of show.childRequests) {
      if (child.parentRequestId !== show.id || children.has(child.id))
        incomplete();
      children.add(child.id);
      rows.push(
        JSON.stringify({
          kind: 'tv',
          ...base(child),
          title: show.title,
          tmdb: show.externalProviderId,
          tvdb: show.tvDbId,
          imdb: show.imdbId,
        })
      );
      for (const season of child.seasonRequests) {
        if (season.childRequestId !== child.id) incomplete();
        seasons.push(
          JSON.stringify({
            kind: 'season',
            child: child.id,
            number: season.seasonNumber,
            episodes: season.episodes.length,
            requested: season.episodes.filter((e) => e.requested).length,
          })
        );
      }
      if (rows.length + seasons.length > 25000)
        throw new ExportLimitError('Too many rows.');
    }
  });
  const source = [
    ...[...users.values()].map((u) => JSON.stringify(u)),
    ...rows,
    ...seasons,
    JSON.stringify({
      kind: 'end',
      users: users.size,
      movies,
      tv: children.size,
      seasons: seasons.length,
    }),
  ].join('\n');
  if (Buffer.byteLength(source) > ombiFileLimit)
    throw new ExportLimitError('Export too large.');
  return { source };
}

export async function readOmbi(
  address: string,
  key: string,
  testOnly: boolean
) {
  try {
    return await fetchHistory(await client(address, key), testOnly);
  } catch (e) {
    if (e instanceof OmbiConnectionError || e instanceof ExportLimitError)
      throw e;
    if (e instanceof z.ZodError || e instanceof SyntaxError)
      throw new OmbiConnectionError('incomplete');
    throw new OmbiConnectionError(
      e?.name === 'AbortError' ? 'timeout' : 'unreachable'
    );
  }
}
