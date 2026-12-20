import { ConnectionQuality } from 'livekit-client';
import { describe, expect, it } from 'vitest';
import {
  normalizeParticipantAudio,
  participantPlaybackVolume,
  participantQualityLabel,
} from './call-participant-audio';

describe('participant audio', () => {
  it('normalizes volume and keeps the remembered level while muted', () => {
    expect(normalizeParticipantAudio({ volume: 120, muted: false }).volume).toBe(100);
    expect(normalizeParticipantAudio({ volume: -5, muted: false }).volume).toBe(0);
    expect(normalizeParticipantAudio({ volume: 42.6, muted: false }).volume).toBe(43);
    expect(normalizeParticipantAudio({ volume: NaN, muted: false }).volume).toBe(100);
    expect(participantPlaybackVolume({ volume: 42, muted: true })).toBe(0);
    expect(participantPlaybackVolume({ volume: 42, muted: false })).toBe(0.42);
  });

  it('labels SDK quality states without inventing latency measurements', () => {
    expect(participantQualityLabel(ConnectionQuality.Excellent)).toBe('Excellent');
    expect(participantQualityLabel(ConnectionQuality.Good)).toBe('Good');
    expect(participantQualityLabel(ConnectionQuality.Poor)).toBe('Poor');
    expect(participantQualityLabel(ConnectionQuality.Lost)).toBe('Connection lost');
    expect(participantQualityLabel(ConnectionQuality.Unknown)).toBe('Unknown');
  });
});
