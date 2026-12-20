import db from '@server/datasource';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

function statements(file: string) {
  return readFileSync(join(__dirname, '../lib/ombi', file), 'utf8')
    .split(';')
    .filter((s) => s.trim());
}

export async function createOmbiExport() {
  for (const sql of statements('fixtures/ombi.sql')) await db.query(sql);
  const lines: string[] = [];
  for (const sql of statements('export.sql')) {
    for (const row of await db.query(sql))
      lines.push(String(Object.values(row)[0]));
  }
  return lines.join('\n');
}
