import type { HlsStatus } from './party.hls';
import type { MediaPermissions } from './party.moderation';
import type { ParticipantRole, Role } from './party.protocol';

export type Room = {
  id: string;
  host_hash: string;
  guest_hash: string;
  host_name: string;
  guest_name: string | null;
  guest_session_hash: string | null;
  expires_at: Date;
  revision: number;
  active_media_id: string | null;
  video_name: string | null;
  video_type: string | null;
  video_fingerprint: string | null;
  video_conversion: 'ready' | 'failed' | null;
  hls_status: Exclude<HlsStatus, 'idle'> | null;
  hls_version: number | null;
  video_version: number;
  playback_revision: number;
  video_completed: boolean;
  auto_next: boolean;
  video_duration: number | null;
  duration_checked: boolean;
  upload_pending: boolean;
  video_size: string;
  uploaded: string;
  playing: boolean;
  position: number;
  changed_at: Date;
  buffering_ids: string[];
  buffer_again_at: Date | null;
  max_participants: number;
  room_locked: boolean;
};
export type Participant = {
  id: string;
  room_id: string;
  token_hash: string;
  name: string;
  role: ParticipantRole;
  status: 'active' | 'left' | 'kicked';
  joined_at: Date;
  joined_via_invite_id: string | null;
  allow_microphone: boolean;
  allow_camera: boolean;
  allow_screen_share: boolean;
};
export type MediaRow = Pick<
  Participant,
  'allow_microphone' | 'allow_camera' | 'allow_screen_share'
>;
export function mediaPermissions(member: MediaRow): MediaPermissions {
  return {
    microphone: member.allow_microphone,
    camera: member.allow_camera,
    screenShare: member.allow_screen_share,
  };
}
export type ModerationRow = {
  id: string;
  actor_name: string;
  target_name: string | null;
  action: string;
  created_at: Date;
};
export type InviteRow = {
  id: string;
  role: 'moderator' | 'participant';
  max_uses: number;
  uses: number;
  expires_at: Date;
  revoked_at: Date | null;
};
export type QueueFilm = {
  id: string;
  ordinal: string;
  name: string;
  type: string;
  fingerprint: string;
  size: string;
  uploaded: string;
  upload_pending: boolean;
  duration: number | null;
  duration_checked: boolean;
};
export const MKV = 'video/x-matroska';
export const videoReady = (room: Room) =>
  !!room.video_name &&
  room.video_size === room.uploaded &&
  (room.video_type !== MKV || room.video_conversion === 'ready');

export type EventRow = {
  id: string;
  role: Role;
  content: string;
  created_at: Date;
  participant_id: string | null;
  participant_name: string | null;
};
