import {
  MediaRequestStatus,
  MediaStatus,
  MediaType,
} from '@server/constants/media';
import { UserType } from '@server/constants/user';
import db from '@server/datasource';
import Media from '@server/entity/Media';
import { MediaRequest } from '@server/entity/MediaRequest';
import SeasonRequest from '@server/entity/SeasonRequest';
import { User } from '@server/entity/User';
import notificationManager from '@server/lib/notifications';
import { Permission } from '@server/lib/permissions';
import requestRoutes from '@server/routes/request';
import { setupTestDb } from '@server/test/db';
import { createOmbiExport } from '@server/test/ombi';
import express from 'express';
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import request from 'supertest';
import { readChoices } from './choices';
import { importHistory } from './import';
import { readExport, requestedAt } from './source';

const mapping = { users: { local: 2, plex: 1 } };
const requests = db.getRepository(MediaRequest);
const media = db.getRepository(Media);
const users = db.getRepository(User);
let input: string;

describe('Ombi request history', () => {
  setupTestDb();
  beforeEach(async () => {
    input = await createOmbiExport();
  });

  it('exports only history and requires explicit mappings even for provider matches', async () => {
    assert.ok(!input.includes('must-never-export'));
    const report = await importHistory(db, input, {});
    assert.equal(report.eligible, 0);
    assert.deepEqual(
      report.owners.map((o) => o.candidates),
      [[], [1, 2]]
    );
    await assert.rejects(
      importHistory(db, input, { users: { local: 99 } }),
      /Unknown user/
    );
    await assert.rejects(
      importHistory(db, input, { users: { missing: 1 } }),
      /Unknown user/
    );
    await assert.rejects(
      importHistory(db, input, { media: { 'tv:5': 22 } }),
      /Unknown movie/
    );
    await assert.rejects(
      importHistory(db, input, { users: { local: '1' } }),
      /Invalid mapping/
    );
    await assert.rejects(
      importHistory(db, input, mapping, report.digest),
      /Plan changed/
    );
    assert.equal(await media.count(), 0);
  });

  it('keeps Emby and Jellyfin IDs separate and allows reviewed many-to-one mappings', async () => {
    const uuid = '00000000-0000-0000-0000-000000000001';
    await users.update(1, { userType: UserType.EMBY, jellyfinUserId: uuid });
    await users.update(2, {
      userType: UserType.JELLYFIN,
      jellyfinUserId: uuid,
    });
    const rows = input.split('\n').map((line) => JSON.parse(line));
    for (const [index, provider] of [5, 3].entries()) {
      Object.assign(rows[index], {
        provider,
        providerId: uuid.replaceAll('-', ''),
      });
    }
    const report = await importHistory(
      db,
      rows.map((r) => JSON.stringify(r)).join('\n'),
      { users: { local: 1, plex: 1 } }
    );
    assert.deepEqual(
      report.owners.map((o) => o.candidates),
      [[2], [1]]
    );
    assert.ok(report.rows.every((r) => r.target === 1));
  });

  it('preserves originals and imports terminal requests once without invoking subscribers or notifications', async (t) => {
    const existing = await media.save(
      new Media({
        mediaType: MediaType.MOVIE,
        tmdbId: 21,
        status: MediaStatus.AVAILABLE,
      })
    );
    await requests
      .createQueryBuilder()
      .insert()
      .values({
        media: { id: existing.id },
        requestedBy: { id: 1 },
        type: MediaType.MOVIE,
        status: MediaRequestStatus.PENDING,
      })
      .callListeners(false)
      .execute();
    const original = await db.query('SELECT * FROM media_request');
    const notify = t.mock.method(
      notificationManager,
      'sendNotification',
      () => undefined
    );
    const subscriber = t.mock.fn();
    db.subscribers.push({ afterInsert: subscriber });
    t.after(() => {
      db.subscribers.pop();
    });
    const preview = await importHistory(db, input, mapping);
    assert.equal(preview.eligible, 5);
    assert.equal(await requests.count(), 1);
    assert.equal(await media.count(), 1);
    await importHistory(db, input, mapping, preview.digest);
    assert.equal(subscriber.mock.callCount(), 0);
    assert.equal(notify.mock.callCount(), 0);
    assert.deepEqual(
      await db.query('SELECT * FROM media_request WHERE id=1'),
      original
    );
    assert.equal(
      (await media.findOneByOrFail({ id: existing.id })).status,
      MediaStatus.AVAILABLE
    );
    assert.equal(await media.count(), 3);
    const imported = await requests.find({
      where: { ignoreQuota: true },
      order: { id: 'ASC' },
    });
    assert.deepEqual(
      imported.map((r) => r.status),
      [
        MediaRequestStatus.COMPLETED,
        MediaRequestStatus.DECLINED,
        MediaRequestStatus.COMPLETED,
        MediaRequestStatus.COMPLETED,
        MediaRequestStatus.COMPLETED,
      ]
    );
    assert.deepEqual(
      imported.map((r) => r.is4k),
      [false, true, true, false, false]
    );
    assert.deepEqual(
      imported.map((r) => r.requestedBy.id),
      [2, 2, 1, 2, 2]
    );
    assert.equal(
      imported[0].createdAt.toISOString(),
      '2022-01-01T11:30:01.123Z'
    );
    assert.equal(
      imported[1].createdAt.toISOString(),
      '2022-01-02T10:00:00.000Z'
    );
    assert.equal(imported[2].media.status4k, MediaStatus.UNKNOWN);
    assert.ok(
      imported.every(
        (r) => r.serverId === null && r.profileId === null && !r.isAutoRequest
      )
    );
    assert.deepEqual(
      imported[3].seasons.map((s) => s.seasonNumber),
      [1, 2]
    );
    assert.deepEqual(
      imported[4].seasons.map((s) => s.seasonNumber),
      [1]
    );
    assert.equal(
      imported[3].seasons[0].createdAt.getTime(),
      imported[3].createdAt.getTime()
    );
    const again = await importHistory(db, input, mapping);
    assert.equal(again.eligible, 0);
    await importHistory(db, input, mapping, again.digest);
    assert.equal(await requests.count(), 6);
    assert.equal(await db.getRepository(SeasonRequest).count(), 3);
    assert.deepEqual(await db.query('PRAGMA foreign_key_check'), []);
  });

  it('respects request history permissions and excludes movies and seasons from quota', async () => {
    await users.update(2, {
      permissions: 0,
      movieQuotaLimit: 2,
      tvQuotaLimit: 2,
      movieQuotaDays: 0,
      tvQuotaDays: 0,
    });
    const viewer = await users.findOneByOrFail({ id: 2 });
    const preview = await importHistory(db, input, mapping);
    await importHistory(db, input, mapping, preview.digest);
    const quota = await viewer.getQuota();
    assert.equal(quota.movie.used, 0);
    assert.equal(quota.tv.used, 0);
    const app = express();
    app.use((req, _res, next) => {
      req.user = viewer;
      next();
    });
    app.use('/request', requestRoutes);
    const { body } = await request(app).get('/request').expect(200);
    assert.equal(body.results.length, 4);
    assert.ok(body.results.every((r: MediaRequest) => r.requestedBy.id === 2));
    await request(app).get('/request?requestedBy=1').expect(403);
    viewer.permissions = Permission.ADMIN;
    await request(app)
      .get('/request?requestedBy=1')
      .expect(200)
      .expect(({ body }) => assert.equal(body.results.length, 1));
  });

  it('rolls back media, requests and seasons on an insert failure', async () => {
    await db.query(
      "CREATE TRIGGER fail_season BEFORE INSERT ON season_request WHEN NEW.seasonNumber = 2 BEGIN SELECT RAISE(ABORT, 'season failure'); END"
    );
    const preview = await importHistory(db, input, mapping);
    await assert.rejects(
      importHistory(db, input, mapping, preview.digest),
      /season failure/
    );
    assert.equal(await media.count(), 0);
    assert.equal(await requests.count(), 0);
    assert.equal(await db.getRepository(SeasonRequest).count(), 0);
  });

  it('reports stale IDs and missing season data and accepts verified TMDB overrides', async () => {
    await media.save(
      new Media({ mediaType: MediaType.TV, tmdbId: 45, tvdbId: 31 })
    );
    const report = await importHistory(db, input, mapping);
    assert.equal(report.skipped, 2);
    assert.match(report.rows[3].skip ?? '', /Conflicting/);
    const corrected = await importHistory(db, input, {
      ...mapping,
      media: { 'tv:1': 21, 'tv:2': 21 },
    });
    assert.equal(corrected.eligible, 5);
    const missing = input
      .split('\n')
      .filter((line) => JSON.parse(line).child !== 2)
      .join('\n')
      .replace('"seasons":3', '"seasons":2');
    assert.match(
      (await importHistory(db, missing, mapping)).rows[4].skip ?? '',
      /No recorded seasons/
    );
  });

  it('skips missing owners, bad dates, blocklisted titles and ambiguous media', async () => {
    await media.save(
      new Media({
        mediaType: MediaType.MOVIE,
        tmdbId: 21,
        status: MediaStatus.BLOCKLISTED,
      })
    );
    await media.save([
      new Media({ mediaType: MediaType.TV, tmdbId: 21 }),
      new Media({ mediaType: MediaType.TV, tmdbId: 21 }),
    ]);
    const preview = await importHistory(
      db,
      input.replace('2022-02-01', '2022-02-30'),
      mapping
    );
    assert.deepEqual(
      preview.rows.map((row) => row.skip),
      [
        'Blocklisted',
        'Blocklisted',
        'Invalid or future request date',
        'Multiple Seerr media rows',
        'Multiple Seerr media rows',
      ]
    );
    const missing = await importHistory(
      db,
      input.replace('"user":"plex"', '"user":"orphan"'),
      mapping
    );
    assert.match(missing.rows[2].skip ?? '', /Missing account/);
  });

  it('keeps distinct season sets at the same instant and skips exact duplicates', async () => {
    const sameTime = input.replace('2022-01-03', '2022-01-02');
    const preview = await importHistory(db, sameTime, mapping);
    assert.equal(preview.eligible, 5);
    await importHistory(db, sameTime, mapping, preview.digest);
    assert.equal((await importHistory(db, sameTime, mapping)).eligible, 0);
    const duplicate = sameTime
      .split('\n')
      .filter((line) => JSON.parse(line).number !== 2)
      .join('\n')
      .replace('"seasons":3', '"seasons":2');
    assert.equal((await importHistory(db, duplicate, mapping)).eligible, 0);
  });

  it('flags conflicting source IDs even on an empty library', async () => {
    const conflicting = input.replace(
      '"tmdb":23,"imdb":null',
      '"tmdb":21,"imdb":"tt7654321"'
    );
    const report = await importHistory(db, conflicting, mapping);
    assert.equal(report.skipped, 3);
    assert.equal(report.tv, 2);
    assert.equal(report.movies, 0);
  });

  it('prevents a correction from merging different titles and reports the conflicting request', async () => {
    const options = { ...mapping, media: { 'movie:2': 21 } };
    const preview = await importHistory(db, input, options);
    assert.equal(preview.rows[2].originalTmdb, 23);
    assert.equal(preview.rows[2].conflictingKey, 'movie:1');
    assert.match(preview.rows[2].skip ?? '', /Another Ombi title/);
    const result = await importHistory(db, input, options, preview.digest);
    assert.equal(result.rows[2].requestId, undefined);
    assert.equal(await requests.count(), 4);
    assert.equal(
      new Set(
        result.rows.filter((row) => !row.skip).map((row) => row.requestId)
      ).size,
      4
    );
  });

  it('binds reusable mappings to the source and flags changed targets without suppressing genuine repeats', async () => {
    const options = { ...mapping, media: { 'movie:2': 101 } };
    const plan = await importHistory(db, input, options);
    await importHistory(db, input, options, plan.digest);
    const changed = await importHistory(db, input, {
      ...mapping,
      media: { 'movie:2': 102 },
    });
    assert.equal(changed.mappingFingerprint, plan.mappingFingerprint);
    assert.equal(changed.eligible, 1);
    assert.ok(changed.rows[2].possibleDuplicateId);
    assert.notEqual(
      (await importHistory(db, input.replace('Drama', 'Comedy'), mapping))
        .mappingFingerprint,
      plan.mappingFingerprint
    );
  });

  it('only reloads choices for the same source, destination and valid IDs', async () => {
    const report = await importHistory(db, input, {});
    const saved = {
      version: 1,
      fingerprint: report.mappingFingerprint,
      mapping: { ...mapping, media: { 'movie:1': 42 } },
    };
    assert.deepEqual(readChoices(saved, report), saved.mapping);
    for (const invalid of [
      { ...saved, version: 2 },
      { ...saved, fingerprint: '0'.repeat(64) },
      { ...saved, review: { confirmed: true } },
      { ...saved, mapping: { users: { unknown: 1 } } },
      { ...saved, mapping: { users: { local: 999 } } },
      { ...saved, mapping: { media: { 'movie:1': -1 } } },
      { ...saved, mapping: { media: { 'movie:55': 1 } } },
    ])
      assert.equal(readChoices(invalid, report), undefined);
    await users.update(2, { username: 'Different user' });
    assert.equal(
      readChoices(saved, await importHistory(db, input, {})),
      undefined
    );
  });

  it('rejects malformed, truncated and inconsistent exports without echoing input', () => {
    assert.throws(
      () => readExport('sensitive input'),
      /^Error: Invalid Ombi export at line 1\./
    );
    assert.throws(
      () => readExport(input.slice(0, input.lastIndexOf('\n'))),
      /footer/
    );
    assert.throws(
      () => readExport(input.replace('"movies":2', '"movies":9')),
      /counts/
    );
    assert.throws(() => readExport(input + '\n' + input), /after export/);
    for (const value of [
      '0001-01-01 00:00:00',
      '2022-02-29 12:00:00',
      '2021-12-01 24:00:00',
      '9999-12-31 23:59:59',
      'invalid',
    ])
      assert.equal(requestedAt(value), undefined);
  });
});
