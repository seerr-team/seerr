import { ImportError } from '@server/lib/ombi/source';
import logger from '@server/logger';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

async function main() {
  const {
    values: { source, map, apply },
  } = parseArgs({
    options: {
      source: { type: 'string' },
      map: { type: 'string' },
      apply: { type: 'string' },
    },
  });
  if (!source)
    throw new ImportError(
      'Usage: node dist/scripts/ombi --source export.jsonl [--map mapping.json] [--apply reviewed-digest]'
    );
  if (
    process.env.NODE_ENV === 'test' ||
    !['sqlite', 'postgres', undefined].includes(process.env.DB_TYPE)
  )
    throw new ImportError(
      'Use a configured SQLite or PostgreSQL Seerr database.'
    );
  const input = readFileSync(source, 'utf8');
  const mapping = map ? JSON.parse(readFileSync(map, 'utf8')) : {};
  // Loading the data source logs the build tag in packaged releases.
  // Keep stdout reserved for the JSON report.
  logger.silent = true;
  const { runImport } = await import('@server/lib/ombi/database');
  const report = await runImport(input, mapping, apply);
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
}

main().catch((error) => {
  process.stderr.write(
    (error instanceof ImportError
      ? error.message
      : 'Import failed. Check arguments, input files, Seerr schema, database permissions and connectivity.') +
      '\n'
  );
  process.exitCode = 1;
});
