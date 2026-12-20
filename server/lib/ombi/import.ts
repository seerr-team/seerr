import {
  MediaRequestStatus,
  MediaStatus,
  MediaType,
} from '@server/constants/media';
import { skipReasons } from '@server/constants/ombi';
import { UserType } from '@server/constants/user';
import Media from '@server/entity/Media';
import { MediaRequest } from '@server/entity/MediaRequest';
import SeasonRequest from '@server/entity/SeasonRequest';
import { User } from '@server/entity/User';
import { mediaKey, mediaLock } from '@server/utils/requestLock';
import { groupBy } from 'lodash';
import { createHash } from 'node:crypto';
import type { DataSource, EntityManager } from 'typeorm';
import {
  ImportError,
  StalePlanError,
  mappings,
  readExport,
  requestedAt,
  variantsFor,
} from './source';

type Source = ReturnType<typeof readExport>;

// Ombi.Store.Entities.UserType differs from Seerr's enum. Emby Connect
// identities are not necessarily local server IDs.
const providers = new Map([
  [2, UserType.PLEX],
  [3, UserType.EMBY],
  [5, UserType.JELLYFIN],
]);

function providerKey(value: string) {
  return /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(
    value
  )
    ? value.replaceAll('-', '').toLowerCase()
    : value.toLowerCase();
}

function accounts(
  source: Source,
  users: User[],
  mapping: Record<string, number>
) {
  for (const [id, target] of Object.entries(mapping)) {
    if (!source.users.has(id) || !users.some((u) => u.id === target))
      throw new ImportError(
        'Unknown user in mapping. Check the Ombi and Seerr IDs.'
      );
  }
  return [...source.users.values()].map(
    ({ id, name, provider, providerId }) => {
      const candidates = users
        .filter((u) => {
          if (
            !providerId ||
            !providers.has(provider) ||
            u.userType !== providers.get(provider)
          )
            return false;
          if (u.userType === UserType.PLEX)
            return !!u.plexId && String(u.plexId) === providerId;
          return (
            !!u.jellyfinUserId &&
            providerKey(u.jellyfinUserId) === providerKey(providerId)
          );
        })
        .map((u) => u.id);
      return {
        id,
        name,
        provider,
        candidates,
        target: Object.hasOwn(mapping, id) ? mapping[id] : null,
      };
    }
  );
}

interface Entry {
  key: string;
  type: MediaType;
  title: string | null;
  user: string | null;
  target: number | null;
  tmdb: number | null;
  mediaId?: number;
  originalTmdb?: number | null;
  conflictingKey?: string;
  possibleDuplicateId?: number;
  requestId?: number;
  is4k: boolean;
  date: string;
  seasons: number[];
  sourceStatus: string;
  status: MediaRequestStatus;
  skip?: (typeof skipReasons)[keyof typeof skipReasons];
}

function parseMapping(options: unknown) {
  const parsed = mappings.safeParse(options);
  if (!parsed.success)
    throw new ImportError(
      'Invalid mapping. Use users and media objects with positive integer targets.'
    );
  return parsed.data;
}
async function plan(
  manager: EntityManager,
  source: Source,
  mapping: ReturnType<typeof parseMapping>
) {
  const users = await manager
    .getRepository(User)
    .createQueryBuilder('u')
    .select([
      'u.id',
      'u.userType',
      'u.plexId',
      'u.jellyfinUserId',
      'u.username',
      'u.plexUsername',
      'u.jellyfinUsername',
    ])
    .orderBy('u.id')
    .callListeners(false)
    .getMany();
  const owners = accounts(source, users, mapping.users);
  const targets = new Map(owners.map((u) => [u.id, u.target]));
  const media = await manager
    .getRepository(Media)
    .createQueryBuilder('m')
    .select([
      'm.id',
      'm.mediaType',
      'm.tmdbId',
      'm.tvdbId',
      'm.imdbId',
      'm.status',
      'm.status4k',
    ])
    .callListeners(false)
    .getMany();
  const byTmdb = groupBy(media, (m) => `${m.mediaType}:${m.tmdbId}`);
  const byImdb = groupBy(media, (m) => `${m.mediaType}:${m.imdbId}`);
  const byTvdb = new Map(
    media.filter((m) => m.tvdbId).map((m) => [m.tvdbId, m.id])
  );
  const existing = await manager
    .getRepository(MediaRequest)
    .createQueryBuilder('r')
    .innerJoin('r.media', 'm')
    .innerJoin('r.requestedBy', 'u')
    .leftJoin('r.seasons', 's')
    .select([
      'r.id',
      'r.createdAt',
      'r.is4k',
      'r.ignoreQuota',
      'r.status',
      'r.type',
      'm.tmdbId',
      'm.id',
      'u.id',
      's.id',
      's.seasonNumber',
    ])
    .callListeners(false)
    .getMany();
  // The same season can legitimately be requested more than once.
  const seen = new Set<string>();
  // No source IDs are stored on Seerr requests. A match on time and owner
  // alone is a warning, never sufficient evidence to drop a different title.
  const priorHistory = new Map<string, { id: number; tmdb: number }>();
  for (const r of existing) {
    const seasons = r.seasons.map((s) => s.seasonNumber).sort((a, b) => a - b);
    const identity = [r.requestedBy.id, r.is4k, r.createdAt.getTime(), seasons];
    seen.add([r.media.id, ...identity].join(':'));
    if (
      !r.ignoreQuota ||
      ![MediaRequestStatus.COMPLETED, MediaRequestStatus.DECLINED].includes(
        r.status
      )
    )
      continue;
    const key = [r.type, ...identity].join(':');
    const prior = priorHistory.get(key);
    if (prior && prior.id < r.id) continue;
    priorHistory.set(key, {
      id: r.id,
      tmdb: r.media.tmdbId,
    });
  }
  const items = [...source.movies.values(), ...source.shows.values()];
  // Check corrections against the entire batch, including other corrections
  // on later pages. Multiple children of the same series are legitimate.
  const titles = new Map<string, Map<string, string>>();
  for (const item of items) {
    const key = `${item.kind}:${item.id}`;
    const id = mapping.media[key] ?? item.tmdb;
    if (!id || id < 1) continue;
    const target = `${item.kind}:${id}`;
    const entries = titles.get(target) ?? new Map<string, string>();
    // Two distinct titles suffice to identify a collision for any row.
    if (entries.size < 2)
      entries.set(item.title?.trim().toLowerCase() || key, key);
    titles.set(target, entries);
  }
  // Catch contradictory identifiers even if neither title is in Seerr yet.
  const sourceIds = new Map<string, Set<string>>();
  for (const item of items) {
    if (!item.tmdb || !item.imdb) continue;
    const key = `${item.kind}:${item.tmdb}`;
    const ids = sourceIds.get(key) ?? new Set<string>();
    ids.add(item.imdb);
    sourceIds.set(key, ids);
  }
  const rows: Entry[] = [];
  const keys = new Set<string>();
  for (const item of items) {
    const type = item.kind;
    const key = `${type}:${item.id}`;
    keys.add(key);
    const override = mapping.media[key];
    const tmdb = override ?? item.tmdb;
    const matchingTitles = titles.get(`${type}:${tmdb}`);
    const conflictingKey =
      override && matchingTitles && matchingTitles.size > 1
        ? [...matchingTitles.entries()].find(
            ([title]) => title !== (item.title?.trim().toLowerCase() || key)
          )?.[1]
        : undefined;
    const matches = byTmdb[`${type}:${tmdb}`] ?? [];
    const match = matches[0];
    const tvdb = item.kind === MediaType.TV ? item.tvdb : null;
    const sourceConflict = (sourceIds.get(`${type}:${tmdb}`)?.size ?? 0) > 1;
    const imdbConflict =
      item.imdb &&
      ((match?.imdbId && item.imdb !== match.imdbId) ||
        byImdb[`${type}:${item.imdb}`]?.some((m) => m.tmdbId !== tmdb));
    const tvdbConflict =
      tvdb &&
      tvdb > 0 &&
      ((match?.tvdbId && match.tvdbId !== tvdb) ||
        (byTvdb.has(tvdb) && byTvdb.get(tvdb) !== match?.id));
    const target = item.user ? (targets.get(item.user) ?? null) : null;
    const seasons =
      type === MediaType.TV ? (source.seasons.get(item.id) ?? []) : [];
    for (const { is4k, date, available, approved, denied } of variantsFor(
      item
    )) {
      const created = requestedAt(date);
      const entry: Entry = {
        key,
        type,
        title: item.title,
        user: item.user,
        target,
        tmdb,
        mediaId: match?.id,
        originalTmdb: override ? item.tmdb : undefined,
        conflictingKey,
        is4k,
        date: created?.toISOString() ?? date,
        seasons: seasons.map((s) => s.number).sort((a, b) => a - b),
        sourceStatus: available
          ? 'available'
          : denied
            ? 'denied'
            : approved
              ? 'approved'
              : 'pending',
        status:
          denied && !available
            ? MediaRequestStatus.DECLINED
            : MediaRequestStatus.COMPLETED,
      };
      rows.push(entry);
      if (!target) entry.skip = skipReasons.missingOwner;
      else if (!created) entry.skip = skipReasons.invalidDate;
      else if (!tmdb || tmdb < 1) entry.skip = skipReasons.missingId;
      else if (conflictingKey) entry.skip = skipReasons.correctionConflict;
      else if (matches.length > 1) entry.skip = skipReasons.ambiguous;
      else if (
        match?.status === MediaStatus.BLOCKLISTED ||
        (is4k && match?.status4k === MediaStatus.BLOCKLISTED)
      )
        entry.skip = skipReasons.blocked;
      else if (type === MediaType.TV && !seasons.length)
        entry.skip = skipReasons.missingSeasons;
      else if (!override && (sourceConflict || imdbConflict || tvdbConflict))
        entry.skip = skipReasons.conflict;
      else {
        const identity = [
          match?.id ?? keyForMedia(entry),
          target,
          is4k,
          created.getTime(),
          entry.seasons,
        ].join(':');
        if (seen.has(identity)) entry.skip = skipReasons.duplicate;
        else {
          seen.add(identity);
          const prior = priorHistory.get(
            [type, target, is4k, created.getTime(), entry.seasons].join(':')
          );
          if (prior && prior.tmdb !== tmdb)
            entry.possibleDuplicateId = prior.id;
        }
      }
    }
  }
  if (Object.keys(mapping.media).some((key) => !keys.has(key)))
    throw new ImportError(
      'Unknown movie or TV child request in media mapping.'
    );
  return {
    owners,
    users: users.map((u) => ({
      id: u.id,
      type: UserType[u.userType],
      name: u.username || u.plexUsername || u.jellyfinUsername,
    })),
    rows,
    seasonDetails: [...source.seasons.values()].flat(),
  };
}

function keyForMedia(row: Entry) {
  return `${row.type}:${row.tmdb}`;
}

async function write(manager: EntityManager, rows: Entry[]) {
  // Neither save() nor the request API is suitable for a historical insert.
  // Both entity hooks and subscribers can contact external services.
  const created = new Map<string, number>();
  for (const row of rows) {
    if (row.skip || !row.target || !row.tmdb) continue;
    const key = keyForMedia(row);
    let mediaId = row.mediaId ?? created.get(key);
    if (!mediaId) {
      const result = await manager
        .createQueryBuilder()
        .insert()
        .into(Media)
        .values({
          mediaType: row.type,
          tmdbId: row.tmdb,
          status: MediaStatus.UNKNOWN,
          status4k: MediaStatus.UNKNOWN,
        })
        .callListeners(false)
        .execute();
      mediaId = Number(result.identifiers[0].id);
      created.set(key, mediaId);
    }
    const dates = {
      createdAt: new Date(row.date),
      updatedAt: new Date(row.date),
    };
    const request = await manager
      .createQueryBuilder()
      .insert()
      .into(MediaRequest)
      .values({
        ...dates,
        media: { id: mediaId },
        requestedBy: { id: row.target },
        type: row.type,
        is4k: row.is4k,
        status: row.status,
        ignoreQuota: true,
      })
      .callListeners(false)
      .execute();
    row.requestId = Number(request.identifiers[0].id);
    if (row.seasons.length)
      await manager
        .createQueryBuilder()
        .insert()
        .into(SeasonRequest)
        .values(
          row.seasons.map((seasonNumber) => ({
            ...dates,
            seasonNumber,
            status: row.status,
            request: { id: request.identifiers[0].id },
          }))
        )
        .callListeners(false)
        .execute();
  }
}

export async function importHistory(
  db: DataSource,
  input: string,
  options: unknown,
  apply?: string,
  origin?: string
) {
  const source = readExport(input, !!origin);
  const mapping = parseMapping(options);
  const execute = () =>
    db.transaction('SERIALIZABLE', async (manager) => {
      if (db.options.type === 'postgres' && apply === undefined)
        await manager.query('SET TRANSACTION READ ONLY');
      if (db.options.type === 'postgres' && apply !== undefined) {
        await manager.query("SET LOCAL lock_timeout = '5s'");
        await manager.query(
          'LOCK TABLE media, media_request, season_request IN SHARE ROW EXCLUSIVE MODE'
        );
      }
      const report = await plan(manager, source, mapping);
      const target =
        db.options.type === 'postgres'
          ? [db.options.host, db.options.port, db.options.database]
          : db.options.database;
      const digest = createHash('sha256')
        .update(input)
        .update(JSON.stringify([target, origin, report]))
        .digest('hex');
      const entries = report.rows.filter((row) => !row.skip);
      const eligible = entries.length;
      if (apply !== undefined) {
        if (apply !== digest)
          throw new StalePlanError(
            'Plan changed. Repeat the dry run and review the new report.'
          );
        await write(manager, report.rows);
      }
      return {
        mode: apply === undefined ? 'dry-run' : 'applied',
        digest,
        mappingFingerprint: createHash('sha256')
          .update(input)
          .update(JSON.stringify([target, origin, report.users]))
          .digest('hex'),
        eligible,
        skipped: report.rows.length - eligible,
        movies: entries.filter((row) => row.type === MediaType.MOVIE).length,
        tv: entries.filter((row) => row.type === MediaType.TV).length,
        seasons: entries.reduce((total, row) => total + row.seasons.length, 0),
        newMedia: new Set(
          entries.filter((row) => !row.mediaId).map(keyForMedia)
        ).size,
        ...report,
      };
    });

  if (!origin || apply === undefined) return execute();
  // Coordinate with ordinary request creation before taking database locks.
  const keys = new Set<string>();
  for (const item of [...source.movies.values(), ...source.shows.values()]) {
    const id = mapping.media[`${item.kind}:${item.id}`] ?? item.tmdb;
    if (id) keys.add(mediaKey(item.kind, id));
  }
  const ordered = [...keys].sort();
  function acquire(index: number): ReturnType<typeof execute> {
    return index === ordered.length
      ? execute()
      : mediaLock.dispatch(ordered[index], () => acquire(index + 1));
  }
  return acquire(0);
}
export type OmbiReport = Awaited<ReturnType<typeof importHistory>>;
