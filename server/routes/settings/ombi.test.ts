import { ombiContentType, ombiFileLimit } from '@server/constants/ombi';
import db from '@server/datasource';
import { MediaRequest } from '@server/entity/MediaRequest';
import { getSettings } from '@server/lib/settings';
import { ombiUpload } from '@server/middleware/ombi';
import routes from '@server/routes';
import { setupTestDb } from '@server/test/db';
import { createOmbiExport } from '@server/test/ombi';
import express from 'express';
import * as OpenApiValidator from 'express-openapi-validator';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import request from 'supertest';

const base = '/api/v1/settings/ombi';
const app = express();
app.use(express.json());
app.post(base, ...ombiUpload);
app.use(
  OpenApiValidator.middleware({
    apiSpec: join(__dirname, '../../../seerr-api.yml'),
    validateRequests: true,
  })
);
app.use('/api/v1', routes);

const admin = { 'X-Api-Key': 'synthetic-admin' };
function post(body: unknown, headers: Record<string, string> = admin) {
  return request(app)
    .post(base)
    .set(headers)
    .type(ombiContentType)
    .send(JSON.stringify(body));
}
const mapping = { users: { local: 2, plex: 1 } };
let source: string;
const review = (digest: string) => ({ digest, confirmed: true });
describe('Ombi settings API', () => {
  // Exercise the same separate connections as the live server.
  const dir = mkdtempSync(join(tmpdir(), 'seerr-ombi-'));
  db.setOptions({ database: join(dir, 'history.sqlite3') });
  setupTestDb();
  after(async () => {
    if (db.isInitialized) await db.destroy();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    getSettings().main.apiKey = admin['X-Api-Key'];
    source = await createOmbiExport();
  });
  it('restricts both downloads and uploads to administrators', async () => {
    const viewer = { ...admin, 'X-API-User': '2' };
    await request(app)
      .get(base + '/export.sql')
      .expect(401);
    await request(app)
      .get(base + '/export.sql')
      .set(viewer)
      .expect(403);
    await post({ source, mapping }, {}).expect(403);
    await post({ source, mapping }, viewer).expect(403);
    // Reject before parsing the larger body or reporting JSON syntax errors.
    await request(app)
      .post(base)
      .set(viewer)
      .type(ombiContentType)
      .send('{')
      .expect(403);
    const sql = await request(app)
      .get(base + '/export.sql')
      .set(admin)
      .expect(200)
      .expect('Cache-Control', 'no-store');
    assert.match(sql.headers['content-disposition'], /ombi-export.sql/);
    assert.ok(!source.includes('must-never-export'));
  });
  it('rejects malformed, oversized or non-export input without echoing data', async () => {
    await request(app)
      .post(base)
      .set(admin)
      .send({ source, mapping })
      .expect(415);
    await post({ source, mapping, path: '/tmp/example' }).expect(400);
    await post({
      source,
      mapping,
      review: { confirmed: false, digest: 'a'.repeat(64) },
    }).expect(400);
    for (const text of [
      'DROP TABLE media',
      '/private/backup.db',
      '{"kind":"user","token":"private"}',
    ]) {
      const response = await post({ source: text, mapping }).expect(422);
      assert.ok(!response.text.includes('private'));
    }
    await post({ source: 'x'.repeat(ombiFileLimit + 1), mapping }).expect(413);
    await post({ source: 'x'.repeat(8193), mapping }).expect(413);
    await post({ source, mapping: { users: { unknown: 1 } } }).expect(422);
    assert.equal(await db.getRepository(MediaRequest).count(), 0);
  });
  it('rechecks the preview, serializes simultaneous applies and skips repeat requests', async () => {
    const result = await post({ source, mapping })
      .expect(200)
      .expect('Cache-Control', 'no-store');
    assert.equal(result.body.eligible, 5);
    assert.ok(!/plexId|providerId|password|email|token/i.test(result.text));
    assert.equal(await db.getRepository(MediaRequest).count(), 0);
    const body = { source, mapping, review: review(result.body.digest) };
    await post({ ...body, source: source + '\n' }).expect(409);
    await post({ ...body, mapping: { users: { local: 1 } } }).expect(409);
    const pair = await Promise.all([post(body), post(body)]);
    assert.deepEqual(pair.map((r) => r.status).sort(), [200, 409]);
    await post(body).expect(409);
    const repeat = await post({ source, mapping }).expect(200);
    assert.equal(repeat.body.eligible, 0);
    assert.equal(repeat.body.skipped, 5);
    assert.equal(await db.getRepository(MediaRequest).count(), 5);
  });
  it('rolls back database failures, hides SQL errors and releases the import guard', async () => {
    const { body } = await post({ source, mapping }).expect(200);
    await db.query(
      "CREATE TRIGGER broken BEFORE INSERT ON season_request BEGIN SELECT RAISE(ABORT, 'sensitive'); END"
    );
    const result = await post({
      source,
      mapping,
      review: review(body.digest),
    }).expect(500);
    assert.ok(!result.text.includes('sensitive'));
    assert.equal(await db.getRepository(MediaRequest).count(), 0);
    const retry = await post({ source, mapping }).expect(200);
    assert.equal(retry.body.eligible, 5);
  });
});
