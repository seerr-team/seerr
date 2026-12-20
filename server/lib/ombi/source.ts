import { MediaType } from '@server/constants/media';
import { z } from 'zod';

const id = z.int32().positive();
const count = z.int32().nonnegative();
const flag = z.union([z.literal(0), z.literal(1)]);
const user = z.strictObject({
  kind: z.literal('user'),
  id: z
    .string()
    .min(1)
    .refine((value) => value.trim() === value),
  name: z.string().nullable(),
  provider: count,
  providerId: z.string().nullable(),
});
const request = z.strictObject({
  id,
  user: z.string().nullable(),
  title: z.string().nullable(),
  tmdb: z.int32().nullable(),
  imdb: z.string().nullable(),
  date: z.string(),
  approved: flag,
  available: flag,
  denied: flag.nullable(),
});
const movie = request.extend({
  kind: z.literal(MediaType.MOVIE),
  has4k: flag,
  date4k: z.string(),
  approved4k: flag,
  available4k: flag,
  denied4k: flag.nullable(),
});
const tv = request.extend({
  kind: z.literal(MediaType.TV),
  tvdb: z.int32().nullable(),
});
const season = z.strictObject({
  kind: z.literal('season'),
  child: id,
  number: count,
  episodes: count,
  requested: count,
});
const row = z.discriminatedUnion('kind', [
  user,
  movie,
  tv,
  season,
  z.strictObject({
    kind: z.literal('end'),
    users: count,
    movies: count,
    tv: count,
    seasons: count,
  }),
]);

export class ImportError extends Error {}
export class StalePlanError extends ImportError {}
export class ExportLimitError extends ImportError {}

export const mappings = z.strictObject({
  users: z.record(z.string().min(1), id).default({}),
  media: z.record(z.string().regex(/^(movie|tv):[1-9]\d*$/), id).default({}),
});

export function readExport(input: string, bounded = false) {
  const users = new Map<string, z.infer<typeof user>>();
  const movies = new Map<number, z.infer<typeof movie>>();
  const shows = new Map<number, z.infer<typeof tv>>();
  const seasons = new Map<number, z.infer<typeof season>[]>();
  let total = 0;
  let ended = false;
  for (const [index, line] of input
    .trim()
    .split(/\r?\n/, bounded ? 25001 : undefined)
    .entries()) {
    if (bounded && (index >= 25000 || line.length > 8192))
      throw new ExportLimitError('Export exceeds web limits.');
    let item: z.infer<typeof row>;
    try {
      item = row.parse(JSON.parse(line));
    } catch {
      throw new ImportError(
        `Invalid Ombi export at line ${index + 1}. Check the schema and client output options.`
      );
    }
    if (ended) throw new ImportError('Unexpected data after export footer.');
    switch (item.kind) {
      case 'user':
        if (users.has(item.id))
          throw new ImportError('Duplicate Ombi user ID.');
        if (
          bounded &&
          (users.size >= 1000 ||
            item.id.length > 255 ||
            Object.hasOwn(Object.prototype, item.id) ||
            item.id === 'prototype')
        )
          throw new ExportLimitError('Unsupported user count or identifier.');
        users.set(item.id, item);
        break;
      case MediaType.MOVIE:
        if (movies.has(item.id))
          throw new ImportError('Duplicate Ombi movie ID.');
        movies.set(item.id, item);
        break;
      case MediaType.TV:
        if (shows.has(item.id))
          throw new ImportError('Duplicate Ombi child ID.');
        shows.set(item.id, item);
        break;
      case 'season': {
        const list = seasons.get(item.child) ?? [];
        if (
          !shows.has(item.child) ||
          item.requested > item.episodes ||
          list.some((s) => s.number === item.number)
        )
          throw new ImportError(
            `Invalid or duplicate season for tv:${item.child}.`
          );
        if (bounded && list.length >= 250)
          throw new ExportLimitError('Too many seasons for a single request.');
        list.push(item);
        seasons.set(item.child, list);
        total++;
        break;
      }
      case 'end':
        if (
          item.users !== users.size ||
          item.movies !== movies.size ||
          item.tv !== shows.size ||
          item.seasons !== total
        )
          throw new ImportError(
            'Export counts do not match. Repeat the export from a stopped snapshot.'
          );
        ended = true;
    }
  }
  if (!ended) throw new ImportError('Incomplete Ombi export. Missing footer.');
  return { users, movies, shows, seasons };
}

// EF stores UTC without an offset and can emit seven fractional digits.
export function requestedAt(value: string) {
  const match =
    /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)(?:\.(\d{1,7}))?Z?$/.exec(value);
  if (!match || match[1] < '2000-01-01') return;
  const iso = `${match[1]}T${match[2]}.${(match[3] ?? '').padEnd(3, '0').slice(0, 3)}Z`;
  const date = new Date(iso);
  if (
    Number.isFinite(date.getTime()) &&
    date.toISOString() === iso &&
    date.getTime() <= Date.now()
  )
    return date;
}

// Ombi stores both movie variants in one row. A .NET minimum date (or
// MySQL zero date) in the standard slot denotes a 4K-only request.
export function variantsFor(item: z.infer<typeof movie> | z.infer<typeof tv>) {
  const variants = [
    {
      is4k: false,
      date: item.date,
      available: item.available,
      approved: item.approved,
      denied: item.denied,
    },
  ];
  if (item.kind === MediaType.MOVIE && item.has4k) {
    if (/^(0001-01-01|0000-00-00)[ T]00:00:00(\.0+)?Z?$/.test(item.date))
      variants.pop();
    variants.push({
      is4k: true,
      date: item.date4k,
      available: item.available4k,
      approved: item.approved4k,
      denied: item.denied4k,
    });
  }
  return variants;
}
