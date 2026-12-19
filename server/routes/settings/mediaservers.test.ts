import { MediaServerType } from '@server/constants/server';
import { scheduledJobs } from '@server/job/schedule';
import { getSettings } from '@server/lib/settings';
import { setupTestDb } from '@server/test/db';
import type { FakeServer } from '@server/test/fakeServer';
import { startFakeServer } from '@server/test/fakeServer';
import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import schedule from 'node-schedule';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import request from 'supertest';
import mediaServerRoutes from './mediaservers';

// Saving a server restarts the jobs, which must not run during tests
mock.method(schedule, 'scheduleJob', () => ({ cancel: () => true }));

setupTestDb();

const app = express();
app.use(express.json());
app.use('/', mediaServerRoutes);
app.use(
  (
    err: { status?: number; message?: string },
    _req: Request,
    res: Response,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _next: NextFunction
  ) => {
    res.status(err.status ?? 500).json({ message: err.message });
  }
);

describe('Additional media server settings', () => {
  let jellyfin: FakeServer;
  let body: Record<string, unknown>;

  beforeEach(async () => {
    jellyfin = await startFakeServer({
      '/jf/System/Info': { Id: 'jellyfin-id', ServerName: 'Living Room' },
      '/jf/Users': [
        { Id: 'user', Policy: { IsAdministrator: false } },
        { Id: 'admin', Policy: { IsAdministrator: true } },
      ],
      '/jf/Library/MediaFolders': {
        Items: [
          {
            Id: 'movies',
            Name: 'Movies',
            Type: 'CollectionFolder',
            CollectionType: 'movies',
          },
        ],
      },
    });
    body = {
      type: MediaServerType.JELLYFIN,
      ip: '127.0.0.1',
      port: jellyfin.port,
      urlBase: '/jf',
      token: 'api-key',
    };

    const settings = getSettings();
    settings.main.mediaServerType = MediaServerType.PLEX;
    settings.plex = { ...settings.plex, machineId: 'primary-machine' };
    settings.mediaServers = [];
    mock.method(settings, 'save', async () => undefined);
  });

  afterEach(() => jellyfin.close());

  it('adds a server with the details it reports', async () => {
    const res = await request(app).post('/').send(body);

    assert.equal(res.status, 201);
    assert.equal(res.body.name, 'Living Room');
    assert.equal(res.body.serverId, 'jellyfin-id');
    assert.equal(res.body.userId, 'admin');
    assert.deepEqual(res.body.libraries, [
      { id: 'movies', name: 'Movies', enabled: false, type: 'movie' },
    ]);
    assert.equal(getSettings().mediaServers.length, 1);

    const jobs = scheduledJobs.map(({ id }) => id);
    assert.ok(jobs.includes('plex-full-scan'));
    assert.ok(jobs.includes('jellyfin-full-scan'));
  });

  it('refuses invalid, unreachable and duplicate servers', async () => {
    const post = async (overrides: object) =>
      (
        await request(app)
          .post('/')
          .send({ ...body, ...overrides })
      ).status;

    assert.equal(await post({ token: '' }), 400);
    assert.equal(await post({ type: MediaServerType.NOT_CONFIGURED }), 400);
    assert.equal(await post({ urlBase: '/wrong' }), 502);
    assert.equal(getSettings().mediaServers.length, 0);

    assert.equal(await post({}), 201);
    assert.equal(await post({}), 409);
    assert.equal(getSettings().mediaServers.length, 1);
  });

  it('keeps enabled libraries when syncing and saving', async () => {
    const { id } = (await request(app).post('/').send(body)).body;

    await request(app).put(`/${id}/library/movies`).send({ enabled: true });
    const synced = await request(app).post(`/${id}/library/sync`);
    assert.equal(synced.body[0].enabled, true);

    const saved = await request(app)
      .put(`/${id}`)
      .send({ ...body, externalUrl: 'https://jellyfin.example.com' });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.id, id);
    assert.equal(saved.body.externalUrl, 'https://jellyfin.example.com');
    assert.equal(saved.body.libraries[0].enabled, true);
  });

  it('gives a server a new ID when it turns out to be a different one', async () => {
    const { id } = (await request(app).post('/').send(body)).body;
    jellyfin.routes['/jf/System/Info'] = { Id: 'other-id', ServerName: 'New' };

    const saved = await request(app).put(`/${id}`).send(body);

    assert.equal(saved.status, 200);
    assert.notEqual(saved.body.id, id);
  });

  it('deletes a server', async () => {
    const { id } = (await request(app).post('/').send(body)).body;

    assert.equal((await request(app).delete(`/${id}`)).status, 200);
    assert.deepEqual(getSettings().mediaServers, []);
    assert.ok(!scheduledJobs.some((job) => job.id === 'jellyfin-full-scan'));
    assert.equal((await request(app).delete(`/${id}`)).status, 404);
  });
});
