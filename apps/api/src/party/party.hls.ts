import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

export type HlsStatus = 'idle' | 'queued' | 'processing' | 'ready' | 'failed';

const maxDuration = 2 * 60 * 60;
const maxOutput = 3 * 1024 ** 3;
const maxStorage = 8 * 1024 ** 3;
const renditions = [
  {
    name: 'low',
    size: '640:360',
    bitrate: '600k',
    maxrate: '660k',
    buffer: '1200k',
    bandwidth: 900000,
  },
  {
    name: 'high',
    size: '1280:720',
    bitrate: '1800k',
    maxrate: '1980k',
    buffer: '3600k',
    bandwidth: 2500000,
  },
] as const;
const probe = promisify(execFile);

export function hlsAsset(asset: string) {
  if (asset !== asset.trim()) return undefined;
  if (/^(master|low|high)\.m3u8$/.test(asset)) return 'application/vnd.apple.mpegurl';
  if (/^(low|high)-[0-9]{5}\.ts$/.test(asset)) return 'video/mp2t';
  return undefined;
}

export function hlsMasterPlaylist() {
  return (
    '#EXTM3U\n#EXT-X-VERSION:3\n' +
    renditions
      .map((item) => `#EXT-X-STREAM-INF:BANDWIDTH=${item.bandwidth}\n${item.name}.m3u8\n`)
      .join('')
  );
}

export function supportedHlsDuration(value: string) {
  const duration = Number(value.trim());
  return Number.isFinite(duration) && duration > 0 && duration <= maxDuration;
}

async function folderBytes(directory: string) {
  let total = 0;
  for (const file of await readdir(directory, { withFileTypes: true })) {
    if (!file.isFile()) continue;
    // FFmpeg renames temporary files after writing each segment.
    const info = await stat(resolve(directory, file.name)).catch((error: unknown) => {
      if (typeof error === 'object' && error && 'code' in error && error.code === 'ENOENT')
        return undefined;
      throw error;
    });
    total += info?.size ?? 0;
  }
  return total;
}

// Invoked only by the worker holding the database advisory lock.
async function reserveStorage(directory: string) {
  let total = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (/^hls-[0-9a-f-]{36}-\d+\.partial$/.test(entry.name)) {
      await rm(resolve(directory, entry.name), { recursive: true, force: true });
    } else if (/^hls-[0-9a-f-]{36}-\d+$/.test(entry.name)) {
      total += await folderBytes(resolve(directory, entry.name)).catch((error: unknown) => {
        if (typeof error === 'object' && error && 'code' in error && error.code === 'ENOENT')
          return 0;
        throw error;
      });
    }
  }
  return total + maxOutput <= maxStorage;
}

export function startHlsPreparation(
  directory: string,
  staging: string,
  input: string,
  format: 'mov' | 'matroska',
) {
  let stopped = false;
  let child: ChildProcess | undefined;
  const stop = () => {
    stopped = true;
    child?.kill('SIGKILL');
  };
  const result = (async () => {
    if (!(await reserveStorage(directory)) || stopped) return false;
    const { stdout } = await probe(
      'ffprobe',
      [
        '-v',
        'error',
        '-protocol_whitelist',
        'file',
        '-f',
        format,
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        input,
      ],
      { timeout: 15000, maxBuffer: 16384, encoding: 'utf8' },
    );
    if (!supportedHlsDuration(stdout) || stopped) return false;
    await mkdir(staging, { recursive: true, mode: 0o700 });
    const deadline = setTimeout(stop, 90 * 60_000);
    deadline.unref();
    let checking = false;
    const monitor = setInterval(() => {
      if (checking || stopped) return;
      checking = true;
      void folderBytes(staging)
        .then((bytes) => {
          if (bytes > maxOutput) stop();
        })
        .catch(stop)
        .finally(() => {
          checking = false;
        });
    }, 2000);
    monitor.unref();
    try {
      for (const item of renditions) {
        if (stopped) return false;
        child = spawn(
          'ffmpeg',
          [
            '-nostdin',
            '-hide_banner',
            '-loglevel',
            'error',
            '-xerror',
            '-y',
            '-protocol_whitelist',
            'file',
            '-threads',
            '2',
            '-f',
            format,
            '-i',
            input,
            '-map',
            '0:V:0',
            '-map',
            '0:a:0?',
            '-filter_threads',
            '1',
            '-vf',
            `scale=${item.size}:force_original_aspect_ratio=decrease:force_divisible_by=2`,
            '-c:v',
            'libx264',
            '-threads',
            '2',
            '-preset',
            'veryfast',
            '-pix_fmt',
            'yuv420p',
            '-r',
            '30',
            '-g',
            '120',
            '-keyint_min',
            '120',
            '-sc_threshold',
            '0',
            '-b:v',
            item.bitrate,
            '-maxrate',
            item.maxrate,
            '-bufsize',
            item.buffer,
            '-c:a',
            'aac',
            '-ac',
            '2',
            '-b:a',
            '96k',
            '-f',
            'hls',
            '-hls_time',
            '4',
            '-hls_playlist_type',
            'vod',
            '-hls_flags',
            'independent_segments+temp_file',
            '-hls_segment_filename',
            resolve(staging, `${item.name}-%05d.ts`),
            resolve(staging, `${item.name}.m3u8`),
          ],
          { stdio: 'ignore' },
        );
        const encoder = child;
        const success = await new Promise<boolean>((complete) => {
          let failed = false;
          encoder.once('error', () => {
            failed = true;
          });
          encoder.once('close', (code) => complete(!failed && code === 0));
        });
        child = undefined;
        if (!success || stopped || (await folderBytes(staging)) > maxOutput) return false;
        const playlist = await readFile(resolve(staging, `${item.name}.m3u8`), 'utf8');
        if (!playlist.includes('#EXT-X-ENDLIST') || !playlist.includes('#EXTINF:')) return false;
        const segments = playlist.split('\n').filter((line) => line && !line.startsWith('#'));
        if (!segments.length) return false;
        for (const segment of segments) {
          if (!hlsAsset(segment) || !segment.startsWith(`${item.name}-`)) return false;
          if (!(await stat(resolve(staging, segment))).size) return false;
        }
      }
      if (stopped) return false;
      await writeFile(resolve(staging, 'master.m3u8'), hlsMasterPlaylist(), 'utf8');
      return !stopped && (await folderBytes(staging)) <= maxOutput;
    } finally {
      clearTimeout(deadline);
      clearInterval(monitor);
    }
  })();
  return { result, stop };
}
