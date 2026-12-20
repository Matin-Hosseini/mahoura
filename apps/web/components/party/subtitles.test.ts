import { describe, expect, it } from 'vitest';
import {
  activeSubtitles,
  boundedSubtitleDelay,
  maxSubtitleBytes,
  parseSubtitles,
  readSubtitles,
} from './subtitles';

describe('local subtitles', () => {
  it('rounds fine delay to tenths of a second and clamps unsafe values', () => {
    expect(boundedSubtitleDelay(0.13)).toBe(0.1);
    expect(boundedSubtitleDelay(-0.74)).toBe(-0.7);
    expect(boundedSubtitleDelay(40)).toBe(30);
    expect(boundedSubtitleDelay(-40)).toBe(-30);
    expect(boundedSubtitleDelay(NaN)).toBe(0);
  });
  it('parses Persian and English SRT with BOM, CRLF and overlapping cues', () => {
    const cues = parseSubtitles(
      '\uFEFF2\r\n00:00:02,000 --> 00:00:04,000\r\nسلام\r\n\r\n1\r\n00:00:01,000 --> 00:00:03,000\r\n<i>Hello</i>\r\n',
    );
    expect(activeSubtitles(cues, 2.5, 0)).toBe('Hello\nسلام');
    expect(activeSubtitles(cues, 3, 0)).toBe('سلام');
    expect(activeSubtitles(cues, 4, 0)).toBe('');
  });
  it('supports WebVTT identifiers, metadata, short timestamps and offsets', () => {
    const cues = parseSubtitles(
      'WEBVTT\n\nNOTE ignore this\n\ncue-one\n00:01.000 --> 00:03.000 align:center\nA &amp; B\n\nSTYLE\n::cue { color: red }',
    );
    expect(activeSubtitles(cues, 1, 0.5)).toBe('');
    expect(activeSubtitles(cues, 1.5, 0.5)).toBe('A & B');
    expect(activeSubtitles(cues, 0.5, -0.5)).toBe('A & B');
  });
  it('ignores malformed cues and never interprets subtitle markup as HTML', () => {
    expect(() => parseSubtitles('1\n00:00:05,000 --> 00:00:01,000\nInvalid')).toThrow(
      'No valid subtitle cues',
    );
    const cues = parseSubtitles('1\n00:00:00,000 --> 00:00:01,000\n<img src=x onerror=alert(1)>');
    expect(cues[0]?.text).toBe('<img src=x onerror=alert(1)>');
  });
  it('rejects unsupported and oversized files before reading', async () => {
    await expect(readSubtitles(new File(['hi'], 'bad.txt'))).rejects.toThrow('SRT or WebVTT');
    await expect(
      readSubtitles(new File([new Uint8Array(maxSubtitleBytes + 1)], 'big.srt')),
    ).rejects.toThrow('2 MiB');
  });
});
