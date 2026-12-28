import type { AllSettings } from '@server/interfaces/settings';

const fieldSizes = [60, 60, 24, 31, 12, 7];

const clampJobScheduleSteps = (settings: AllSettings): AllSettings => {
  if (
    Array.isArray(settings.migrations) &&
    settings.migrations.includes('0009_clamp_job_schedule_steps')
  ) {
    return settings;
  }

  for (const job of Object.values<{ schedule?: unknown } | null>(
    settings.jobs ?? {}
  )) {
    if (typeof job?.schedule !== 'string') {
      continue;
    }

    const fields: string[] = job.schedule.trim().split(/\s+/);
    if (fields.length > fieldSizes.length) {
      continue;
    }

    const sizes = fieldSizes.slice(-fields.length);
    job.schedule = fields
      .map((field, i) =>
        field.replace(/\/(\d+)/g, (step, value) =>
          Number(value) > sizes[i] ? `/${sizes[i]}` : step
        )
      )
      .join(' ');
  }

  if (!Array.isArray(settings.migrations)) {
    settings.migrations = [];
  }
  settings.migrations.push('0009_clamp_job_schedule_steps');

  return settings;
};

export default clampJobScheduleSteps;
