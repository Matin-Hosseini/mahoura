import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { HttpMetrics, requestCategory } from './http-metrics';

describe('HTTP operational metrics', () => {
  it('groups arbitrary rooms and media identifiers into fixed categories', () => {
    expect(requestCategory('/api/party/rooms/private-id/events')).toBe('events');
    expect(requestCategory('/api/party/rooms/private-id/hls/3/secret-file')).toBe('media');
    expect(requestCategory('/api/party/rooms/private-id/clock')).toBe('clock');
    expect(requestCategory('/arbitrary/private-id')).toBe('other');
  });

  it('records a completed stream once even when both finish and close fire', () => {
    const metrics = new HttpMetrics();
    const response = Object.assign(new EventEmitter(), { statusCode: 200, writableFinished: true });
    metrics.middleware(
      { path: '/api/party/rooms/private-id/events' } as Request,
      response as unknown as Response,
      jest.fn(),
    );
    expect(metrics.render()).toContain('mahoura_http_active_requests{operation="events"} 1');
    response.emit('finish');
    response.emit('close');
    const output = metrics.render();
    expect(output).toContain('mahoura_http_requests_total{operation="events",result="2xx"} 1');
    expect(output).toContain('mahoura_http_active_requests{operation="events"} 0');
    expect(output).not.toContain('private-id');
  });
});
