import RadarrAPI from '@server/api/servarr/radarr';
import SonarrAPI from '@server/api/servarr/sonarr';
import {
  MediaRequestStatus,
  MediaStatus,
  MediaType,
} from '@server/constants/media';
import { MediaServerType } from '@server/constants/server';
import { getRepository } from '@server/datasource';
import { Blocklist } from '@server/entity/Blocklist';
import type { User } from '@server/entity/User';
import { Watchlist } from '@server/entity/Watchlist';
import type { DownloadingItem } from '@server/lib/downloadtracker';
import downloadTracker from '@server/lib/downloadtracker';
import { Permission } from '@server/lib/permissions';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import { DbAwareColumn, resolveDbType } from '@server/utils/DbColumnHelper';
import { getHostname } from '@server/utils/getHostname';
import {
  AfterLoad,
  Column,
  Entity,
  Index,
  OneToMany,
  OneToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import Issue from './Issue';
import { MediaRequest } from './MediaRequest';
import Season from './Season';

const jsonArrayTransformer = {
  from: <T>(value: string | null): T[] | null => {
    if (value == null) {
      return null;
    }
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  },
  to: <T>(value: T[] | null): string | null =>
    value == null ? null : JSON.stringify(value),
};

/** Where a title lives on one of the additional media servers */
export interface MediaServerItem {
  /** `id` of the server in the settings */
  serverId: string;
  itemId: string;
  is4k: boolean;
}

export interface MediaServerLink {
  serverName: string;
  url: string;
  iOSUrl?: string;
  is4k: boolean;
}

const plexWebUrl = (
  webAppUrl: string | undefined,
  machineId: string | undefined,
  ratingKey: string
): string =>
  `${
    webAppUrl ? webAppUrl : 'https://app.plex.tv/desktop'
  }#!/server/${machineId}/details?key=%2Flibrary%2Fmetadata%2F${ratingKey}`;

const plexAppUrl = (machineId: string | undefined, ratingKey: string): string =>
  `plex://preplay/?metadataKey=%2Flibrary%2Fmetadata%2F${ratingKey}&server=${machineId}`;

const jellyfinWebUrl = (
  type: MediaServerType,
  host: string,
  serverId: string,
  itemId: string
): string =>
  `${host}/web/index.html#!/${
    type === MediaServerType.EMBY ? 'item' : 'details'
  }?id=${itemId}&context=home&serverId=${serverId}`;

@Entity()
@Index(['tmdbId', 'mediaType'])
class Media {
  public static async getRelatedMedia(
    user: User | undefined,
    items: { tmdbId: number; mediaType: string }[],
    { includeActiveRequest = false }: { includeActiveRequest?: boolean } = {}
  ): Promise<Media[]> {
    const mediaRepository = getRepository(Media);

    try {
      if (items.length === 0) {
        return [];
      }

      const finalIds = [...new Set(items.map((i) => i.tmdbId))];

      const media = await mediaRepository
        .createQueryBuilder('media')
        .leftJoinAndSelect(
          'media.watchlists',
          'watchlist',
          'media.id= watchlist.media and watchlist.requestedBy = :userId',
          { userId: user?.id }
        )
        .where(' media.tmdbId in (:...finalIds)', { finalIds })
        .getMany();

      const relatedMedia = media.filter((m) =>
        items.some((i) => i.tmdbId === m.tmdbId && i.mediaType === m.mediaType)
      );

      if (
        includeActiveRequest &&
        getSettings().main.hideRequested &&
        relatedMedia.length > 0
      ) {
        const activeRequestMediaIds = await mediaRepository
          .createQueryBuilder('media')
          .select('media.id', 'id')
          .distinct(true)
          .innerJoin('media.requests', 'request')
          .where('media.id IN (:...mediaIds)', {
            mediaIds: relatedMedia.map((m) => m.id),
          })
          .andWhere('request.status IN (:...statuses)', {
            statuses: [MediaRequestStatus.PENDING, MediaRequestStatus.APPROVED],
          })
          .getRawMany<{ id: number }>();

        const activeIds = new Set(activeRequestMediaIds.map((row) => row.id));

        relatedMedia.forEach((m) => {
          m.hasActiveRequest = activeIds.has(m.id);
        });
      }

      return relatedMedia;
    } catch (e) {
      logger.error(e.message);
      return [];
    }
  }

  public static async getMedia(
    id: number,
    mediaType: MediaType
  ): Promise<Media | undefined> {
    const mediaRepository = getRepository(Media);

    try {
      const media = await mediaRepository.findOne({
        where: { tmdbId: id, mediaType: mediaType },
        relations: { requests: true, issues: true },
      });

      return media ?? undefined;
    } catch (e) {
      logger.error(e.message);
      return undefined;
    }
  }

  @PrimaryGeneratedColumn()
  public id: number;

  @Column({ type: 'varchar' })
  public mediaType: MediaType;

  @Column()
  @Index()
  public tmdbId: number;

  @Column({ unique: true, nullable: true })
  @Index()
  public tvdbId?: number;

  @Column({ nullable: true })
  @Index()
  public imdbId?: string;

  @Column({ type: 'int', default: MediaStatus.UNKNOWN })
  @Index()
  public status: MediaStatus;

  @Column({ type: 'int', default: MediaStatus.UNKNOWN })
  @Index()
  public status4k: MediaStatus;

  @OneToMany(() => MediaRequest, (request) => request.media, {
    cascade: ['insert', 'remove'],
  })
  public requests: MediaRequest[];

  @OneToMany(() => Watchlist, (watchlist) => watchlist.media)
  public watchlists: null | Watchlist[];

  @OneToMany(() => Season, (season) => season.media, {
    cascade: true,
    eager: true,
  })
  public seasons: Season[];

  @OneToMany(() => Issue, (issue) => issue.media, { cascade: true })
  public issues: Issue[];

  @OneToOne(() => Blocklist, (blocklist) => blocklist.media)
  public blocklist: Promise<Blocklist>;

  @DbAwareColumn({ type: 'datetime', default: () => 'CURRENT_TIMESTAMP' })
  public createdAt: Date;

  @UpdateDateColumn({
    type: resolveDbType('datetime'),
    default: () => 'CURRENT_TIMESTAMP',
  })
  public updatedAt: Date;

  /**
   * The `lastSeasonChange` column stores the date and time when the media was added to the library.
   * It needs to be database-aware because SQLite supports `datetime` while PostgreSQL supports `timestamp with timezone (timestampz)`.
   */
  @DbAwareColumn({ type: 'datetime', default: () => 'CURRENT_TIMESTAMP' })
  public lastSeasonChange: Date;

  /**
   * The `mediaAddedAt` column stores the date and time when the media was added to the library.
   * It needs to be database-aware because SQLite supports `datetime` while PostgreSQL supports `timestamp with timezone (timestampz)`.
   * This column is nullable because it can be null when the media is not yet synced to the library.
   */
  @DbAwareColumn({
    type: 'datetime',
    default: () => 'CURRENT_TIMESTAMP',
    nullable: true,
  })
  public mediaAddedAt: Date;

  @Column({ nullable: true, type: 'int' })
  public serviceId?: number | null;

  @Column({ nullable: true, type: 'int' })
  public serviceId4k?: number | null;

  @Column({ nullable: true, type: 'int' })
  public externalServiceId?: number | null;

  @Column({ nullable: true, type: 'int' })
  public externalServiceId4k?: number | null;

  @Column({ nullable: true, type: 'varchar' })
  public externalServiceSlug?: string | null;

  @Column({ nullable: true, type: 'varchar' })
  public externalServiceSlug4k?: string | null;

  @Column({ nullable: true, type: 'varchar' })
  public ratingKey?: string | null;

  @Column({ nullable: true, type: 'varchar' })
  public ratingKey4k?: string | null;

  @Column({
    type: 'text',
    nullable: true,
    transformer: jsonArrayTransformer,
  })
  public plexRatingKeys?: string[] | null;

  @Column({
    type: 'text',
    nullable: true,
    transformer: jsonArrayTransformer,
  })
  public mediaServerItems?: MediaServerItem[] | null;

  @Column({ nullable: true, type: 'varchar' })
  public jellyfinMediaId?: string | null;

  @Column({ nullable: true, type: 'varchar' })
  public jellyfinMediaId4k?: string | null;

  public serviceUrl?: string;
  public serviceUrl4k?: string;
  public hasActiveRequest?: boolean;
  public downloadStatus?: DownloadingItem[] = [];
  public downloadStatus4k?: DownloadingItem[] = [];

  public mediaUrl?: string;
  public mediaUrl4k?: string;

  public mediaServerLinks?: MediaServerLink[];

  public iOSPlexUrl?: string;
  public iOSPlexUrl4k?: string;

  public tautulliUrl?: string;
  public tautulliUrl4k?: string;

  constructor(init?: Partial<Media>) {
    Object.assign(this, init);
  }

  public addPlexRatingKey(ratingKey?: string | null): boolean {
    if (!ratingKey) {
      return false;
    }

    const keys = this.getPlexRatingKeys();
    if (keys.includes(ratingKey)) {
      if (this.plexRatingKeys != null) {
        return false;
      }
      this.plexRatingKeys = keys;
      return true;
    }

    this.plexRatingKeys = [...keys, ratingKey];
    return true;
  }

  public getPlexRatingKeys(): string[] {
    if (this.plexRatingKeys) {
      return this.plexRatingKeys;
    }

    return [
      ...new Set(
        [this.ratingKey, this.ratingKey4k].filter((key): key is string => !!key)
      ),
    ];
  }

  public addMediaServerItem(item: MediaServerItem): boolean {
    const items = this.mediaServerItems ?? [];

    if (
      items.some(
        (existing) =>
          existing.serverId === item.serverId &&
          existing.itemId === item.itemId &&
          existing.is4k === item.is4k
      )
    ) {
      return false;
    }

    this.mediaServerItems = [...items, item];
    return true;
  }

  public resetMediaServerItems(is4k?: boolean): void {
    const remaining = (this.mediaServerItems ?? []).filter(
      (item) => is4k !== undefined && item.is4k !== is4k
    );
    this.mediaServerItems = remaining.length ? remaining : null;
  }

  public resetServiceData(is4k?: boolean): void {
    if (is4k === undefined || !is4k) {
      this.serviceId = null;
      this.externalServiceId = null;
      this.externalServiceSlug = null;
      this.ratingKey = null;
      this.jellyfinMediaId = null;
    }
    if (is4k === undefined || is4k) {
      this.serviceId4k = null;
      this.externalServiceId4k = null;
      this.externalServiceSlug4k = null;
      this.ratingKey4k = null;
      this.jellyfinMediaId4k = null;
    }
    if (is4k === undefined) {
      this.plexRatingKeys = null;
    }
    this.resetMediaServerItems(is4k);
  }

  @AfterLoad()
  public setPlexUrls(): void {
    const { machineId, webAppUrl } = getSettings().plex;
    const { externalUrl: tautulliUrl } = getSettings().tautulli;

    if (getSettings().main.mediaServerType == MediaServerType.PLEX) {
      if (this.ratingKey) {
        this.mediaUrl = plexWebUrl(webAppUrl, machineId, this.ratingKey);
        this.iOSPlexUrl = plexAppUrl(machineId, this.ratingKey);

        if (tautulliUrl) {
          this.tautulliUrl = `${tautulliUrl}/info?rating_key=${this.ratingKey}`;
        }
      }

      if (this.ratingKey4k) {
        this.mediaUrl4k = plexWebUrl(webAppUrl, machineId, this.ratingKey4k);
        this.iOSPlexUrl4k = plexAppUrl(machineId, this.ratingKey4k);

        if (tautulliUrl) {
          this.tautulliUrl4k = `${tautulliUrl}/info?rating_key=${this.ratingKey4k}`;
        }
      }
    } else {
      const { mediaServerType } = getSettings().main;
      const { serverId, externalHostname } = getSettings().jellyfin;
      const jellyfinHost =
        externalHostname && externalHostname.length > 0
          ? externalHostname
          : getHostname();

      if (this.jellyfinMediaId) {
        this.mediaUrl = jellyfinWebUrl(
          mediaServerType,
          jellyfinHost,
          serverId,
          this.jellyfinMediaId
        );
      }
      if (this.jellyfinMediaId4k) {
        this.mediaUrl4k = jellyfinWebUrl(
          mediaServerType,
          jellyfinHost,
          serverId,
          this.jellyfinMediaId4k
        );
      }
    }
  }

  @AfterLoad()
  public setMediaServerLinks(): void {
    if (!this.mediaServerItems?.length) {
      return;
    }

    this.mediaServerLinks = getSettings().mediaServers.flatMap((server) =>
      [false, true].flatMap((is4k) => {
        // The most recently found item wins, like the primary server's rating key
        const item = this.mediaServerItems?.findLast(
          ({ serverId, is4k: itemIs4k }) =>
            serverId === server.id && itemIs4k === is4k
        );

        if (!item) {
          return [];
        }

        return server.type === MediaServerType.PLEX
          ? {
              serverName: server.name,
              url: plexWebUrl(server.externalUrl, server.serverId, item.itemId),
              iOSUrl: plexAppUrl(server.serverId, item.itemId),
              is4k,
            }
          : {
              serverName: server.name,
              url: jellyfinWebUrl(
                server.type,
                server.externalUrl || getHostname(server),
                server.serverId,
                item.itemId
              ),
              is4k,
            };
      })
    );
  }

  @AfterLoad()
  public setServiceUrl(): void {
    if (this.mediaType === MediaType.MOVIE) {
      if (this.serviceId !== null && this.externalServiceSlug !== null) {
        const settings = getSettings();
        const server = settings.radarr.find(
          (radarr) => radarr.id === this.serviceId
        );

        if (server) {
          this.serviceUrl = server.externalUrl
            ? `${server.externalUrl}/movie/${this.externalServiceSlug}`
            : RadarrAPI.buildUrl(server, `/movie/${this.externalServiceSlug}`);
        }
      }

      if (this.serviceId4k !== null && this.externalServiceSlug4k !== null) {
        const settings = getSettings();
        const server = settings.radarr.find(
          (radarr) => radarr.id === this.serviceId4k
        );

        if (server) {
          this.serviceUrl4k = server.externalUrl
            ? `${server.externalUrl}/movie/${this.externalServiceSlug4k}`
            : RadarrAPI.buildUrl(
                server,
                `/movie/${this.externalServiceSlug4k}`
              );
        }
      }
    }

    if (this.mediaType === MediaType.TV) {
      if (this.serviceId !== null && this.externalServiceSlug !== null) {
        const settings = getSettings();
        const server = settings.sonarr.find(
          (sonarr) => sonarr.id === this.serviceId
        );

        if (server) {
          this.serviceUrl = server.externalUrl
            ? `${server.externalUrl}/series/${this.externalServiceSlug}`
            : SonarrAPI.buildUrl(server, `/series/${this.externalServiceSlug}`);
        }
      }

      if (this.serviceId4k !== null && this.externalServiceSlug4k !== null) {
        const settings = getSettings();
        const server = settings.sonarr.find(
          (sonarr) => sonarr.id === this.serviceId4k
        );

        if (server) {
          this.serviceUrl4k = server.externalUrl
            ? `${server.externalUrl}/series/${this.externalServiceSlug4k}`
            : SonarrAPI.buildUrl(
                server,
                `/series/${this.externalServiceSlug4k}`
              );
        }
      }
    }
  }

  @AfterLoad()
  public getDownloadingItem(): void {
    if (this.mediaType === MediaType.MOVIE) {
      if (
        this.externalServiceId !== undefined &&
        this.externalServiceId !== null &&
        this.serviceId !== undefined &&
        this.serviceId !== null
      ) {
        this.downloadStatus = downloadTracker.getMovieProgress(
          this.serviceId,
          this.externalServiceId
        );
      }

      if (
        this.externalServiceId4k !== undefined &&
        this.externalServiceId4k !== null &&
        this.serviceId4k !== undefined &&
        this.serviceId4k !== null
      ) {
        this.downloadStatus4k = downloadTracker.getMovieProgress(
          this.serviceId4k,
          this.externalServiceId4k
        );
      }
    }

    if (this.mediaType === MediaType.TV) {
      if (
        this.externalServiceId !== undefined &&
        this.externalServiceId !== null &&
        this.serviceId !== undefined &&
        this.serviceId !== null
      ) {
        this.downloadStatus = downloadTracker.getSeriesProgress(
          this.serviceId,
          this.externalServiceId
        );
      }

      if (
        this.externalServiceId4k !== undefined &&
        this.externalServiceId4k !== null &&
        this.serviceId4k !== undefined &&
        this.serviceId4k !== null
      ) {
        this.downloadStatus4k = downloadTracker.getSeriesProgress(
          this.serviceId4k,
          this.externalServiceId4k
        );
      }
    }
  }

  public filter(user?: User): Media {
    const canViewIssues =
      user?.hasPermission(
        [
          Permission.MANAGE_ISSUES,
          Permission.VIEW_ISSUES,
          Permission.CREATE_ISSUES,
        ],
        { type: 'or' }
      ) ?? false;

    return {
      ...this,
      requests: (this.requests ?? []).map((request) => ({
        ...request,
        requestedBy: request.requestedBy?.filter(),
        modifiedBy: request.modifiedBy?.filter(),
      })),
      // the detail pages call issues.filter() without a null check
      issues: canViewIssues
        ? (this.issues ?? []).map(
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            ({ comments, problemSeason, problemEpisode, ...issue }) => ({
              ...issue,
              createdBy: issue.createdBy?.filter(),
              modifiedBy: issue.modifiedBy?.filter(),
            })
          )
        : [],
    } as Media;
  }
}

export default Media;
