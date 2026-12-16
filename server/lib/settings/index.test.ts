import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import type SettingsClass from '@server/lib/settings';

let Settings: typeof SettingsClass;
let configDirectory: string;

before(async () => {
  configDirectory = await mkdtemp(join(tmpdir(), 'seerr-settings-'));
  // The settings path is resolved when the module loads
  process.env.CONFIG_DIRECTORY = configDirectory;
  Settings = (await import('@server/lib/settings')).default;
});

after(async () => {
  await rm(configDirectory, { recursive: true, force: true });
});

describe('Settings.load', () => {
  it('does not overwrite an empty settings.json', async () => {
    const settingsPath = join(configDirectory, 'settings.json');
    await writeFile(settingsPath, '');

    await assert.rejects(new Settings().load());
    assert.strictEqual(await readFile(settingsPath, 'utf-8'), '');
  });
});
