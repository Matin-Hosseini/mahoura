import type { NextFunction, Request, Response } from 'express';
import { digest, validId, validToken } from './party.protocol';

type Bucket = { count: number; expires: number };
const minute = 60_000;

export class PartyLimits {
  private readonly buckets = new Map<string, Bucket>();
  private readonly streams = new Map<string, number>();
  private lastSweep = 0;

  constructor(private readonly now = Date.now) {}

  take(key: string, limit: number) {
    const now = this.now();
    if (now - this.lastSweep >= minute) {
      this.lastSweep = now;
      for (const [id, bucket] of this.buckets) {
        if (bucket.expires <= now) this.buckets.delete(id);
      }
    }
    const current = this.buckets.get(key);
    if (!current || current.expires <= now) {
      if (!current && this.buckets.size >= 4096) return false;
      this.buckets.set(key, { count: 1, expires: now + minute });
      return true;
    }
    if (current.count >= limit) return false;
    current.count++;
    return true;
  }

  openStream(keys: readonly string[], limits: readonly number[]) {
    if (keys.some((key, index) => (this.streams.get(key) ?? 0) >= limits[index])) return;
    for (const key of keys) this.streams.set(key, (this.streams.get(key) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      for (const key of keys) {
        const count = (this.streams.get(key) ?? 1) - 1;
        if (count) this.streams.set(key, count);
        else this.streams.delete(key);
      }
    };
  }

  middleware = (req: Request, res: Response, next: NextFunction) => {
    const match = /^\/api\/party\/rooms(?:\/([^/]+)(?:\/(.*))?)?\/?$/.exec(
      req.path.replace(/\/+$/, ''),
    );
    if (!match) return next();
    const [, room, action = ''] = match;
    const reject = () => {
      res.set('Retry-After', '60');
      res.status(429).json({ message: 'Too many requests. Please try again later.' });
    };
    if (!this.take('global', 24_000)) return reject();
    if (!room && req.method === 'POST' && !this.take('create', 6)) return reject();
    if (!room || !validId(room)) return next();
    const raw = req.headers.cookie
      ?.split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(`mahoura_room_${room}=`))
      ?.slice(`mahoura_room_${room}=`.length);
    const session = validToken(raw) ? digest(raw) : 'anonymous';
    const identity = `${room}:${session}`;
    if (action === 'join' && req.method === 'POST') {
      if (!this.take('join', 120) || !this.take(`join:${room}`, 30)) return reject();
    } else {
      const media = action === 'video' || action.startsWith('hls/');
      const upload = req.method === 'PUT';
      const category = upload ? 'upload' : media ? 'media' : 'command';
      const max = session === 'anonymous' ? 45 : upload ? 2400 : media ? 600 : 240;
      if (!this.take(`room:${room}:${category}`, 4800)) return reject();
      if (!this.take(`session:${identity}:${category}`, max)) return reject();
    }
    if (action === 'events' && req.method === 'GET') {
      const release = this.openStream(['all', `room:${room}`, `session:${identity}`], [192, 24, 3]);
      if (!release) return reject();
      res.once('close', release);
      res.once('finish', release);
    }
    next();
  };
}
