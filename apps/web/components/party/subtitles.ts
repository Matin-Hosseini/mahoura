export type SubtitleCue = { start: number; end: number; text: string };
export type SubtitleTrack = { name: string; cues: SubtitleCue[] };
export const maxSubtitleBytes = 2 * 1024 * 1024;
export const maxSubtitleTracks = 4;
export type LocalSubtitleTrack = SubtitleTrack & { id: number; delay: number };

export function boundedSubtitleDelay(value: number) {
  return Number.isFinite(value) ? Math.min(30, Math.max(-30, Math.round(value * 10) / 10)) : 0;
}

function timestamp(value: string) {
  const match = /^(?:(\d{1,4}):)?([0-5]\d):([0-5]\d)[.,](\d{3})$/.exec(value);
  if (!match) return NaN;
  return (
    Number(match[1] ?? 0) * 3600 +
    Number(match[2]) * 60 +
    Number(match[3]) +
    Number(match[4]) / 1000
  );
}

// Treat subtitles as text, never as HTML. Basic SRT/VTT formatting is intentionally omitted.
function plainText(value: string) {
  return value
    .replace(/<\/?(?:b|i|u|s|font|c|v|lang|ruby|rt)(?:[.\s][^>\n]*)?>/gi, '')
    .replace(/&(amp|lt|gt|nbsp|lrm|rlm);/g, (entity) => {
      switch (entity) {
        case '&amp;':
          return '&';
        case '&lt;':
          return '<';
        case '&gt;':
          return '>';
        case '&nbsp;':
          return '\u00a0';
        case '&lrm;':
          return '\u200e';
        case '&rlm;':
          return '\u200f';
        default:
          return entity;
      }
    });
}

export function parseSubtitles(input: string): SubtitleCue[] {
  const normalized = input
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim();
  const cues: SubtitleCue[] = [];
  for (const block of normalized.split(/\n[\t ]*\n+/)) {
    const lines = block.split('\n');
    if (/^(?:WEBVTT|NOTE|STYLE|REGION)(?:\s|$)/.test(lines[0] ?? '')) continue;
    const index = lines.findIndex((line) => line.includes('-->'));
    if (index < 0 || index > 1) continue;
    const timing = /^\s*(\S+)\s+-->\s+(\S+)(?:\s+.*)?$/.exec(lines[index] ?? '');
    if (!timing) continue;
    const start = timestamp(timing[1] ?? '');
    const end = timestamp(timing[2] ?? '');
    const text = plainText(lines.slice(index + 1).join('\n')).trim();
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || !text) continue;
    cues.push({ start, end, text });
    if (cues.length > 10000) throw new Error('Subtitle files may contain at most 10,000 cues.');
  }
  if (!cues.length) throw new Error('No valid subtitle cues found. Choose an SRT or WebVTT file.');
  return cues.sort((a, b) => a.start - b.start);
}

export function activeSubtitles(cues: readonly SubtitleCue[], position: number, delay: number) {
  const time = position - delay;
  const active: string[] = [];
  for (const cue of cues) {
    if (cue.start > time) break;
    if (time < cue.end) active.push(cue.text);
  }
  return active.join('\n');
}

export async function readSubtitles(file: File): Promise<SubtitleTrack> {
  if (!/\.(srt|vtt)$/i.test(file.name)) throw new Error('Choose an SRT or WebVTT subtitle file.');
  if (file.size > maxSubtitleBytes) throw new Error('Subtitle files must be 2 MiB or smaller.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const encoding =
    bytes[0] === 255 && bytes[1] === 254
      ? 'utf-16le'
      : bytes[0] === 254 && bytes[1] === 255
        ? 'utf-16be'
        : 'utf-8';
  let content: string;
  try {
    content = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw new Error('Save the subtitle file as UTF-8 (or UTF-16 with BOM) and try again.');
  }
  return { name: file.name, cues: parseSubtitles(content) };
}
