import { getRepository } from '@server/datasource';
import { Session } from '@server/entity/Session';
import type { SessionData } from 'express-session';
import { Store } from 'express-session';
import { LessThan, LessThanOrEqual, MoreThan } from 'typeorm';

const ONE_DAY = 24 * 60 * 60 * 1000;

// A day past the cookie so a row renewed at most daily never expires before it
function expiryOf(session: SessionData) {
  return (session.cookie.expires?.getTime() ?? Date.now() + ONE_DAY) + ONE_DAY;
}

export class SessionStore extends Store {
  private repository = getRepository(Session);

  get(
    sid: string,
    callback: (err: unknown, session?: SessionData | null) => void
  ) {
    this.read(sid).then((session) => callback(null, session), callback);
  }

  set(sid: string, session: SessionData, callback?: (err?: unknown) => void) {
    this.write(sid, session).then(
      () => callback?.(),
      (err) => callback?.(err)
    );
  }

  destroy(sid: string, callback?: (err?: unknown) => void) {
    this.repository.delete({ id: sid }).then(
      () => callback?.(),
      (err) => callback?.(err)
    );
  }

  touch(sid: string, session: SessionData, callback?: (err?: unknown) => void) {
    this.renew(sid, session).then(
      () => callback?.(),
      (err) => callback?.(err)
    );
  }

  private async read(sid: string) {
    const row = await this.repository.findOne({
      where: { id: sid, expiredAt: MoreThan(Date.now()) },
    });

    return row ? (JSON.parse(row.json) as SessionData) : null;
  }

  private async write(sid: string, session: SessionData) {
    await this.repository.delete({ expiredAt: LessThanOrEqual(Date.now()) });
    await this.repository.upsert(
      {
        id: sid,
        json: JSON.stringify(session),
        expiredAt: expiryOf(session),
      },
      ['id']
    );
  }

  private async renew(sid: string, session: SessionData) {
    const expiredAt = expiryOf(session);
    await this.repository.update(
      { id: sid, expiredAt: LessThan(expiredAt - ONE_DAY) },
      { expiredAt }
    );
  }
}
