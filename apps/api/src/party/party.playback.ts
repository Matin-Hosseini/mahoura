import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export const playLeadMs = 350;
export const maxDurationSeconds = 86400;

export function parseMediaDuration(value: string) {
  const duration = Number(value.trim());
  return Number.isFinite(duration) && duration > 0 && duration <= maxDurationSeconds
    ? duration
    : null;
}

// The input is a generated local path, never a client-supplied filename.
// Invalid legacy containers retain the manager-reported completion fallback.
export async function probeMediaDuration(path: string, type: string) {
  try {
    const { stdout } = await promisify(execFile)(
      'ffprobe',
      [
        '-v',
        'error',
        '-protocol_whitelist',
        'file',
        '-f',
        type === 'video/mp4' ? 'mov' : 'matroska',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        path,
      ],
      { timeout: 15_000, maxBuffer: 16_384, encoding: 'utf8' },
    );
    return parseMediaDuration(stdout);
  } catch {
    return null;
  }
}

export function timelinePosition(
  state: { playing: boolean; position: number; changed_at: Date },
  now: number,
) {
  return (
    state.position + (state.playing ? Math.max(0, now - state.changed_at.getTime()) / 1000 : 0)
  );
}

export function playbackDue(
  state: {
    playing: boolean;
    position: number;
    changed_at: Date;
    video_duration: number | null;
  },
  now: number,
) {
  return (
    state.playing &&
    state.video_duration !== null &&
    now >= state.changed_at.getTime() &&
    timelinePosition(state, now) >= state.video_duration
  );
}
