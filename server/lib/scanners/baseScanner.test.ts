import {
  MediaRequestStatus,
  MediaStatus,
  MediaType,
} from '@server/constants/media';
import { getRepository } from '@server/datasource';
import Media from '@server/entity/Media';
import MediaRequest from '@server/entity/MediaRequest';
import Season from '@server/entity/Season';
import SeasonRequest from '@server/entity/SeasonRequest';
import { User } from '@server/entity/User';
import type { ProcessableSeason } from '@server/lib/scanners/baseScanner';
import BaseScanner from '@server/lib/scanners/baseScanner';
import { getSettings } from '@server/lib/settings';
import { setupTestDb } from '@server/test/db';
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { Repository } from 'typeorm';

type SaveMethod = (this: unknown, ...args: unknown[]) => Promise<unknown>;

const repositorySave = Repository.prototype.save as unknown as SaveMethod;

mock.method(MediaRequest, 'sendNotification', async () => undefined);

setupTestDb();

class HarnessScanner extends BaseScanner<unknown> {
  public constructor(declineRequestsOnStatusReset?: boolean) {
    super('Harness Scan');

    if (declineRequestsOnStatusReset !== undefined) {
      this.declineRequestsOnStatusReset = declineRequestsOnStatusReset;
    }
  }

  public async scanShow(
    tmdbId: number,
    seasons: ProcessableSeason[]
  ): Promise<void> {
    await this.processSeasons(tmdbId, seasons);
    await this.resolve();
  }

  public processSeasons(
    tmdbId: number,
    seasons: ProcessableSeason[]
  ): Promise<void> {
    return this.processShow(tmdbId, undefined, seasons, {
      title: 'Test Show',
    });
  }

  public createShow(tmdbId: number, tvdbId: number): Promise<void> {
    return this.processShow(
      tmdbId,
      tvdbId,
      [{ seasonNumber: 1, episodes: 10, episodes4k: 0, totalEpisodes: 10 }],
      { title: 'Test Show' }
    );
  }

  public scanAbandonedMovie(tmdbId: number): Promise<void> {
    return this.processMovie(tmdbId, {
      title: 'Test Movie',
      processing: false,
      hasFile: false,
    });
  }

  // Most permissive resolver possible, so a survivor means nothing was recorded.
  public resolve(): Promise<void> {
    return this.resolveStatusResets(() => true);
  }
}

// Identical to what plex/index.ts and jellyfin/index.ts push for a season the library lacks.
const LIBRARY_HAS_NO_EPISODES: ProcessableSeason[] = [
  {
    seasonNumber: 1,
    episodes: 0,
    episodes4k: 0,
    totalEpisodes: 10,
  },
];

async function seedInFlightShow(
  tmdbId: number,
  seasons = [
    new Season({
      seasonNumber: 1,
      status: MediaStatus.PROCESSING,
      status4k: MediaStatus.UNKNOWN,
    }),
  ]
): Promise<MediaRequest> {
  const mediaRepository = getRepository(Media);
  const requestRepository = getRepository(MediaRequest);
  const userRepository = getRepository(User);

  const requestedBy = await userRepository.findOneOrFail({ where: { id: 1 } });

  const media = await mediaRepository.save(
    new Media({
      tmdbId,
      mediaType: MediaType.TV,
      status: MediaStatus.PROCESSING,
      status4k: MediaStatus.UNKNOWN,
      seasons,
    })
  );

  // sendToSonarr runs on insert and only bails when no server is configured,
  // so leftover settings from another test would reach TMDB and fail the request.
  const settings = getSettings();
  settings.radarr = [];
  settings.sonarr = [];

  return requestRepository.save(
    new MediaRequest({
      type: MediaType.TV,
      status: MediaRequestStatus.APPROVED,
      media,
      requestedBy,
      is4k: false,
      seasons: [
        new SeasonRequest({
          seasonNumber: 1,
          status: MediaRequestStatus.APPROVED,
        }),
      ],
    })
  );
}

async function seedInFlightMovie(tmdbId: number): Promise<MediaRequest> {
  const mediaRepository = getRepository(Media);
  const requestRepository = getRepository(MediaRequest);
  const userRepository = getRepository(User);

  const requestedBy = await userRepository.findOneOrFail({ where: { id: 1 } });

  const media = await mediaRepository.save(
    new Media({
      tmdbId,
      mediaType: MediaType.MOVIE,
      status: MediaStatus.PROCESSING,
      status4k: MediaStatus.UNKNOWN,
    })
  );

  // sendToRadarr runs on insert and only bails when no server is configured,
  // so leftover settings from another test would reach TMDB and fail the request.
  const settings = getSettings();
  settings.radarr = [];
  settings.sonarr = [];

  return requestRepository.save(
    new MediaRequest({
      type: MediaType.MOVIE,
      status: MediaRequestStatus.APPROVED,
      media,
      requestedBy,
      is4k: false,
    })
  );
}

describe('BaseScanner', () => {
  describe('declineRequestsOnStatusReset gate', () => {
    it('leaves the request alone for a scanner that has not opted in', async () => {
      const requestRepository = getRepository(MediaRequest);
      const request = await seedInFlightShow(7001);

      await new HarnessScanner().scanShow(7001, LIBRARY_HAS_NO_EPISODES);

      const updated = await requestRepository.findOneOrFail({
        where: { id: request.id },
      });

      assert.strictEqual(updated.status, MediaRequestStatus.APPROVED);
    });

    it('declines the request for a scanner that has opted in', async () => {
      const requestRepository = getRepository(MediaRequest);
      const request = await seedInFlightShow(7002);

      await new HarnessScanner(true).scanShow(7002, LIBRARY_HAS_NO_EPISODES);

      const updated = await requestRepository.findOneOrFail({
        where: { id: request.id },
      });

      assert.strictEqual(updated.status, MediaRequestStatus.DECLINED);
    });

    it('resets a season in the loop for a scanner that has not opted in', async () => {
      const mediaRepository = getRepository(Media);
      const requestRepository = getRepository(MediaRequest);
      const request = await seedInFlightShow(7005);

      await new HarnessScanner().processSeasons(7005, LIBRARY_HAS_NO_EPISODES);

      const media = await mediaRepository.findOneOrFail({
        where: { tmdbId: 7005 },
      });
      const updated = await requestRepository.findOneOrFail({
        where: { id: request.id },
      });

      assert.strictEqual(media.seasons[0].status, MediaStatus.UNKNOWN);
      assert.strictEqual(media.status, MediaStatus.UNKNOWN);
      assert.strictEqual(updated.status, MediaRequestStatus.APPROVED);
    });

    it('leaves a show alone at resolve time once something else has set it processing', async () => {
      const mediaRepository = getRepository(Media);
      const requestRepository = getRepository(MediaRequest);
      const request = await seedInFlightShow(7006, []);
      const scanner = new HarnessScanner(true);

      await scanner.processSeasons(7006, LIBRARY_HAS_NO_EPISODES);

      const revived = await mediaRepository.findOneOrFail({
        where: { tmdbId: 7006 },
      });
      revived.status = MediaStatus.PROCESSING;
      await mediaRepository.save(revived);

      await scanner.resolve();

      const media = await mediaRepository.findOneOrFail({
        where: { tmdbId: 7006 },
      });
      const updated = await requestRepository.findOneOrFail({
        where: { id: request.id },
      });

      assert.strictEqual(media.status, MediaStatus.PROCESSING);
      assert.strictEqual(updated.status, MediaRequestStatus.APPROVED);
    });

    it('keeps a season a failed request covers at resolve time', async () => {
      const request = await seedInFlightShow(7007);
      request.status = MediaRequestStatus.FAILED;
      await getRepository(MediaRequest).save(request);

      await new HarnessScanner(true).scanShow(7007, LIBRARY_HAS_NO_EPISODES);

      const media = await getRepository(Media).findOneOrFail({
        where: { tmdbId: 7007 },
      });

      assert.strictEqual(media.seasons[0].status, MediaStatus.PROCESSING);
    });

    it('resets a season a failed request has completed at resolve time', async () => {
      const request = await seedInFlightShow(7008);
      request.status = MediaRequestStatus.FAILED;
      request.seasons[0].status = MediaRequestStatus.COMPLETED;
      await getRepository(MediaRequest).save(request);

      await new HarnessScanner(true).scanShow(7008, LIBRARY_HAS_NO_EPISODES);

      const media = await getRepository(Media).findOneOrFail({
        where: { tmdbId: 7008 },
      });

      assert.strictEqual(media.seasons[0].status, MediaStatus.UNKNOWN);
    });

    it('resets a movie in the loop for a scanner that has not opted in', async () => {
      const mediaRepository = getRepository(Media);
      const requestRepository = getRepository(MediaRequest);
      const request = await seedInFlightMovie(7003);

      await new HarnessScanner().scanAbandonedMovie(7003);

      const media = await mediaRepository.findOneOrFail({
        where: { tmdbId: 7003 },
      });
      const updated = await requestRepository.findOneOrFail({
        where: { id: request.id },
      });

      assert.strictEqual(media.status, MediaStatus.UNKNOWN);
      assert.strictEqual(updated.status, MediaRequestStatus.APPROVED);
    });

    it('defers a movie reset to the resolve pass for a scanner that has opted in', async () => {
      const mediaRepository = getRepository(Media);
      const requestRepository = getRepository(MediaRequest);
      const request = await seedInFlightMovie(7004);
      const scanner = new HarnessScanner(true);

      await scanner.scanAbandonedMovie(7004);

      const duringScan = await mediaRepository.findOneOrFail({
        where: { tmdbId: 7004 },
      });
      assert.strictEqual(duringScan.status, MediaStatus.PROCESSING);

      await scanner.resolve();

      const afterResolve = await mediaRepository.findOneOrFail({
        where: { tmdbId: 7004 },
      });
      const updated = await requestRepository.findOneOrFail({
        where: { id: request.id },
      });

      assert.strictEqual(afterResolve.status, MediaStatus.UNKNOWN);
      assert.strictEqual(updated.status, MediaRequestStatus.DECLINED);
    });
  });

  describe('new show TVDB ID conflicts', () => {
    it('keeps the TVDB ID when saving a new show fails for another reason', async (t) => {
      let failed = false;
      t.mock.method(
        Repository.prototype as unknown as { save: SaveMethod },
        'save',
        function (this: unknown, ...args: unknown[]) {
          if (!failed && args[0] instanceof Media && args[0].tmdbId === 7101) {
            failed = true;
            return Promise.reject(new Error('SQLITE_BUSY: database is locked'));
          }

          return repositorySave.apply(this, args);
        }
      );

      await assert.rejects(new HarnessScanner().createShow(7101, 81101));

      assert.strictEqual(
        await getRepository(Media).findOne({ where: { tmdbId: 7101 } }),
        null
      );
    });

    it('drops the TVDB ID from a new show when another row claims it first', async (t) => {
      let claimed = false;
      t.mock.method(
        Repository.prototype as unknown as { save: SaveMethod },
        'save',
        async function (this: unknown, ...args: unknown[]) {
          if (!claimed && args[0] instanceof Media && args[0].tmdbId === 7102) {
            claimed = true;
            await repositorySave.call(
              this,
              new Media({
                tmdbId: 7103,
                tvdbId: 81102,
                mediaType: MediaType.TV,
                status: MediaStatus.UNKNOWN,
                status4k: MediaStatus.UNKNOWN,
              })
            );
          }

          return repositorySave.apply(this, args);
        }
      );

      await new HarnessScanner().createShow(7102, 81102);

      const mediaRepository = getRepository(Media);
      const created = await mediaRepository.findOneOrFail({
        where: { tmdbId: 7102 },
      });
      const owner = await mediaRepository.findOneOrFail({
        where: { tvdbId: 81102 },
      });

      assert.strictEqual(created.tvdbId, null);
      assert.strictEqual(owner.tmdbId, 7103);
    });
  });
});
