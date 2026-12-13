import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import type {
  AddSeriesOptions,
  SonarrSeries,
} from '@server/api/servarr/sonarr';
import SonarrAPI from '@server/api/servarr/sonarr';
import TheMovieDb from '@server/api/themoviedb';
import { ANIME_KEYWORD_ID } from '@server/api/themoviedb/constants';
import type { TmdbTvDetails } from '@server/api/themoviedb/interfaces';
import Tvdb from '@server/api/tvdb';
import type { TvdbOfficialSeason } from '@server/api/tvdb/interfaces';
import {
  MediaRequestFailureReason,
  MediaRequestStatus,
  MediaStatus,
  MediaType,
} from '@server/constants/media';
import { getRepository } from '@server/datasource';
import Media from '@server/entity/Media';
import { MediaRequest } from '@server/entity/MediaRequest';
import Season from '@server/entity/Season';
import SeasonRequest from '@server/entity/SeasonRequest';
import { User } from '@server/entity/User';
import { Notification } from '@server/lib/notifications';
import { Permission } from '@server/lib/permissions';
import { MetadataProviderType, getSettings } from '@server/lib/settings';
import { MediaRequestSubscriber } from '@server/subscriber/MediaRequestSubscriber';
import { setupTestDb } from '@server/test/db';
import type { AxiosResponse } from 'axios';
import { AxiosError } from 'axios';
import { In } from 'typeorm';

let tvShow: TmdbTvDetails | Error;

Object.defineProperty(TheMovieDb.prototype, 'getTvShow', {
  get() {
    return async () => {
      if (tvShow instanceof Error) {
        throw tvShow;
      }

      return tvShow;
    };
  },
  set() {},
  configurable: true,
});

let dispatchSettled: Promise<void> | undefined;
let settleDispatch: () => void = () => undefined;

// the detached addSeries chain calls clearCache in its finally, after its writes
Object.defineProperty(SonarrAPI.prototype, 'clearCache', {
  get() {
    return () => settleDispatch();
  },
  set() {},
  configurable: true,
});

function fakeShow(
  tmdbId: number,
  seasons: { season_number: number; air_date: string }[],
  tvdbId?: number
): TmdbTvDetails {
  return {
    id: tmdbId,
    name: 'Test Show',
    external_ids: { tvdb_id: tvdbId },
    keywords: { results: [] },
    seasons: seasons.map((season) => ({ ...season, episode_count: 10 })),
  } as unknown as TmdbTvDetails;
}

function configureSonarr(): void {
  getSettings().sonarr = [
    {
      id: 0,
      name: 'Sonarr',
      hostname: 'localhost',
      port: 8989,
      apiKey: 'test-key',
      baseUrl: '',
      useSsl: false,
      activeProfileId: 1,
      activeProfileName: 'HD',
      activeDirectory: '/tv',
      activeLanguageProfileId: 1,
      animeTags: [],
      seriesType: 'standard',
      animeSeriesType: 'anime',
      monitorNewItems: 'all',
      enableSeasonFolders: true,
      is4k: false,
      tags: [],
      isDefault: true,
      syncEnabled: true,
      preventSearch: false,
      tagRequests: false,
      overrideRule: [],
      externalUrl: '',
    },
  ];
}

function mockSendNotification() {
  return mock.method(MediaRequest, 'sendNotification', async () => undefined)
    .mock;
}

let sendNotification: ReturnType<typeof mockSendNotification>;

function stubProviders({
  resolveTvdbId = null,
  officialSeasons = [],
  sonarrSeries = null,
  addSeriesError,
}: {
  resolveTvdbId?: number | null | (() => Promise<number | null>);
  officialSeasons?:
    | TvdbOfficialSeason[]
    | null
    | Error
    | ((tvdbId: number) => TvdbOfficialSeason[]);
  sonarrSeries?: Partial<SonarrSeries> | null;
  addSeriesError?: Error;
}) {
  mock.method(
    Tvdb,
    'getInstance',
    async () =>
      ({
        resolveTvdbId: async () =>
          typeof resolveTvdbId === 'function' ? resolveTvdbId() : resolveTvdbId,
        getOfficialSeasons: async (tvdbId: number) => {
          if (officialSeasons instanceof Error) {
            throw officialSeasons;
          }

          return typeof officialSeasons === 'function'
            ? officialSeasons(tvdbId)
            : officialSeasons;
        },
      }) as unknown as Tvdb
  );

  mock.method(
    SonarrAPI.prototype,
    'getSeriesByTmdbId',
    async () => sonarrSeries as SonarrSeries | null
  );

  return mock.method(SonarrAPI.prototype, 'addSeries', async () => {
    dispatchSettled = new Promise((resolve) => {
      settleDispatch = () => resolve();
    });

    if (addSeriesError) {
      throw addSeriesError;
    }

    return { id: 1, titleSlug: 'test-show' } as unknown as SonarrSeries;
  }).mock;
}

async function seedApprovedRequest(
  tmdbId: number,
  seasonNumbers: number[],
  tvdbId?: number,
  seasonAliases?: Record<number, number>
) {
  const requester = await getRepository(User).findOneOrFail({
    where: { email: 'demo@seerr.dev' },
  });

  const media = await getRepository(Media).save(
    new Media({
      mediaType: MediaType.TV,
      tmdbId,
      tvdbId,
      status: MediaStatus.PENDING,
      status4k: MediaStatus.UNKNOWN,
      // every other case keeps an empty seasons relation
      ...(seasonAliases
        ? {
            seasons: seasonNumbers.map(
              (seasonNumber) =>
                new Season({
                  seasonNumber,
                  dispatchedSeasonNumber: seasonAliases[seasonNumber] ?? null,
                  status: MediaStatus.PENDING,
                  status4k: MediaStatus.UNKNOWN,
                })
            ),
          }
        : {}),
    })
  );

  // insert with listeners off so the subscriber under test does not run on seed
  const inserted = await getRepository(MediaRequest)
    .createQueryBuilder()
    .insert()
    .into(MediaRequest)
    .values({
      status: MediaRequestStatus.APPROVED,
      media: { id: media.id },
      requestedBy: { id: requester.id },
      type: MediaType.TV,
      is4k: false,
    })
    .callListeners(false)
    .execute();

  const requestId = inserted.identifiers[0].id as number;

  await getRepository(SeasonRequest).save(
    seasonNumbers.map(
      (seasonNumber) =>
        new SeasonRequest({
          seasonNumber,
          status: MediaRequestStatus.APPROVED,
          request: { id: requestId } as MediaRequest,
        })
    )
  );

  const entity = await getRepository(MediaRequest).findOneOrFail({
    where: { id: requestId },
    relations: { media: true, seasons: true, requestedBy: true },
  });

  return { entity, media };
}

async function run(entity: MediaRequest) {
  dispatchSettled = undefined;

  await new MediaRequestSubscriber().sendToSonarr(
    entity,
    getRepository(MediaRequest).manager
  );

  await dispatchSettled;
}

function storedMedia(id: number) {
  return getRepository(Media).findOneOrFail({ where: { id } });
}

function storedRequest(id: number) {
  return getRepository(MediaRequest).findOneOrFail({ where: { id } });
}

function useTvdbProvider(t: TestContext) {
  const { metadataSettings } = getSettings();
  const prior = metadataSettings.tv;
  metadataSettings.tv = MetadataProviderType.TVDB;
  t.after(() => {
    metadataSettings.tv = prior;
  });
}

setupTestDb();

beforeEach(() => {
  configureSonarr();
  sendNotification = mockSendNotification();
});

afterEach(() => mock.restoreAll());

function fakeTmdbShow(
  tmdbId: number,
  keywordIds: number[] = []
): TmdbTvDetails {
  return {
    id: tmdbId,
    content_ratings: { results: [] },
    created_by: [],
    episode_run_time: [],
    first_air_date: '2024-01-01',
    genres: [],
    homepage: '',
    in_production: false,
    languages: ['en'],
    last_air_date: '2024-01-01',
    name: 'Test Show',
    networks: [],
    number_of_episodes: 10,
    number_of_seasons: 1,
    origin_country: ['US'],
    original_language: 'en',
    original_name: 'Test Show',
    overview: '',
    popularity: 0,
    production_companies: [],
    production_countries: [],
    spoken_languages: [],
    seasons: [
      {
        id: 1,
        air_date: '2024-01-01',
        episode_count: 10,
        name: 'Season 1',
        overview: '',
        season_number: 1,
      },
    ],
    status: 'Ended',
    type: 'Scripted',
    vote_average: 0,
    vote_count: 0,
    aggregate_credits: { cast: [] },
    credits: { crew: [] },
    external_ids: { tvdb_id: 550 },
    keywords: {
      results: keywordIds.map((id) => ({ id, name: `keyword-${id}` })),
    },
    videos: { results: [] },
  } as unknown as TmdbTvDetails;
}

async function seedApprovedTvRequest(
  overrides: Partial<MediaRequest> = {}
): Promise<MediaRequest> {
  const userRepo = getRepository(User);
  const mediaRepo = getRepository(Media);
  const requestRepo = getRepository(MediaRequest);

  const requestedBy = await userRepo.findOneOrFail({
    where: { email: 'demo@seerr.dev' },
  });

  const media = await mediaRepo.save(
    new Media({
      mediaType: MediaType.TV,
      tmdbId: 1050,
      tvdbId: 550,
      status: MediaStatus.PROCESSING,
      status4k: MediaStatus.UNKNOWN,
      seasons: [
        new Season({
          seasonNumber: 1,
          status: MediaStatus.PROCESSING,
          status4k: MediaStatus.UNKNOWN,
        }),
      ],
    })
  );

  const created = await requestRepo.save(
    new MediaRequest({
      type: MediaType.TV,
      status: MediaRequestStatus.PENDING,
      media,
      requestedBy,
      is4k: false,
      seasons: [
        new SeasonRequest({
          seasonNumber: 1,
          status: MediaRequestStatus.PENDING,
        }),
      ],
      ...overrides,
    })
  );

  const request = await requestRepo.findOneOrFail({
    where: { id: created.id },
    relations: { requestedBy: true, media: true, seasons: true },
  });

  // Approved in memory only, as saving it would dispatch through the subscriber
  request.status = MediaRequestStatus.APPROVED;

  return request;
}

async function sendToSonarr(request: MediaRequest): Promise<void> {
  const subscriber = new MediaRequestSubscriber();
  await subscriber.sendToSonarr(request, getRepository(MediaRequest).manager);
  // addSeries is dispatched detached from the send, so let it settle
  await new Promise((resolve) => setImmediate(resolve));
}

describe('MediaRequestSubscriber', () => {
  let addSeries: ReturnType<typeof stubProviders>;

  beforeEach(() => {
    addSeries = stubProviders({});
    tvShow = fakeTmdbShow(1050, [ANIME_KEYWORD_ID]);
  });

  describe('sonarr anime routing', () => {
    it('uses the anime directory and profile when the request stores no overrides', async () => {
      Object.assign(getSettings().sonarr[0], {
        activeAnimeDirectory: '/anime',
        activeAnimeProfileId: 7,
      });

      await sendToSonarr(await seedApprovedTvRequest());

      const options = addSeries.calls[0].arguments[0] as AddSeriesOptions;
      assert.equal(options.rootFolderPath, '/anime');
      assert.equal(options.profileId, 7);
    });

    it('honors a stored override that matches the standard directory', async () => {
      Object.assign(getSettings().sonarr[0], {
        activeAnimeDirectory: '/anime',
        activeAnimeProfileId: 7,
      });

      await sendToSonarr(
        await seedApprovedTvRequest({ rootFolder: '/tv', profileId: 1 })
      );

      const options = addSeries.calls[0].arguments[0] as AddSeriesOptions;
      assert.equal(options.rootFolderPath, '/tv');
      assert.equal(options.profileId, 1);
    });

    it('stores the anime default an advanced requester sent as null and dispatches it', async () => {
      Object.assign(getSettings().sonarr[0], {
        activeAnimeDirectory: '/anime',
      });

      const userRepo = getRepository(User);
      const requester = await userRepo.findOneOrFail({
        where: { email: 'demo@seerr.dev' },
      });
      requester.permissions =
        Permission.REQUEST |
        Permission.REQUEST_ADVANCED |
        Permission.AUTO_APPROVE;
      await userRepo.save(requester);

      const request = await MediaRequest.request(
        {
          mediaType: MediaType.TV,
          mediaId: 1050,
          seasons: [1],
          serverId: 0,
          rootFolder: '/anime',
        },
        requester
      );
      await new Promise((resolve) => setImmediate(resolve));

      const saved = await getRepository(MediaRequest).findOneOrFail({
        where: { id: request.id },
      });
      const options = addSeries.calls[0].arguments[0] as AddSeriesOptions;
      assert.equal(saved.rootFolder, null);
      assert.equal(options.rootFolderPath, '/anime');
    });
  });
});

describe('MediaRequestSubscriber sendToSonarr, TVDB ID resolution', () => {
  it('persists a TVDB ID resolved from TheTVDB', async () => {
    tvShow = fakeShow(90001, [{ season_number: 1, air_date: '2020-01-05' }]);
    const addSeries = stubProviders({
      resolveTvdbId: 184871,
      officialSeasons: [{ seasonNumber: 1, firstAired: '2020-01-05' }],
    });

    const { entity, media } = await seedApprovedRequest(90001, [1]);
    await run(entity);

    assert.strictEqual((await storedMedia(media.id)).tvdbId, 184871);
    assert.strictEqual(addSeries.callCount(), 1);
  });

  it('keeps a status a scan wrote while the ID was being resolved', async () => {
    tvShow = fakeShow(90006, [{ season_number: 1, air_date: '2020-01-05' }]);
    let mediaId = 0;
    const addSeries = stubProviders({
      resolveTvdbId: async () => {
        await getRepository(Media).update(mediaId, {
          status: MediaStatus.PARTIALLY_AVAILABLE,
        });
        return 184871;
      },
      officialSeasons: [{ seasonNumber: 1, firstAired: '2020-01-05' }],
    });

    const { entity, media } = await seedApprovedRequest(90006, [1]);
    mediaId = media.id;
    await run(entity);

    const stored = await storedMedia(media.id);
    assert.strictEqual(stored.status, MediaStatus.PARTIALLY_AVAILABLE);
    assert.strictEqual(stored.tvdbId, 184871);
    assert.strictEqual(addSeries.callCount(), 1);
  });

  it('sends the TVDB ID another request stored while this one was resolving', async () => {
    tvShow = fakeShow(90007, [{ season_number: 1, air_date: '2020-01-05' }]);
    let mediaId = 0;
    const addSeries = stubProviders({
      resolveTvdbId: async () => {
        await getRepository(Media).update(mediaId, { tvdbId: 184872 });
        return 184871;
      },
      officialSeasons: [{ seasonNumber: 1, firstAired: '2020-01-05' }],
    });

    const { entity, media } = await seedApprovedRequest(90007, [1]);
    mediaId = media.id;
    await run(entity);

    const options = addSeries.calls[0].arguments[0] as { tvdbid: number };
    assert.strictEqual(options.tvdbid, 184872);
    assert.strictEqual((await storedMedia(media.id)).tvdbId, 184872);
  });

  it('fails the request when the TVDB ID another request stored does not match', async () => {
    tvShow = fakeShow(90008, [{ season_number: 1, air_date: '2020-01-05' }]);
    let mediaId = 0;
    const addSeries = stubProviders({
      resolveTvdbId: async () => {
        await getRepository(Media).update(mediaId, { tvdbId: 184872 });
        return 184871;
      },
      officialSeasons: (tvdbId) => [
        {
          seasonNumber: 1,
          firstAired: tvdbId === 184871 ? '2020-01-05' : '2017-08-01',
        },
      ],
    });

    const { entity, media } = await seedApprovedRequest(90008, [1]);
    mediaId = media.id;
    await run(entity);

    assert.strictEqual(
      (await storedRequest(entity.id)).status,
      MediaRequestStatus.FAILED
    );
    assert.strictEqual(addSeries.callCount(), 0);
  });

  it('falls back to Sonarr when TheTVDB cannot resolve the ID', async () => {
    tvShow = fakeShow(90002, [{ season_number: 1, air_date: '2020-01-05' }]);
    const addSeries = stubProviders({
      resolveTvdbId: null,
      sonarrSeries: { tvdbId: 555555 },
      officialSeasons: [{ seasonNumber: 1, firstAired: '2020-01-05' }],
    });

    const { entity, media } = await seedApprovedRequest(90002, [1]);
    await run(entity);

    assert.strictEqual((await storedMedia(media.id)).tvdbId, 555555);
    assert.strictEqual(addSeries.callCount(), 1);
  });

  it('sends and stores the TVDB ID picked at request time', async () => {
    tvShow = fakeShow(90040, [{ season_number: 1, air_date: '2020-01-05' }]);
    const addSeries = stubProviders({
      resolveTvdbId: 184872,
      officialSeasons: [{ seasonNumber: 1, firstAired: '2020-01-05' }],
    });

    const { entity, media } = await seedApprovedRequest(90040, [1]);
    await getRepository(MediaRequest).update(entity.id, {
      overrideTvdbId: 184871,
    });
    entity.overrideTvdbId = 184871;
    await run(entity);

    const options = addSeries.calls[0].arguments[0] as { tvdbid: number };
    assert.strictEqual(options.tvdbid, 184871);
    assert.strictEqual((await storedMedia(media.id)).tvdbId, 184871);
  });

  it('persists the resolved TVDB ID even when another media row owns it', async () => {
    tvShow = fakeShow(90003, [{ season_number: 1, air_date: '2020-01-05' }]);
    const addSeries = stubProviders({
      resolveTvdbId: 184871,
      officialSeasons: [{ seasonNumber: 1, firstAired: '2020-01-05' }],
    });

    await getRepository(Media).save(
      new Media({
        mediaType: MediaType.TV,
        tmdbId: 90099,
        tvdbId: 184871,
        status: MediaStatus.UNKNOWN,
        status4k: MediaStatus.UNKNOWN,
      })
    );

    const { entity, media } = await seedApprovedRequest(90003, [1]);
    await run(entity);

    assert.strictEqual((await storedMedia(media.id)).tvdbId, 184871);
    assert.strictEqual(addSeries.callCount(), 1);
  });

  it('fails the request without deleting it when nothing resolves the ID', async () => {
    tvShow = fakeShow(90004, [{ season_number: 1, air_date: '2020-01-05' }]);
    const addSeries = stubProviders({
      resolveTvdbId: null,
      sonarrSeries: null,
    });

    const { entity, media } = await seedApprovedRequest(90004, [1]);
    await run(entity);

    assert.strictEqual(
      (await storedRequest(entity.id)).status,
      MediaRequestStatus.FAILED
    );
    assert.strictEqual(
      (await storedRequest(entity.id)).failureReason,
      MediaRequestFailureReason.TVDB_ID_UNRESOLVED
    );
    assert.strictEqual(addSeries.callCount(), 0);
    assert.strictEqual(sendNotification.callCount(), 1);
    assert.strictEqual(
      sendNotification.calls[0].arguments[2],
      Notification.MEDIA_FAILED
    );
    await assert.doesNotReject(() => storedMedia(media.id));
  });

  it('marks the title and seasons requested when an approved request fails to send', async () => {
    tvShow = fakeShow(90009, [{ season_number: 1, air_date: '2020-01-05' }]);
    stubProviders({ resolveTvdbId: null, sonarrSeries: null });

    const { entity, media } = await seedApprovedRequest(90009, [1]);
    const requestRepository = getRepository(MediaRequest);
    await requestRepository.update(entity.id, {
      status: MediaRequestStatus.PENDING,
    });
    await getRepository(SeasonRequest).update(
      entity.seasons.map((season) => season.id),
      { status: MediaRequestStatus.PENDING }
    );

    const pending = await requestRepository.findOneOrFail({
      where: { id: entity.id },
      relations: { media: true, seasons: true, requestedBy: true },
    });
    pending.status = MediaRequestStatus.APPROVED;
    await requestRepository.save(pending);

    assert.strictEqual(
      (await storedRequest(entity.id)).status,
      MediaRequestStatus.FAILED
    );
    assert.strictEqual(
      (await storedMedia(media.id)).status,
      MediaStatus.PROCESSING
    );

    const seasons = await getRepository(SeasonRequest).findBy({
      id: In(entity.seasons.map((season) => season.id)),
    });
    assert.deepStrictEqual(
      seasons.map((season) => season.status),
      [MediaRequestStatus.APPROVED]
    );
  });
});

describe('MediaRequestSubscriber sendToSonarr, season guard', () => {
  it('fails the request when a requested season does not match TVDB', async () => {
    tvShow = fakeShow(90011, [{ season_number: 8, air_date: '2024-09-24' }]);
    const addSeries = stubProviders({
      resolveTvdbId: 184871,
      officialSeasons: [{ seasonNumber: 8, firstAired: '2017-08-01' }],
    });

    const { entity, media } = await seedApprovedRequest(90011, [8]);
    await run(entity);

    assert.strictEqual(
      (await storedRequest(entity.id)).status,
      MediaRequestStatus.FAILED
    );
    assert.strictEqual(
      (await storedRequest(entity.id)).failureReason,
      MediaRequestFailureReason.SEASON_NUMBERING_MISMATCH
    );
    assert.strictEqual(addSeries.callCount(), 0);
    assert.strictEqual(
      sendNotification.calls[0].arguments[2],
      Notification.MEDIA_FAILED
    );
    assert.strictEqual((await storedMedia(media.id)).tvdbId, null);
  });

  it('dispatches TheTVDB season numbers when TheTVDB is the metadata provider', async (t) => {
    useTvdbProvider(t);
    tvShow = fakeShow(90022, [{ season_number: 8, air_date: '2024-09-24' }]);
    const addSeries = stubProviders({
      resolveTvdbId: 184871,
      officialSeasons: [{ seasonNumber: 8, firstAired: '2017-08-01' }],
    });

    const { entity } = await seedApprovedRequest(90022, [8]);
    await run(entity);

    assert.strictEqual(entity.status, MediaRequestStatus.APPROVED);
    assert.strictEqual(addSeries.callCount(), 1);
  });

  it('checks a request made with TMDB numbering after TheTVDB becomes the provider', async (t) => {
    useTvdbProvider(t);
    tvShow = fakeShow(90041, [{ season_number: 8, air_date: '2024-09-24' }]);
    const addSeries = stubProviders({
      resolveTvdbId: 184871,
      officialSeasons: [{ seasonNumber: 8, firstAired: '2017-08-01' }],
    });

    const { entity } = await seedApprovedRequest(90041, [8]);
    await getRepository(MediaRequest).update(entity.id, {
      tvdbNumbering: false,
    });
    entity.tvdbNumbering = false;
    await run(entity);

    assert.strictEqual(
      (await storedRequest(entity.id)).status,
      MediaRequestStatus.FAILED
    );
    assert.strictEqual(addSeries.callCount(), 0);
  });

  it('checks a listing picked by name when TheTVDB is the metadata provider', async (t) => {
    useTvdbProvider(t);
    tvShow = fakeShow(90024, [{ season_number: 8, air_date: '2024-09-24' }]);
    const addSeries = stubProviders({
      resolveTvdbId: null,
      officialSeasons: [{ seasonNumber: 8, firstAired: '2017-08-01' }],
    });

    const { entity } = await seedApprovedRequest(90024, [8], 184871);
    await run(entity);

    assert.strictEqual(
      (await storedRequest(entity.id)).status,
      MediaRequestStatus.FAILED
    );
    assert.strictEqual(addSeries.callCount(), 0);
  });

  it('checks a TheTVDB-numbered request against the series TheTVDB listed it under', async (t) => {
    useTvdbProvider(t);
    tvShow = fakeShow(90060, [{ season_number: 2, air_date: '2021-01-05' }]);
    const addSeries = stubProviders({
      resolveTvdbId: 300002,
      officialSeasons: [{ seasonNumber: 2, firstAired: '2022-04-01' }],
    });

    const { entity } = await seedApprovedRequest(90060, [2], 300001);
    await run(entity);

    assert.strictEqual(addSeries.callCount(), 1);
  });

  it('checks a TheTVDB-numbered request against the series its numbers came from', async () => {
    tvShow = fakeShow(
      90061,
      [{ season_number: 2, air_date: '2021-01-05' }],
      300002
    );
    const addSeries = stubProviders({
      officialSeasons: (tvdbId) => [
        {
          seasonNumber: 2,
          firstAired: tvdbId === 300001 ? '2021-01-05' : '2022-04-01',
        },
      ],
    });

    const { entity } = await seedApprovedRequest(90061, [2]);
    entity.tvdbNumbering = true;
    entity.numberingTvdbId = 300001;
    await run(entity);

    assert.strictEqual(
      (await storedRequest(entity.id)).status,
      MediaRequestStatus.FAILED
    );
    assert.strictEqual(addSeries.callCount(), 0);
  });

  it('stores the listed series on a TheTVDB-numbered request that fails the check', async (t) => {
    useTvdbProvider(t);
    tvShow = fakeShow(90062, [{ season_number: 2, air_date: '2021-01-05' }]);
    stubProviders({
      resolveTvdbId: 300001,
      officialSeasons: (tvdbId) => [
        {
          seasonNumber: 2,
          firstAired: tvdbId === 300001 ? '2021-01-05' : '2022-04-01',
        },
      ],
    });

    const { entity } = await seedApprovedRequest(90062, [2], 300002);
    await run(entity);

    assert.strictEqual(
      (await storedRequest(entity.id)).numberingTvdbId,
      300001
    );
  });

  it('fails the whole request when only one of two seasons matches', async () => {
    tvShow = fakeShow(90012, [
      { season_number: 1, air_date: '2020-01-05' },
      { season_number: 2, air_date: '2021-01-05' },
    ]);
    const addSeries = stubProviders({
      resolveTvdbId: 184871,
      officialSeasons: [
        { seasonNumber: 1, firstAired: '2020-01-05' },
        { seasonNumber: 2, firstAired: '2019-01-05' },
      ],
    });

    const { entity } = await seedApprovedRequest(90012, [1, 2]);
    await run(entity);

    assert.strictEqual(
      (await storedRequest(entity.id)).status,
      MediaRequestStatus.FAILED
    );
    assert.strictEqual(addSeries.callCount(), 0);
    assert.strictEqual(sendNotification.callCount(), 1);
  });

  it('dispatches a request when only a completed season does not match', async () => {
    tvShow = fakeShow(90019, [
      { season_number: 1, air_date: '2020-01-05' },
      { season_number: 2, air_date: '2021-01-05' },
    ]);
    const addSeries = stubProviders({
      resolveTvdbId: 184871,
      officialSeasons: [
        { seasonNumber: 1, firstAired: '2020-01-05' },
        { seasonNumber: 2, firstAired: '2019-01-05' },
      ],
    });

    const { entity } = await seedApprovedRequest(90019, [1, 2]);
    for (const season of entity.seasons) {
      if (season.seasonNumber === 2) {
        season.status = MediaRequestStatus.COMPLETED;
      }
    }
    await run(entity);

    assert.strictEqual(addSeries.callCount(), 1);
  });

  it('fails the request when a season premiered months apart in the same year', async () => {
    tvShow = fakeShow(90026, [{ season_number: 1, air_date: '2024-07-05' }]);
    const addSeries = stubProviders({
      resolveTvdbId: 184871,
      officialSeasons: [{ seasonNumber: 1, firstAired: '2024-01-10' }],
    });

    const { entity } = await seedApprovedRequest(90026, [1]);
    await run(entity);

    assert.strictEqual(
      (await storedRequest(entity.id)).status,
      MediaRequestStatus.FAILED
    );
    assert.strictEqual(addSeries.callCount(), 0);
  });

  it('dispatches a season whose premieres are one day apart', async () => {
    tvShow = fakeShow(90027, [{ season_number: 1, air_date: '2020-01-05' }]);
    const addSeries = stubProviders({
      resolveTvdbId: 184871,
      officialSeasons: [{ seasonNumber: 1, firstAired: '2020-01-06' }],
    });

    const { entity } = await seedApprovedRequest(90027, [1]);
    await run(entity);

    assert.strictEqual(addSeries.callCount(), 1);
  });

  it('dispatches a request mixing specials with a matching season', async () => {
    tvShow = fakeShow(90014, [
      { season_number: 0, air_date: '2019-12-25' },
      { season_number: 1, air_date: '2020-01-05' },
    ]);
    const addSeries = stubProviders({
      resolveTvdbId: 184871,
      officialSeasons: [{ seasonNumber: 1, firstAired: '2020-01-05' }],
    });

    const { entity } = await seedApprovedRequest(90014, [0, 1]);
    await run(entity);

    assert.strictEqual(addSeries.callCount(), 1);

    const options = addSeries.calls[0].arguments[0] as { seasons: number[] };
    assert.deepStrictEqual(options.seasons.sort(), [0, 1]);
  });

  it('fails the request when the TVDB season lookup throws', async () => {
    tvShow = fakeShow(90016, [{ season_number: 1, air_date: '2020-01-05' }]);
    const addSeries = stubProviders({
      resolveTvdbId: 184871,
      officialSeasons: new Error('connect ECONNREFUSED'),
    });

    const { entity } = await seedApprovedRequest(90016, [1]);
    await run(entity);

    assert.strictEqual(
      (await storedRequest(entity.id)).status,
      MediaRequestStatus.FAILED
    );
    assert.strictEqual(
      (await storedRequest(entity.id)).failureReason,
      MediaRequestFailureReason.SEASON_NUMBERING_UNVERIFIED
    );
    assert.strictEqual(addSeries.callCount(), 0);
    assert.strictEqual(
      sendNotification.calls[0].arguments[2],
      Notification.MEDIA_FAILED
    );
  });

  it('dispatches when TheTVDB confirms the show has no official seasons', async () => {
    tvShow = fakeShow(90018, [{ season_number: 1, air_date: '2020-01-05' }]);
    const addSeries = stubProviders({
      resolveTvdbId: 184871,
      officialSeasons: [],
    });

    const { entity } = await seedApprovedRequest(90018, [1]);
    await run(entity);

    assert.strictEqual(addSeries.callCount(), 1);
    assert.strictEqual(entity.status, MediaRequestStatus.APPROVED);
  });

  it('dispatches a specials-only request when the TVDB season lookup throws', async () => {
    tvShow = fakeShow(90015, [{ season_number: 0, air_date: '2019-12-25' }]);
    const addSeries = stubProviders({
      resolveTvdbId: 184871,
      officialSeasons: new Error('connect ECONNREFUSED'),
    });

    const { entity } = await seedApprovedRequest(90015, [0]);
    await run(entity);

    assert.strictEqual(addSeries.callCount(), 1);
    assert.strictEqual(entity.status, MediaRequestStatus.APPROVED);
  });

  it('dispatches the mapped number for an overridden season', async () => {
    tvShow = fakeShow(90020, [
      { season_number: 8, air_date: '2024-09-24' },
      { season_number: 9, air_date: '2025-09-02' },
    ]);
    const addSeries = stubProviders({
      resolveTvdbId: 184871,
      officialSeasons: [
        { seasonNumber: 9, firstAired: '2025-09-02' },
        { seasonNumber: 15, firstAired: '2024-09-24' },
      ],
    });

    const { entity } = await seedApprovedRequest(90020, [8, 9], undefined, {
      8: 15,
    });
    await run(entity);

    assert.strictEqual(addSeries.callCount(), 1);

    const options = addSeries.calls[0].arguments[0] as { seasons: number[] };
    assert.deepStrictEqual(
      options.seasons.sort((a, b) => a - b),
      [9, 15]
    );
  });

  it('still fails the request when an unmapped season does not match', async () => {
    tvShow = fakeShow(90021, [
      { season_number: 8, air_date: '2024-09-24' },
      { season_number: 9, air_date: '2025-09-02' },
    ]);
    const addSeries = stubProviders({
      resolveTvdbId: 184871,
      officialSeasons: [
        { seasonNumber: 9, firstAired: '2019-09-02' },
        { seasonNumber: 15, firstAired: '2024-09-24' },
      ],
    });

    const { entity } = await seedApprovedRequest(90021, [8, 9], undefined, {
      8: 15,
    });
    await run(entity);

    const stored = await storedRequest(entity.id);
    assert.strictEqual(stored.status, MediaRequestStatus.FAILED);
    assert.strictEqual(
      stored.failureReason,
      MediaRequestFailureReason.SEASON_NUMBERING_MISMATCH
    );
    assert.strictEqual(addSeries.callCount(), 0);
  });

  it('dispatches a fully mapped request when the TVDB season lookup throws', async () => {
    tvShow = fakeShow(90023, [{ season_number: 8, air_date: '2024-09-24' }]);
    const addSeries = stubProviders({
      resolveTvdbId: 184871,
      officialSeasons: new Error('connect ECONNREFUSED'),
    });

    const { entity } = await seedApprovedRequest(90023, [8], undefined, {
      8: 15,
    });
    await run(entity);

    assert.strictEqual(addSeries.callCount(), 1);

    const options = addSeries.calls[0].arguments[0] as { seasons: number[] };
    assert.deepStrictEqual(options.seasons, [15]);
  });

  it('sends a TheTVDB-numbered season unmapped when TheTVDB is the metadata provider', async (t) => {
    useTvdbProvider(t);
    tvShow = fakeShow(90034, [{ season_number: 8, air_date: '2024-09-24' }]);
    const addSeries = stubProviders({ resolveTvdbId: 184871 });

    const { entity } = await seedApprovedRequest(90034, [8], undefined, {
      8: 15,
    });
    await run(entity);

    const options = addSeries.calls[0].arguments[0] as { seasons: number[] };
    assert.deepStrictEqual(options.seasons, [8]);
  });

  it('sends the mapped season for a listing TheTVDB cannot resolve when it is the metadata provider', async (t) => {
    useTvdbProvider(t);
    tvShow = fakeShow(90035, [{ season_number: 8, air_date: '2024-09-24' }]);
    const addSeries = stubProviders({ resolveTvdbId: null });

    const { entity } = await seedApprovedRequest(90035, [8], 184871, {
      8: 15,
    });
    await run(entity);

    const options = addSeries.calls[0].arguments[0] as { seasons: number[] };
    assert.deepStrictEqual(options.seasons, [15]);
  });

  it('sends a TheTVDB-numbered season unmapped under the series TMDB lists', async (t) => {
    useTvdbProvider(t);
    tvShow = fakeShow(
      90036,
      [{ season_number: 8, air_date: '2024-09-24' }],
      184871
    );
    const addSeries = stubProviders({ resolveTvdbId: null });

    const { entity } = await seedApprovedRequest(90036, [8], undefined, {
      8: 15,
    });
    await run(entity);

    const options = addSeries.calls[0].arguments[0] as { seasons: number[] };
    assert.deepStrictEqual(options.seasons, [8]);
  });

  it('does not guard shows TMDB already has a TVDB ID for', async () => {
    tvShow = fakeShow(
      90013,
      [{ season_number: 8, air_date: '2024-09-24' }],
      184871
    );
    const addSeries = stubProviders({
      officialSeasons: [{ seasonNumber: 8, firstAired: '2017-08-01' }],
    });

    const { entity } = await seedApprovedRequest(90013, [8]);
    await run(entity);

    assert.strictEqual(addSeries.callCount(), 1);
    assert.strictEqual(entity.status, MediaRequestStatus.APPROVED);
  });

  it("sends the stored TVDB ID ahead of TMDB's and keeps it", async () => {
    tvShow = fakeShow(
      90028,
      [{ season_number: 1, air_date: '2020-01-05' }],
      184871
    );
    const addSeries = stubProviders({
      officialSeasons: [{ seasonNumber: 1, firstAired: '2020-01-05' }],
    });

    const { entity, media } = await seedApprovedRequest(90028, [1], 184872);
    await run(entity);

    const options = addSeries.calls[0].arguments[0] as { tvdbid: number };
    assert.strictEqual(options.tvdbid, 184872);
    assert.strictEqual((await storedMedia(media.id)).tvdbId, 184872);
  });

  it("checks a stored TVDB ID that is not TMDB's", async () => {
    tvShow = fakeShow(
      90029,
      [{ season_number: 8, air_date: '2024-09-24' }],
      184871
    );
    const addSeries = stubProviders({
      officialSeasons: [{ seasonNumber: 8, firstAired: '2017-08-01' }],
    });

    const { entity } = await seedApprovedRequest(90029, [8], 184872);
    await run(entity);

    assert.strictEqual(
      (await storedRequest(entity.id)).status,
      MediaRequestStatus.FAILED
    );
    assert.strictEqual(addSeries.callCount(), 0);
  });

  it('replaces the stored TVDB ID with an override', async () => {
    tvShow = fakeShow(
      90030,
      [{ season_number: 1, air_date: '2020-01-05' }],
      184871
    );
    const addSeries = stubProviders({
      officialSeasons: [{ seasonNumber: 1, firstAired: '2020-01-05' }],
    });

    const { entity, media } = await seedApprovedRequest(90030, [1], 184872);
    entity.overrideTvdbId = 184873;
    await run(entity);

    const options = addSeries.calls[0].arguments[0] as { tvdbid: number };
    assert.strictEqual(options.tvdbid, 184873);
    assert.strictEqual((await storedMedia(media.id)).tvdbId, 184873);
  });

  it('keeps only the new mapping when an override switches the series', async () => {
    tvShow = fakeShow(90031, [
      { season_number: 1, air_date: '2020-01-05' },
      { season_number: 2, air_date: '2021-01-05' },
    ]);
    stubProviders({});

    const { entity, media } = await seedApprovedRequest(90031, [2], 184871, {
      2: 2,
    });
    media.seasons.push(
      new Season({
        seasonNumber: 1,
        dispatchedSeasonNumber: 11,
        status: MediaStatus.UNKNOWN,
        status4k: MediaStatus.UNKNOWN,
      })
    );
    await getRepository(Media).save(media);
    entity.overrideTvdbId = 184872;
    await run(entity);

    const seasons = await getRepository(Season).find({
      where: { media: { id: media.id } },
      order: { seasonNumber: 'ASC' },
    });
    assert.deepStrictEqual(
      seasons.map((season) => [
        season.seasonNumber,
        season.dispatchedSeasonNumber,
      ]),
      [
        [1, null],
        [2, 2],
      ]
    );
  });
});

describe('MediaRequestSubscriber updateParentStatus, blocklisted title', () => {
  it('keeps a blocklisted title blocklisted when its request fails', async () => {
    const { entity, media } = await seedApprovedRequest(90032, [1]);
    await getRepository(Media).update(media.id, {
      status: MediaStatus.BLOCKLISTED,
    });
    entity.status = MediaRequestStatus.FAILED;

    await new MediaRequestSubscriber().updateParentStatus(
      getRepository(MediaRequest).manager,
      entity
    );

    assert.strictEqual(
      (await storedMedia(media.id)).status,
      MediaStatus.BLOCKLISTED
    );
  });

  it('keeps a blocklisted title blocklisted when its request is approved', async () => {
    const { entity, media } = await seedApprovedRequest(90033, [1]);
    await getRepository(Media).update(media.id, {
      status: MediaStatus.BLOCKLISTED,
    });

    await new MediaRequestSubscriber().updateParentStatus(
      getRepository(MediaRequest).manager,
      entity
    );

    assert.strictEqual(
      (await storedMedia(media.id)).status,
      MediaStatus.BLOCKLISTED
    );
  });
});

describe('MediaRequestSubscriber sendToSonarr, dispatch failure', () => {
  it('records an unreachable Sonarr when the connection is refused', async () => {
    tvShow = fakeShow(90020, [{ season_number: 1, air_date: '2020-01-05' }], 1);
    stubProviders({
      addSeriesError: new Error('Failed to add series', {
        cause: new AxiosError('connect ECONNREFUSED', 'ECONNREFUSED'),
      }),
    });

    const { entity } = await seedApprovedRequest(90020, [1]);
    await run(entity);

    assert.strictEqual(
      (await storedRequest(entity.id)).failureReason,
      MediaRequestFailureReason.SERVICE_UNREACHABLE
    );
  });

  it('records a dispatch failure when TMDB is unreachable', async () => {
    tvShow = new Error('[TMDB] Failed to fetch TV show details', {
      cause: new AxiosError('connect ECONNREFUSED', 'ECONNREFUSED'),
    });
    stubProviders({});

    const { entity } = await seedApprovedRequest(90061, [1]);
    await run(entity);

    assert.strictEqual(
      (await storedRequest(entity.id)).failureReason,
      MediaRequestFailureReason.DISPATCH_FAILED
    );
  });

  it('records a dispatch failure when Sonarr answers with an error', async () => {
    tvShow = fakeShow(90021, [{ season_number: 1, air_date: '2020-01-05' }], 2);
    stubProviders({
      addSeriesError: new Error('Failed to add series', {
        cause: new AxiosError(
          'Request failed with status code 400',
          'ERR_BAD_REQUEST',
          undefined,
          undefined,
          { status: 400 } as AxiosResponse
        ),
      }),
    });

    const { entity } = await seedApprovedRequest(90021, [1]);
    await run(entity);

    assert.strictEqual(
      (await storedRequest(entity.id)).failureReason,
      MediaRequestFailureReason.DISPATCH_FAILED
    );
  });

  it('records a dispatch failure when Sonarr rejects the tag lookup', async () => {
    tvShow = fakeShow(90025, [{ season_number: 1, air_date: '2020-01-05' }], 3);
    stubProviders({});
    getSettings().sonarr[0].tagRequests = true;
    Object.defineProperty(SonarrAPI.prototype, 'getTags', {
      get() {
        return async () => {
          throw new Error('[Sonarr] Failed to retrieve tags', {
            cause: new AxiosError(
              'Request failed with status code 401',
              'ERR_BAD_REQUEST',
              undefined,
              undefined,
              { status: 401 } as AxiosResponse
            ),
          });
        };
      },
      set() {},
      configurable: true,
    });

    try {
      const { entity } = await seedApprovedRequest(90025, [1]);
      await run(entity);

      assert.strictEqual(
        (await storedRequest(entity.id)).failureReason,
        MediaRequestFailureReason.DISPATCH_FAILED
      );
    } finally {
      delete (SonarrAPI.prototype as { getTags?: unknown }).getTags;
    }
  });
});
