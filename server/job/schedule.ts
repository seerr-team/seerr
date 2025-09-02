import { MediaServerType } from '@server/constants/server';
import blocklistedTagsProcessor from '@server/job/blocklistedTagsProcessor';
import availabilitySync from '@server/lib/availabilitySync';
import downloadTracker from '@server/lib/downloadtracker';
import ImageProxy from '@server/lib/imageproxy';
import refreshToken from '@server/lib/refreshToken';
import {
  jellyfinFullScanner,
  jellyfinRecentScanner,
} from '@server/lib/scanners/jellyfin';
import { jellyfinPlaybackReportingFullScanner } from '@server/lib/scanners/jellyfin/playbackReporting';
import { plexFullScanner, plexRecentScanner } from '@server/lib/scanners/plex';
import { radarrScanner } from '@server/lib/scanners/radarr';
import { sonarrScanner } from '@server/lib/scanners/sonarr';
import type { JobId } from '@server/lib/settings';
import Settings, { getSettings } from '@server/lib/settings';
import watchlistSync from '@server/lib/watchlistsync';
import logger from '@server/logger';
import type { CronOptions } from 'croner';
import { Cron } from 'croner';

interface ScheduledJob {
  id: JobId;
  job: Cron;
  name: string;
  type: 'process' | 'command';
  interval: 'seconds' | 'minutes' | 'hours' | 'days' | 'fixed';
  cronSchedule: string;
  run: () => void;
  running?: () => boolean;
  cancelFn?: () => void;
}

export const scheduledJobs: ScheduledJob[] = [];

const cronOptions: CronOptions = {
  sloppyRanges: true,
  catch: (e, job) => {
    logger.error('Scheduled job failed', {
      label: 'Jobs',
      jobName: scheduledJobs.find((scheduledJob) => scheduledJob.job === job)
        ?.name,
      errorMessage: e instanceof Error ? e.message : String(e),
    });
  },
};

export const scheduleJob = (schedule: string, run: () => void): Cron => {
  const job = new Cron(schedule, cronOptions, run);

  if (!job.nextRun()) {
    job.stop();
    throw new Error('Job schedule never runs');
  }

  return job;
};

const addJob = (scheduledJob: Omit<ScheduledJob, 'job' | 'cronSchedule'>) => {
  let cronSchedule = getSettings().jobs[scheduledJob.id].schedule;
  let job: Cron;

  try {
    job = scheduleJob(cronSchedule, scheduledJob.run);
  } catch (e) {
    logger.error('Invalid job schedule, using default', {
      label: 'Jobs',
      jobName: scheduledJob.name,
      schedule: cronSchedule,
      errorMessage: e.message,
    });
    cronSchedule = new Settings().jobs[scheduledJob.id].schedule;
    job = scheduleJob(cronSchedule, scheduledJob.run);
  }

  scheduledJobs.push({ ...scheduledJob, job, cronSchedule });
};

export const startJobs = (): void => {
  // Reruns once a media server is set after boot
  scheduledJobs.forEach((scheduledJob) => scheduledJob.job.stop());
  scheduledJobs.length = 0;

  const mediaServerType = getSettings().main.mediaServerType;

  if (mediaServerType === MediaServerType.PLEX) {
    // Run recently added plex scan every 5 minutes
    addJob({
      id: 'plex-recently-added-scan',
      name: 'Plex Recently Added Scan',
      type: 'process',
      interval: 'minutes',
      run: () => {
        logger.info('Starting scheduled job: Plex Recently Added Scan', {
          label: 'Jobs',
        });
        plexRecentScanner.run();
      },
      running: () => plexRecentScanner.status().running,
      cancelFn: () => plexRecentScanner.cancel(),
    });

    // Run full plex scan every 24 hours
    addJob({
      id: 'plex-full-scan',
      name: 'Plex Full Library Scan',
      type: 'process',
      interval: 'hours',
      run: () => {
        logger.info('Starting scheduled job: Plex Full Library Scan', {
          label: 'Jobs',
        });
        plexFullScanner.run();
      },
      running: () => plexFullScanner.status().running,
      cancelFn: () => plexFullScanner.cancel(),
    });

    addJob({
      id: 'plex-refresh-token',
      name: 'Plex Refresh Token',
      type: 'process',
      interval: 'fixed',
      run: () => {
        logger.info('Starting scheduled job: Plex Refresh Token', {
          label: 'Jobs',
        });
        refreshToken.run();
      },
    });

    // Watchlist Sync
    addJob({
      id: 'plex-watchlist-sync',
      name: 'Plex Watchlist Sync',
      type: 'process',
      interval: 'minutes',
      run: () => {
        logger.info('Starting scheduled job: Plex Watchlist Sync', {
          label: 'Jobs',
        });
        watchlistSync.syncWatchlist().catch((e) => {
          logger.error('Failed to sync watchlists', {
            label: 'Plex Watchlist Sync',
            errorMessage: e.message,
          });
        });
      },
    });
  } else if (
    mediaServerType === MediaServerType.JELLYFIN ||
    mediaServerType === MediaServerType.EMBY
  ) {
    // Run recently added jellyfin sync every 5 minutes
    addJob({
      id: 'jellyfin-recently-added-scan',
      name: 'Jellyfin Recently Added Scan',
      type: 'process',
      interval: 'minutes',
      run: () => {
        logger.info('Starting scheduled job: Jellyfin Recently Added Scan', {
          label: 'Jobs',
        });
        jellyfinRecentScanner.run();
      },
      running: () => jellyfinRecentScanner.status().running,
      cancelFn: () => jellyfinRecentScanner.cancel(),
    });

    // Run full jellyfin sync every 24 hours
    addJob({
      id: 'jellyfin-full-scan',
      name: 'Jellyfin Full Library Scan',
      type: 'process',
      interval: 'hours',
      run: () => {
        logger.info('Starting scheduled job: Jellyfin Full Scan', {
          label: 'Jobs',
        });
        jellyfinFullScanner.run();
      },
      running: () => jellyfinFullScanner.status().running,
      cancelFn: () => jellyfinFullScanner.cancel(),
    });

    // Run full jellyfin playback reporting sync every 24 hours
    scheduledJobs.push({
      id: 'jellyfin-playback-reporting-full-scan',
      name: 'Jellyfin Playback Reporting Full Scan',
      type: 'process',
      interval: 'hours',
      cronSchedule: jobs['jellyfin-playback-reporting-full-scan'].schedule,
      job: schedule.scheduleJob(
        jobs['jellyfin-playback-reporting-full-scan'].schedule,
        () => {
          logger.info(
            'Starting scheduled job: Jellyfin Playback Reporting Full Scan',
            {
              label: 'Jobs',
            }
          );
          jellyfinPlaybackReportingFullScanner.run();
        }
      ),
      running: () => jellyfinPlaybackReportingFullScanner.status().running,
      cancelFn: () => jellyfinPlaybackReportingFullScanner.cancel(),
    });
  }

  // Run full radarr scan every 24 hours
  addJob({
    id: 'radarr-scan',
    name: 'Radarr Scan',
    type: 'process',
    interval: 'hours',
    run: () => {
      logger.info('Starting scheduled job: Radarr Scan', { label: 'Jobs' });
      radarrScanner.run();
    },
    running: () => radarrScanner.status().running,
    cancelFn: () => radarrScanner.cancel(),
  });

  // Run full sonarr scan every 24 hours
  addJob({
    id: 'sonarr-scan',
    name: 'Sonarr Scan',
    type: 'process',
    interval: 'hours',
    run: () => {
      logger.info('Starting scheduled job: Sonarr Scan', { label: 'Jobs' });
      sonarrScanner.run();
    },
    running: () => sonarrScanner.status().running,
    cancelFn: () => sonarrScanner.cancel(),
  });

  // Checks if media is still available in plex/sonarr/radarr libs
  addJob({
    id: 'availability-sync',
    name: 'Media Availability Sync',
    type: 'process',
    interval: 'hours',
    run: () => {
      logger.info('Starting scheduled job: Media Availability Sync', {
        label: 'Jobs',
      });
      availabilitySync.run();
    },
    running: () => availabilitySync.running,
    cancelFn: () => availabilitySync.cancel(),
  });

  // Run download sync every minute
  addJob({
    id: 'download-sync',
    name: 'Download Sync',
    type: 'command',
    interval: 'seconds',
    run: () => {
      logger.debug('Starting scheduled job: Download Sync', {
        label: 'Jobs',
      });
      downloadTracker.updateDownloads();
    },
  });

  // Reset download sync everyday at 01:00 am
  addJob({
    id: 'download-sync-reset',
    name: 'Download Sync Reset',
    type: 'command',
    interval: 'hours',
    run: () => {
      logger.info('Starting scheduled job: Download Sync Reset', {
        label: 'Jobs',
      });
      downloadTracker.resetDownloadTracker();
    },
  });

  // Run image cache cleanup every 24 hours
  addJob({
    id: 'image-cache-cleanup',
    name: 'Image Cache Cleanup',
    type: 'process',
    interval: 'hours',
    run: () => {
      logger.info('Starting scheduled job: Image Cache Cleanup', {
        label: 'Jobs',
      });
      // Clean TMDB image cache
      ImageProxy.clearCache('tmdb');
      ImageProxy.clearCache('tvdb');

      // Clean users avatar image cache
      ImageProxy.clearCache('avatar');
    },
  });

  addJob({
    id: 'process-blocklisted-tags',
    name: 'Process Blocklisted Tags',
    type: 'process',
    interval: 'days',
    run: () => {
      logger.info('Starting scheduled job: Process Blocklisted Tags', {
        label: 'Jobs',
      });
      blocklistedTagsProcessor.run();
    },
    running: () => blocklistedTagsProcessor.status().running,
    cancelFn: () => blocklistedTagsProcessor.cancel(),
  });

  logger.info('Scheduled jobs loaded', { label: 'Jobs' });
};
