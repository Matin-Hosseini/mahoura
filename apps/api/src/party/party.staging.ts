import { lstat, readdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const mkv = new RegExp(`^${uuid}(?:\\.\\d+)?\\.mp4\\.${uuid}\\.partial$`, 'i');
const hls = new RegExp(`^hls-${uuid}-\\d+\\.partial$`, 'i');

export function isEncoderStaging(name: string) {
  return mkv.test(name) || hls.test(name) || /^input-[a-zA-Z0-9]{6}$/.test(name);
}

// Caller must hold all encoder and duration advisory locks. Never touch
// active upload files, published media, arbitrary folders or symlinks.
export async function removeStaleEncoderStaging(directory: string, now = Date.now()) {
  const cutoff = now - 24 * 60 * 60_000;
  let removed = 0;
  for (const name of await readdir(directory)) {
    if (!isEncoderStaging(name)) continue;
    const target = resolve(directory, name);
    const info = await lstat(target);
    if (info.isSymbolicLink() || info.mtimeMs >= cutoff) continue;
    if (!info.isFile() && !info.isDirectory()) continue;
    await rm(target, { force: true, recursive: info.isDirectory() });
    removed++;
    if (removed >= 100) break;
  }
  return removed;
}
