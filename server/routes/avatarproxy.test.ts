import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { getRepository } from '@server/datasource';
import { User } from '@server/entity/User';
import ImageProxy from '@server/lib/imageproxy';
import { getSettings } from '@server/lib/settings';
import { setupTestDb } from '@server/test/db';
import { DEFAULT_AVATAR_PATH } from '@server/utils/avatar';
import express from 'express';
import request from 'supertest';
import avatarproxyRoutes from './avatarproxy';

const getImageMock = mock.method(ImageProxy.prototype, 'getImage', async () => {
  throw new Error('Failed to load image');
});

const app = express();
app.use('/avatarproxy', avatarproxyRoutes);

setupTestDb();

describe('with Gravatar disabled', () => {
  beforeEach(() => {
    getImageMock.mock.resetCalls();
    getSettings().main.gravatarEnabled = false;
  });

  afterEach(() => {
    getSettings().main.gravatarEnabled = true;
  });

  it('falls back to the default avatar', async () => {
    const jellyfinUserId = 'a'.repeat(32);
    await getRepository(User).save(
      new User({
        email: 'jellyfin@seerr.dev',
        jellyfinUserId,
        avatar: `/avatarproxy/${jellyfinUserId}`,
        avatarVersion: '1',
      })
    );

    const res = await request(app).get(`/avatarproxy/${jellyfinUserId}`);

    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers['content-type'], 'image/png');
    assert.doesNotMatch(
      JSON.stringify(getImageMock.mock.calls.map((c) => c.arguments)),
      /gravatar/
    );
  });

  it('hides Gravatar URLs without changing the stored one', async () => {
    const userRepository = getRepository(User);
    const user = await userRepository.findOneByOrFail({ id: 1 });
    user.avatar = 'https://www.GRAVATAR.com:443/avatar/abc';
    await userRepository.save(user);

    const saved = await userRepository.findOneByOrFail({ id: 1 });
    assert.strictEqual(saved.avatar, user.avatar);
    assert.strictEqual(saved.toJSON().avatar, DEFAULT_AVATAR_PATH);
    assert.strictEqual(saved.filter().avatar, DEFAULT_AVATAR_PATH);
  });
});
