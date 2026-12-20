import type { ConnectionQuality } from 'livekit-client';

export type ParticipantAudioPreference = {
  volume: number;
  muted: boolean;
};

export const defaultParticipantAudio: ParticipantAudioPreference = {
  volume: 100,
  muted: false,
};

export function normalizeParticipantAudio(
  preference: ParticipantAudioPreference,
): ParticipantAudioPreference {
  return {
    volume: Number.isFinite(preference.volume)
      ? Math.min(100, Math.max(0, Math.round(preference.volume)))
      : defaultParticipantAudio.volume,
    muted: preference.muted,
  };
}

export function participantPlaybackVolume(preference: ParticipantAudioPreference) {
  const normalized = normalizeParticipantAudio(preference);
  return normalized.muted ? 0 : normalized.volume / 100;
}

export function participantQualityLabel(quality: ConnectionQuality) {
  switch (quality) {
    case 'excellent':
      return 'Excellent';
    case 'good':
      return 'Good';
    case 'poor':
      return 'Poor';
    case 'lost':
      return 'Connection lost';
    default:
      return 'Unknown';
  }
}
