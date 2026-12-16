import { getRepository } from '@server/datasource';
import { Session } from '@server/entity/Session';
import { SessionStore } from '@server/lib/sessionStore';
import { setupTestDb } from '@server/test/db';
import type { SessionData } from 'express-session';
import { Cookie } from 'express-session';
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';

setupTestDb();

let store: SessionStore;

before(() => {
  store = new SessionStore();
});

function sessionData(userId: number): SessionData {
  const cookie = new Cookie();
  cookie.maxAge = 30 * 24 * 60 * 60 * 1000;
  return { cookie, userId };
}

function get(sid: string) {
  return new Promise<SessionData | null | undefined>((resolve, reject) =>
    store.get(sid, (err, session) => (err ? reject(err) : resolve(session)))
  );
}

function set(sid: string, session: SessionData) {
  return new Promise<void>((resolve, reject) =>
    store.set(sid, session, (err) => (err ? reject(err) : resolve()))
  );
}

function destroy(sid: string) {
  return new Promise<void>((resolve, reject) =>
    store.destroy(sid, (err) => (err ? reject(err) : resolve()))
  );
}

function touch(sid: string, session: SessionData) {
  return new Promise<void>((resolve, reject) =>
    store.touch(sid, session, (err) => (err ? reject(err) : resolve()))
  );
}

describe('SessionStore', () => {
  it('returns a saved session', async () => {
    await set('sid', sessionData(1));

    assert.equal((await get('sid'))?.userId, 1);
  });

  it('ignores expired and destroyed sessions', async () => {
    const json = JSON.stringify(sessionData(1));
    await getRepository(Session).insert([
      { id: 'expired', json, expiredAt: Date.now() - 1000 },
      {
        id: 'destroyed',
        json,
        expiredAt: Date.now() + 60_000,
        destroyedAt: new Date(),
      },
    ]);

    assert.equal(await get('expired'), null);
    assert.equal(await get('destroyed'), null);
  });

  it('deletes the row on destroy', async () => {
    await set('sid', sessionData(1));
    await destroy('sid');

    const count = await getRepository(Session).count({
      where: { id: 'sid' },
      withDeleted: true,
    });
    assert.equal(count, 0);
  });

  it('moves an old expiry forward on touch', async () => {
    const session = sessionData(1);
    await getRepository(Session).insert({
      id: 'sid',
      json: JSON.stringify(session),
      expiredAt: Date.now() + 60_000,
    });

    await touch('sid', session);

    const row = await getRepository(Session).findOneByOrFail({ id: 'sid' });
    assert.equal(
      Number(row.expiredAt),
      Number(session.cookie.expires) + 24 * 60 * 60 * 1000
    );
  });

  it('deletes expired rows on set', async () => {
    const repository = getRepository(Session);
    await repository.insert([
      { id: 'expired', json: '{}', expiredAt: Date.now() - 1000 },
      {
        id: 'destroyed',
        json: '{}',
        expiredAt: Date.now() - 1000,
        destroyedAt: new Date(),
      },
    ]);

    await set('sid', sessionData(1));

    const rows = await repository.find({ withDeleted: true });
    assert.deepEqual(
      rows.map((row) => row.id),
      ['sid']
    );
  });
});
