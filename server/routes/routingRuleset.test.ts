import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';

import TheMovieDb from '@server/api/themoviedb';
import type { TmdbMovieDetails } from '@server/api/themoviedb/interfaces';
import { getRepository } from '@server/datasource';
import RoutingRuleset from '@server/entity/RoutingRuleset';
import { User } from '@server/entity/User';
import { Permission } from '@server/lib/permissions';
import type { RadarrSettings } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import { checkUser } from '@server/middleware/auth';
import { setupTestDb } from '@server/test/db';
import type { Express } from 'express';
import express from 'express';
import session from 'express-session';
import request from 'supertest';
import authRoutes from './auth';
import routingRulesetRoutes from './routingRuleset';

Object.defineProperty(TheMovieDb.prototype, 'getMovie', {
  get() {
    return async ({ movieId }: { movieId: number }) =>
      ({
        id: movieId,
        genres: [],
        original_language: 'en',
        keywords: { keywords: [] },
        external_ids: {},
      }) as unknown as TmdbMovieDetails;
  },
  set() {},
  configurable: true,
});

let app: Express;

function createApp() {
  const app = express();
  app.use(express.json());
  app.use(
    session({
      secret: 'test-secret',
      resave: false,
      saveUninitialized: false,
    })
  );
  app.use(checkUser);
  app.use('/auth', authRoutes);
  app.use('/routingRuleset', routingRulesetRoutes);
  app.use(
    (
      err: { status?: number; message?: string },
      _req: express.Request,
      res: express.Response,
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      _next: express.NextFunction
    ) => {
      res
        .status(err.status ?? 500)
        .json({ status: err.status ?? 500, message: err.message });
    }
  );
  return app;
}

before(async () => {
  app = createApp();
});

setupTestDb();

async function loginAs(email: string, password: string) {
  const settings = getSettings();
  const priorLocalLogin = settings.main.localLogin;
  settings.main.localLogin = true;

  try {
    const agent = request.agent(app);
    const res = await agent.post('/auth/local').send({ email, password });
    assert.strictEqual(res.status, 200);
    return agent;
  } finally {
    settings.main.localLogin = priorLocalLogin;
  }
}

describe('GET /routingRuleset/preview', () => {
  it('returns the routed values that differ from the server defaults', async () => {
    getSettings().radarr = [
      {
        id: 1,
        name: 'Radarr',
        hostname: 'localhost',
        port: 7878,
        apiKey: 'test-key',
        useSsl: false,
        activeProfileId: 1,
        activeDirectory: '/movies',
        is4k: false,
        isDefault: true,
        tags: [1],
      } as RadarrSettings,
    ];
    await getRepository(RoutingRuleset).save(
      new RoutingRuleset({
        name: 'Test',
        mediaType: 'movie',
        is4k: false,
        graph: JSON.stringify({
          nodes: [
            { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: {} },
            {
              id: 'end',
              type: 'action',
              position: { x: 0, y: 0 },
              data: { serverId: 1, rootFolder: '/movies', tags: [2] },
            },
          ],
          edges: [
            { id: 'e', source: 'start', target: 'end', sourceHandle: 'next' },
          ],
        }),
      })
    );

    const userRepo = getRepository(User);
    const requester = await userRepo.findOneOrFail({
      where: { email: 'demo@seerr.dev' },
    });
    requester.permissions = Permission.REQUEST | Permission.REQUEST_ADVANCED;
    await userRepo.save(requester);

    const agent = await loginAs('demo@seerr.dev', 'test1234');
    const res = await agent.get(
      '/routingRuleset/preview?tmdbId=88030&mediaType=movie&is4k=false'
    );

    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(res.body, {
      match: true,
      declined: false,
      tags: [2],
    });
  });
});
