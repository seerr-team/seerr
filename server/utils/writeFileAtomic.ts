import fs from 'fs/promises';

export const writeFileAtomic = async (
  filePath: string,
  data: string
): Promise<void> => {
  const tmp = `${filePath}.tmp`;
  let mode: number | undefined;
  try {
    mode = (await fs.stat(filePath)).mode & 0o777;
  } catch (e) {
    if (e.code !== 'ENOENT') {
      throw e;
    }
  }
  await fs.rm(tmp, { force: true });
  const handle = await fs.open(tmp, 'wx', mode);
  try {
    if (mode !== undefined) {
      await handle.chmod(mode);
    }
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(tmp, filePath);
};
