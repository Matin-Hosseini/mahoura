import type { Request, Response } from 'express';
import { pipeline } from 'node:stream/promises';
import type { PartyAsset } from './party.storage';

type ByteRange = { start: number; end: number } | 'unsatisfiable' | undefined;

export function mediaRange(header: string | undefined, size: number): ByteRange {
  if (!header) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  // Multiple and unrecognized ranges are served as a complete representation.
  if (!match || (!match[1] && !match[2])) return undefined;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (
    !size ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start >= size ||
    end < start
  )
    return 'unsatisfiable';
  return { start, end };
}

export async function sendPartyAsset(media: PartyAsset, req: Request, res: Response) {
  const headers = {
    'Content-Type': media.type,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
  };
  if (!media.object) {
    res.set(headers);
    res.sendFile(
      media.path,
      { cacheControl: false, lastModified: false, acceptRanges: true, dotfiles: 'allow' },
      (error) => {
        if (!error) return;
        if (!res.headersSent) {
          const status = 'status' in error && typeof error.status === 'number' ? error.status : 404;
          res.status(status >= 400 && status <= 599 ? status : 404).end();
        } else if (!res.destroyed) res.destroy();
      },
    );
    return;
  }
  const { size, read } = media.object;
  // No validator is advertised for these private assets. An If-Range request
  // therefore conservatively receives the complete representation.
  const range = mediaRange(req.headers['if-range'] ? undefined : req.headers.range, size);
  if (range === 'unsatisfiable') {
    res.set({ ...headers, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes */${size}` });
    res.status(416).end();
    return;
  }
  const rangeHeader = range ? `bytes=${range.start}-${range.end}` : undefined;
  const body = req.method === 'HEAD' ? undefined : await read(rangeHeader);
  res.set({
    ...headers,
    'Accept-Ranges': 'bytes',
    'Content-Length': String(range ? range.end - range.start + 1 : size),
    ...(range ? { 'Content-Range': `bytes ${range.start}-${range.end}/${size}` } : {}),
  });
  res.status(range ? 206 : 200);
  if (!body) {
    res.end();
    return;
  }
  try {
    await pipeline(body, res);
  } catch {
    // A disconnected browser must release the upstream MinIO stream too.
    if (!res.destroyed) res.destroy();
  }
}
