type Sample = { offset: number; rtt: number; received: number };
const maxRtt = 2000;
const maxAge = 60_000;
const maxSamples = 8;

// Transform the client's monotonic clock into database epoch time. The
// midpoint is an estimate on asymmetric networks; prefer low-RTT samples.
export class RoomClock {
  private samples: Sample[] = [];

  add(sent: number, received: number, serverNow: number, serverReceived = serverNow) {
    const elapsed = received - sent;
    const processing = serverNow - serverReceived;
    const rtt = Math.max(0, elapsed - processing);
    if (
      !Number.isFinite(sent) ||
      !Number.isFinite(received) ||
      !Number.isFinite(serverNow) ||
      !Number.isFinite(serverReceived) ||
      serverReceived <= 0 ||
      processing < 0 ||
      elapsed < 0 ||
      elapsed > maxRtt ||
      processing > elapsed + 2
    )
      return false;
    this.samples = this.samples
      .filter((sample) => received - sample.received <= maxAge)
      .slice(-(maxSamples - 1));
    this.samples.push({
      offset: (serverReceived + serverNow) / 2 - (sent + received) / 2,
      rtt,
      received,
    });
    return true;
  }

  reset() {
    this.samples = [];
  }

  now(local: number, fallback: number) {
    let best: Sample | undefined;
    for (const sample of this.samples) {
      if (local < sample.received || local - sample.received > maxAge) continue;
      if (!best || sample.rtt <= best.rtt) best = sample;
    }
    return best ? local + best.offset : fallback;
  }
}
