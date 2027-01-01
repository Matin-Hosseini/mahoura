// Monotonic time avoids false readiness after a wall-clock adjustment.
export class WorkerStatus {
  private lastSuccess?: number;
  private failed = false;
  private closing = false;
  private successes = 0;
  private failures = 0;

  constructor(
    private readonly now = () => performance.now(),
    private readonly maxAgeMs = 15_000,
  ) {}

  succeeded() {
    this.lastSuccess = this.now();
    this.failed = false;
    this.successes++;
  }

  failure() {
    this.failed = true;
    this.failures++;
  }

  stop() {
    this.closing = true;
  }

  ready() {
    return (
      !this.closing &&
      !this.failed &&
      this.lastSuccess !== undefined &&
      this.now() - this.lastSuccess <= this.maxAgeMs
    );
  }

  metrics() {
    return [
      '# TYPE mahoura_worker_ready gauge',
      `mahoura_worker_ready ${this.ready() ? 1 : 0}`,
      '# TYPE mahoura_worker_poll_total counter',
      `mahoura_worker_poll_total{result="success"} ${this.successes}`,
      `mahoura_worker_poll_total{result="failure"} ${this.failures}`,
      '',
    ].join('\n');
  }
}
