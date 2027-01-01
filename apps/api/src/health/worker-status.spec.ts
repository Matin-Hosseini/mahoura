import { WorkerStatus } from './worker-status';

describe('worker scheduler readiness', () => {
  it('requires a successful recent scan and recovers after failure', () => {
    let now = 0;
    const status = new WorkerStatus(() => now, 1000);
    expect(status.ready()).toBe(false);
    status.succeeded();
    expect(status.ready()).toBe(true);
    now = 1001;
    expect(status.ready()).toBe(false);
    status.succeeded();
    expect(status.ready()).toBe(true);
    status.failure();
    expect(status.ready()).toBe(false);
    status.succeeded();
    expect(status.ready()).toBe(true);
    status.stop();
    expect(status.ready()).toBe(false);
    expect(status.metrics()).toContain('mahoura_worker_poll_total{result="success"} 3');
  });
});
