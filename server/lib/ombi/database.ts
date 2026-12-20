import dataSource from '@server/datasource';
import { OPEN_READONLY, OPEN_READWRITE } from 'sqlite3';
import { DataSource } from 'typeorm';
import { importHistory } from './import';
import { ImportError } from './source';

// SQLite shares one connection across all requests on a DataSource. An
// independent connection keeps unrelated writes out of our transaction.
export async function runImport(
  input: string,
  mapping: unknown,
  apply?: string,
  origin?: string
) {
  const options = dataSource.options;
  if (options.type !== 'sqlite' && options.type !== 'postgres')
    throw new ImportError('Unsupported Seerr database.');
  const db = new DataSource({
    ...options,
    synchronize: false,
    dropSchema: false,
    migrationsRun: false,
    migrations: [],
    subscribers: [],
    logging: false,
    ...(options.type === 'sqlite'
      ? {
          flags: apply === undefined ? OPEN_READONLY : OPEN_READWRITE,
          enableWAL: false,
        }
      : { installExtensions: false }),
  });
  await db.initialize();
  try {
    return await importHistory(db, input, mapping, apply, origin);
  } finally {
    await db.destroy();
  }
}
