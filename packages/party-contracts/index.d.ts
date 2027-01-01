// JSON wire contracts only: no framework, Node or browser runtime dependencies.
export type Role = 'host' | 'guest';
export type ParticipantRole = 'owner' | 'moderator' | 'participant';

export type PartyEvent = {
  id: string;
  role: Role;
  content: string;
  created_at: string;
  participant_id: string | null;
  participant_name: string | null;
};
export type MediaPermissions = {
  microphone: boolean;
  camera: boolean;
  screenShare: boolean;
};
export type Snapshot = {
  id: string;
  role: Role;
  participantId: string;
  participantRole: ParticipantRole;
  permissions: {
    manageMedia: boolean;
    manageParticipants: boolean;
    createInvites: boolean;
    closeRoom: boolean;
    groupCall: boolean;
  };
  roomLocked?: boolean;
  moderationLog?: {
    id: string;
    actorName: string;
    targetName: string | null;
    action: string;
    createdAt: string;
  }[];
  participants: {
    id: string;
    name: string;
    role: ParticipantRole;
    joinedAt: string;
    mediaPermissions?: MediaPermissions;
  }[];
  maxParticipants: number;
  invites: {
    id: string;
    role: 'moderator' | 'participant';
    maxUses: number;
    uses: number;
    expiresAt: string;
    revoked: boolean;
  }[];
  hostName: string;
  guestName: string | null;
  revision: number;
  videoVersion?: number;
  autoNext?: boolean;
  expiresAt: string;
  serverNow: number;
  invite?: string;
  video: {
    name: string;
    version: number;
    completed: boolean;
    duration?: number | null;
    size: number;
    uploaded: number;
    ready: boolean;
    processing: boolean;
    failed: boolean;
    hlsStatus?: 'idle' | 'queued' | 'processing' | 'ready' | 'failed';
  } | null;
  queue: { id: string; name: string; type: string; size: number; uploaded: number }[];
  playback: {
    buffering?: string[];
    playing: boolean;
    position: number;
    changedAt: number;
    revision: number;
  };
  chat: PartyEvent[];
  reactions: PartyEvent[];
  typing: { host: boolean; guest: boolean; participants: string[] };
};
