import { Injectable, Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

export function requestCategory(path: string) {
  const match = /^\/api\/party\/rooms(?:\/[^/]+(?:\/([^/]+)(?:\/.*)?)?)?\/?$/.exec(path);
  if (!match) return 'other';
  const action = match[1];
  switch (action) {
    case 'events':
      return 'events';
    case 'video':
    case 'hls':
      return 'media';
    case 'queue':
      return 'queue';
    case 'clock':
      return 'clock';
    case 'playback':
      return 'playback';
    case 'chat':
    case 'typing':
    case 'reaction':
      return 'chat';
    case 'call':
      return 'call';
    default:
      return 'room';
  }
}

type Sample = { count: number; seconds: number };
@Injectable()
export class HttpMetrics {
  private readonly logger = new Logger(HttpMetrics.name);
  private readonly samples = new Map<string, Sample>();
  private readonly active = new Map<string, number>();

  // Only a fixed route category and status class are labels. Never include a
  // raw URL, token, participant, room, filename, cookie or client address.
  middleware = (req: Request, res: Response, next: NextFunction) => {
    if (req.path === '/health' || req.path.startsWith('/health/')) return next();
    const category = requestCategory(req.path);
    const started = performance.now();
    this.active.set(category, (this.active.get(category) ?? 0) + 1);
    let recorded = false;
    const finish = (aborted: boolean) => {
      if (recorded) return;
      recorded = true;
      this.active.set(category, Math.max(0, (this.active.get(category) ?? 1) - 1));
      const seconds = (performance.now() - started) / 1000;
      const result = aborted ? 'aborted' : `${Math.floor(res.statusCode / 100)}xx`;
      const key = `operation="${category}",result="${result}"`;
      const sample = this.samples.get(key) ?? { count: 0, seconds: 0 };
      sample.count++;
      sample.seconds += seconds;
      this.samples.set(key, sample);
      if (result === '5xx') {
        this.logger.warn(
          JSON.stringify({
            event: 'http_failure',
            operation: category,
            status: res.statusCode,
            durationMs: Math.round(seconds * 1000),
          }),
        );
      }
    };
    res.once('finish', () => finish(false));
    res.once('close', () => finish(!res.writableFinished));
    next();
  };

  render() {
    const samples = [...this.samples];
    return [
      '# TYPE mahoura_http_requests_total counter',
      ...samples.map(
        ([labels, sample]) => `mahoura_http_requests_total{${labels}} ${sample.count}`,
      ),
      '# TYPE mahoura_http_request_duration_seconds summary',
      ...samples.map(
        ([labels, sample]) =>
          `mahoura_http_request_duration_seconds_count{${labels}} ${sample.count}`,
      ),
      ...samples.map(
        ([labels, sample]) =>
          `mahoura_http_request_duration_seconds_sum{${labels}} ${sample.seconds}`,
      ),
      '# TYPE mahoura_http_active_requests gauge',
      ...[...this.active].map(
        ([category, count]) => `mahoura_http_active_requests{operation="${category}"} ${count}`,
      ),
      '',
    ].join('\n');
  }
}
