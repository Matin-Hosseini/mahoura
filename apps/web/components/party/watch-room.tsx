'use client';

import { useCallback, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import {
  LuArrowRight,
  LuCheck,
  LuCopy,
  LuFilm,
  LuLogOut,
  LuSend,
  LuUpload,
  LuUserMinus,
  LuUsers,
} from 'react-icons/lu';
import { api, emojis, roomPath, type Snapshot } from './protocol';
import styles from './party.module.css';
import { useRoomPlayback } from './use-room-playback';
import { useRoomChat } from './use-room-chat';
import { useRoomUploads } from './use-room-uploads';
import { AdaptiveCinemaPlayer } from './adaptive-cinema-player';
import { Playlist } from './playlist';
import { CallPanel } from './call-panel';
import { RoomModeration } from './room-moderation';
import { BrandArtwork, BrandMark } from '../brand/brand-mark';
import { EntryCard, EntryShell, EntrySubmit } from './entry-shell';
import entryStyles from './entry.module.css';
import { BottomToolbar, bottomToolbarIcons } from './bottom-toolbar';
import { ShineBorder } from '../ui/shine-border';
import { RippleButton } from '../ui/ripple-button';

export function WatchRoom({ id }: { id: string }) {
  const router = useRouter();
  const path = roomPath(id);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const playerSection = useRef<HTMLElement>(null);
  const playlistSection = useRef<HTMLDivElement>(null);
  const chatSection = useRef<HTMLElement>(null);
  const [autoNextBusy, setAutoNextBusy] = useState(false);
  const [queueBusy, setQueueBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const report = useCallback(
    (error: unknown) => setError(error instanceof Error ? error.message : 'Something went wrong.'),
    [],
  );
  const {
    snapshot,
    accept,
    invite,
    setInvite,
    booting,
    connected,
    blocked,
    setBlocked,
    expiredHold,
    holdUntil,
    waitingForMe,
    video,
    current,
    live,
    isCommandPending,
    beginQueueCommand,
    finishQueueCommand,
    setLocalVolume,
    synchronize,
    control,
    unlock,
  } = useRoomPlayback({ path, setError, setBusy, report });
  const {
    message,
    setMessage,
    messages,
    updateChatScroll,
    typingNames,
    stopTyping,
    updateTyping,
    send,
  } = useRoomChat({ path, snapshot, setError, report });
  const {
    uploading,
    progress,
    queueUploading,
    uploadLock,
    queueLock,
    upload,
    cancelUpload,
    enqueue,
  } = useRoomUploads({ path, current, accept, busy, setBusy, setError, report });

  async function join(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api(`${path}/join`, 'POST', { invite, name });
      accept(await api<Snapshot>(path));
      history.replaceState(null, '', location.pathname);
      setInvite('');
    } catch (error) {
      report(error);
    } finally {
      setBusy(false);
    }
  }

  async function queueAction(
    action: 'select' | 'move' | 'remove',
    filmId: string,
    direction?: number,
  ) {
    const state = current.current;
    if (!state || isCommandPending() || queueBusy) return;
    if (action !== 'select' && !state.permissions.manageMedia) return;
    if (action === 'remove' && queueLock.current) return;
    if (action === 'select' && uploadLock.current) return;
    if (
      action === 'select' &&
      state.video?.ready &&
      !state.video.completed &&
      !window.confirm('Start this film now? The current film will be removed.')
    )
      return;
    if (!beginQueueCommand()) return;
    setQueueBusy(true);
    setError('');
    try {
      if (action === 'select') {
        accept(
          await api<Snapshot>(`${path}/queue/select`, 'POST', {
            id: filmId,
            version: state.video?.version ?? state.videoVersion ?? 0,
          }),
        );
      } else if (action === 'move') {
        accept(await api<Snapshot>(`${path}/queue/move`, 'POST', { id: filmId, direction }));
      } else {
        accept(await api<Snapshot>(`${path}/queue/${filmId}`, 'DELETE'));
      }
    } catch (error) {
      report(error);
    } finally {
      setQueueBusy(false);
      finishQueueCommand(state.video?.version);
    }
  }

  async function changeAutoNext(enabled: boolean) {
    if (!current.current?.permissions.manageMedia || !live.current || autoNextBusy) return;
    setAutoNextBusy(true);
    setError('');
    try {
      accept(await api<Snapshot>(`${path}/playback/auto-next`, 'PATCH', { enabled }));
    } catch (reason) {
      report(reason);
    } finally {
      setAutoNextBusy(false);
    }
  }

  async function copyInvite(role: 'participant' | 'moderator' = 'participant') {
    if (!snapshot?.permissions.createInvites) return;
    setError('');
    try {
      let inviteToken = role === 'participant' ? snapshot.invite : undefined;
      if (!inviteToken) {
        const remaining = Math.max(1, snapshot.maxParticipants - snapshot.participants.length);
        const created = await api<{ invite: string }>(`${path}/invites`, 'POST', {
          maxUses: Math.min(7, remaining),
          expiresInMinutes: 1440,
          role,
        });
        inviteToken = created.invite;
        accept(await api<Snapshot>(path));
      }
      const url = `${location.origin}/room/${id}#invite=${inviteToken}`;
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch (error) {
      report(error);
    }
  }

  async function revokeInvite(inviteId: string) {
    try {
      await api(`${path}/invites/${inviteId}`, 'DELETE');
      accept(await api<Snapshot>(path));
    } catch (error) {
      report(error);
    }
  }

  async function removeParticipant(participantId: string) {
    if (!window.confirm('Remove this participant from the room?')) return;
    try {
      await api(`${path}/participants/${participantId}`, 'DELETE');
      accept(await api<Snapshot>(path));
    } catch (error) {
      report(error);
    }
  }

  async function changeParticipantRole(participantId: string, role: string) {
    if (role === 'owner' && !window.confirm('Transfer room ownership to this participant?')) return;
    try {
      accept(await api<Snapshot>(`${path}/participants/${participantId}/role`, 'PATCH', { role }));
    } catch (error) {
      report(error);
    }
  }

  async function leaveRoom() {
    if (!window.confirm('Leave this room? You will need a new invitation to rejoin.')) return;
    try {
      await api(`${path}/leave`, 'POST', {});
      router.replace('/');
    } catch (error) {
      report(error);
    }
  }

  async function closeRoom() {
    if (!window.confirm('End this room and delete all uploaded films and chat?')) return;
    try {
      await api(path, 'DELETE');
      router.replace('/');
    } catch (error) {
      report(error);
    }
  }

  function scrollTo(section: { current: HTMLElement | HTMLDivElement | null }) {
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 'auto'
      : 'smooth';
    section.current?.scrollIntoView({ behavior, block: 'start' });
  }

  if (booting)
    return (
      <EntryShell>
        <div className={entryStyles.loading}>
          <BrandArtwork />
          <p role="status">Opening your cinema…</p>
        </div>
      </EntryShell>
    );
  if (!snapshot)
    return (
      <EntryShell>
        <section className={entryStyles.join} aria-labelledby="join-title">
          <EntryCard>
            <form
              className={entryStyles.form}
              onSubmit={(event) => {
                void join(event);
              }}
            >
              <BrandArtwork />
              <span className={entryStyles.eyebrow}>You are invited</span>
              <h1 id="join-title">Join the movie night.</h1>
              {invite ? (
                <>
                  <p>Your movie night is waiting. Make yourself at home.</p>
                  <label htmlFor="guest-name">Your name</label>
                  <input
                    id="guest-name"
                    autoComplete="nickname"
                    maxLength={40}
                    required
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                  />
                  <EntrySubmit disabled={busy || !name.trim()}>
                    {busy ? 'Joining…' : 'Join private room'}
                    <LuArrowRight aria-hidden="true" />
                  </EntrySubmit>
                </>
              ) : (
                <p>A valid invitation is required. Ask the host for a new link.</p>
              )}
              {error && (
                <p className={entryStyles.error} role="alert">
                  {error}
                </p>
              )}
              <small>Private by invitation · Up to 8 participants per room</small>
            </form>
          </EntryCard>
        </section>
      </EntryShell>
    );
  const host = snapshot.permissions.manageMedia;
  const owner = snapshot.participantRole === 'owner';
  const waitingNames = snapshot.participants
    .filter((member) => snapshot.playback.buffering?.includes(member.id))
    .map((member) => member.name);
  const syncStatus = !connected
    ? 'Reconnecting to the room…'
    : !waitingNames.length || expiredHold === holdUntil
      ? ''
      : waitingForMe
        ? 'Your video is buffering. The room is waiting…'
        : waitingNames.length > 2
          ? `Waiting for ${waitingNames.length} viewers…`
          : `Waiting for ${waitingNames.join(' and ')}…`;
  const ready = !!snapshot.video?.ready;
  const processing = !!snapshot.video?.processing;
  const failed = !!snapshot.video?.failed;
  const queue = snapshot.queue ?? [];
  const nextFilm = queue[0];
  const canSelect =
    !uploading && !busy && !queueBusy && connected && (!snapshot.video || ready || failed);
  const canNext = canSelect && !!nextFilm && nextFilm.uploaded === nextFilm.size;
  const reactionOverlay = (
    <div className={styles.floating} aria-live="off">
      {snapshot.reactions.map((reaction) => (
        <span key={reaction.id} className={styles.floatEmoji}>
          {reaction.content}
        </span>
      ))}
    </div>
  );
  const toolbarItems = [
    { label: 'Cinema', icon: bottomToolbarIcons.cinema, onClick: () => scrollTo(playerSection) },
    {
      label: 'Playlist',
      icon: bottomToolbarIcons.playlist,
      onClick: () => scrollTo(playlistSection),
    },
    { label: 'Chat', icon: bottomToolbarIcons.chat, onClick: () => scrollTo(chatSection) },
    ...(snapshot.permissions.createInvites
      ? [
          {
            label: copied ? 'Copied' : 'Invite',
            icon: bottomToolbarIcons.invite,
            onClick: () => {
              void copyInvite();
            },
          },
        ]
      : []),
  ];
  return (
    <main className={styles.room}>
      <header className={styles.topbar}>
        <div className={styles.headerBrand}>
          <BrandMark />
          <span className={styles.headerDivider} aria-hidden="true" />
          <div className={styles.headerIdentity}>
            <span className={styles.eyebrow}>YOUR LITTLE CINEMA</span>
            <h1>{snapshot.participants.map((participant) => participant.name).join(' · ')}</h1>
          </div>
          <div className={styles.status} role="status">
            <i className={connected ? styles.online : styles.offline} aria-hidden="true" />
            {connected ? 'Live room' : 'Reconnecting…'}
          </div>
        </div>
        <div className={styles.topbarActions}>
          {snapshot.permissions.createInvites && (
            <RippleButton
              type="button"
              className={styles.secondary}
              rippleColor="rgba(255,179,182,0.42)"
              title="Copy private invitation"
              onClick={() => {
                void copyInvite();
              }}
            >
              {copied ? <LuCheck aria-hidden="true" /> : <LuCopy aria-hidden="true" />}
              {copied ? 'Copied' : 'Copy invite'}
            </RippleButton>
          )}
          {owner && (
            <RippleButton
              type="button"
              className={styles.endRoom}
              rippleColor="rgba(255,180,171,0.38)"
              onClick={() => {
                void closeRoom();
              }}
            >
              <LuLogOut aria-hidden="true" /> End room
            </RippleButton>
          )}
          {!owner && (
            <RippleButton
              type="button"
              className={styles.secondary}
              rippleColor="rgba(255,179,182,0.42)"
              onClick={() => {
                void leaveRoom();
              }}
            >
              <LuLogOut aria-hidden="true" /> Leave room
            </RippleButton>
          )}
        </div>
      </header>

      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}

      <div className={styles.roomGrid}>
        <section ref={playerSection} className={styles.cinema} aria-label="Cinema screen">
          {host && snapshot.video && !ready && snapshot.video.uploaded < snapshot.video.size && (
            <button
              type="button"
              className={styles.secondary}
              disabled={!connected || busy}
              onClick={() => void cancelUpload()}
            >
              Cancel upload
            </button>
          )}
          {ready ? (
            <AdaptiveCinemaPlayer
              key={`${id}:${snapshot.video?.version}`}
              video={video}
              src={`${path}/video?v=${snapshot.video?.version ?? 0}`}
              title={snapshot.video?.name ?? 'Film'}
              hlsStatus={snapshot.video?.hlsStatus}
              roomPath={path}
              version={snapshot.video?.version ?? 0}
              onPrepared={accept}
              host={host}
              serverCompletes={typeof snapshot.video?.duration === 'number'}
              playing={snapshot.playback.playing}
              disabled={busy || queueBusy || !connected}
              connected={connected}
              blocked={blocked && connected}
              syncStatus={syncStatus}
              volume={volume}
              muted={muted}
              canNext={canNext}
              onControl={(playing, at, completed) => {
                void control(playing, at, completed);
              }}
              onUnlock={unlock}
              onSync={() => {
                setBlocked(false);
                synchronize();
              }}
              onVolume={(value, silence) => {
                setVolume(value);
                setMuted(silence);
                setLocalVolume(value, silence);
              }}
              onNext={() => {
                if (nextFilm) void queueAction('select', nextFilm.id);
              }}
              onError={setError}
            >
              {reactionOverlay}
            </AdaptiveCinemaPlayer>
          ) : (
            <div className={styles.screen}>
              {!snapshot.video && !uploading && (
                <ShineBorder
                  shineColor={['#E11D48', '#FFB3B6', '#FFB95F']}
                  duration={22}
                  aria-hidden="true"
                />
              )}
              <div className={styles.empty}>
                <LuFilm className={styles.screenIcon} aria-hidden="true" />
                <h2>
                  {uploading
                    ? 'Uploading your film…'
                    : failed
                      ? 'Could not prepare this film'
                      : processing
                        ? 'Preparing your MKV…'
                        : snapshot.video
                          ? 'Waiting for the rest of the upload'
                          : 'The screen is yours.'}
                </h2>
                <p>
                  {failed
                    ? 'Choose a different video or a compatible MP4.'
                    : processing
                      ? 'Upload complete. Converting to a browser-friendly MP4; keep the server running.'
                      : host
                        ? 'Upload an MP4, WebM or MKV (up to 5 GiB).'
                        : 'Waiting for the host to upload a film.'}
                </p>
                {host && !uploading && !processing && (
                  <label className={styles.primary}>
                    <LuUpload aria-hidden="true" />
                    {failed
                      ? 'Choose another film'
                      : snapshot.video
                        ? 'Resume same file'
                        : 'Choose a video'}
                    <input
                      disabled={uploading || !!queueUploading || busy || queueBusy || !connected}
                      type="file"
                      aria-label="Choose current film"
                      accept=".mp4,.webm,.mkv,video/mp4,video/webm,video/x-matroska"
                      className={styles.fileInput}
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) void upload(file);
                        event.target.value = '';
                      }}
                    />
                  </label>
                )}
                {(uploading || snapshot.video) && !processing && !failed && (
                  <div className={styles.progress}>
                    <progress
                      value={
                        uploading
                          ? progress
                          : (snapshot.video?.uploaded ?? 0) / (snapshot.video?.size || 1)
                      }
                      max={1}
                    />
                    <small>
                      {Math.round(
                        100 *
                          (uploading
                            ? progress
                            : (snapshot.video?.uploaded ?? 0) / (snapshot.video?.size || 1)),
                      )}
                      % uploaded
                    </small>
                  </div>
                )}
              </div>
              {reactionOverlay}
            </div>
          )}

          <section className={styles.filmShelf} aria-label="Now showing and up next">
            <div className={styles.filmInfo}>
              <div>
                <span className={styles.eyebrow}>NOW SHOWING</span>
                <h2>{snapshot.video?.name ?? 'No film selected'}</h2>
                {snapshot.video?.completed && !host && (
                  <small className={styles.nextFilmHint}>
                    The film has ended. Replay or choose the next queued film.
                  </small>
                )}
              </div>
              {snapshot.video?.completed ? (
                host ? (
                  <label className={styles.secondary}>
                    <LuUpload aria-hidden="true" /> Choose next film
                    <input
                      disabled={uploading || !!queueUploading || busy || queueBusy || !connected}
                      type="file"
                      aria-label="Choose current film"
                      accept=".mp4,.webm,.mkv,video/mp4,video/webm,video/x-matroska"
                      className={styles.fileInput}
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) void upload(file);
                        event.target.value = '';
                      }}
                    />
                  </label>
                ) : (
                  <span className={styles.filmStatus}>Finished</span>
                )
              ) : (
                <span className={styles.filmStatus}>
                  {ready
                    ? syncStatus
                      ? 'Syncing'
                      : snapshot.playback.playing
                        ? 'Playing'
                        : 'Paused'
                    : processing
                      ? 'Preparing film'
                      : failed
                        ? 'Preparation failed'
                        : snapshot.video
                          ? 'Awaiting upload'
                          : 'Waiting for a film'}
                </span>
              )}
            </div>
            <div ref={playlistSection} className={styles.playlistSlot}>
              <Playlist
                queue={queue}
                host={host}
                connected={connected}
                busy={busy || queueBusy}
                uploading={uploading}
                queueUploading={queueUploading}
                canSelect={canSelect}
                autoNext={snapshot.autoNext ?? true}
                onAutoNext={(enabled) => void changeAutoNext(enabled)}
                autoNextBusy={autoNextBusy}
                onAdd={(files) => {
                  void enqueue(files);
                }}
                onAction={(action, id, direction) => {
                  void queueAction(action, id, direction);
                }}
              />
            </div>
          </section>
        </section>

        <aside className={styles.sidebar} aria-label="Room companion">
          <section className={styles.participants} aria-label="Room participants">
            <header>
              <div>
                <span className={styles.eyebrow}>THE MOVIE NIGHT</span>
                <h2>
                  <LuUsers aria-hidden="true" /> Participants
                </h2>
              </div>
              <small>
                {snapshot.participants.length}/{snapshot.maxParticipants}
              </small>
            </header>
            <ul>
              {snapshot.participants.map((participant) => (
                <li key={participant.id}>
                  <span className={styles.participantIdentity}>
                    <strong>
                      {participant.name}
                      {participant.id === snapshot.participantId ? ' (you)' : ''}
                    </strong>
                    <small>
                      {participant.role === 'owner'
                        ? 'Owner'
                        : participant.role === 'moderator'
                          ? 'Moderator'
                          : 'Participant'}
                    </small>
                  </span>
                  {snapshot.permissions.manageParticipants &&
                    participant.id !== snapshot.participantId &&
                    participant.role !== 'owner' &&
                    !(
                      snapshot.participantRole === 'moderator' && participant.role === 'moderator'
                    ) && (
                      <span className={styles.participantActions}>
                        {owner && (
                          <select
                            aria-label={`Role for ${participant.name}`}
                            value={participant.role}
                            onChange={(event) =>
                              void changeParticipantRole(participant.id, event.target.value)
                            }
                          >
                            <option value="participant">Participant</option>
                            <option value="moderator">Moderator</option>
                            <option value="owner">Transfer owner</option>
                          </select>
                        )}
                        <button
                          type="button"
                          aria-label={`Remove ${participant.name}`}
                          onClick={() => void removeParticipant(participant.id)}
                        >
                          <LuUserMinus aria-hidden="true" />
                        </button>
                      </span>
                    )}
                </li>
              ))}
            </ul>
            {snapshot.permissions.createInvites && (
              <div className={styles.inviteActions}>
                <RippleButton
                  type="button"
                  className={styles.secondary}
                  onClick={() => void copyInvite()}
                >
                  {copied ? <LuCheck aria-hidden="true" /> : <LuCopy aria-hidden="true" />}
                  {copied ? 'Invite copied' : 'Create & copy invite'}
                </RippleButton>
                {owner && (
                  <RippleButton
                    type="button"
                    className={styles.secondary}
                    onClick={() => void copyInvite('moderator')}
                  >
                    <LuCopy aria-hidden="true" /> Invite moderator
                  </RippleButton>
                )}
              </div>
            )}
            {snapshot.permissions.manageParticipants && snapshot.invites.length > 0 && (
              <div className={styles.inviteList}>
                <small>Invitations</small>
                {snapshot.invites.map((item) => (
                  <div key={item.id}>
                    <span>
                      {item.role} · {item.uses}/{item.maxUses} uses
                      {item.revoked ? ' · revoked' : ''}
                    </span>
                    {!item.revoked && (
                      <button type="button" onClick={() => void revokeInvite(item.id)}>
                        Revoke
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
          <RoomModeration
            key={`moderation:${id}:${snapshot.participantId}`}
            path={path}
            snapshot={snapshot}
            connected={connected}
            onSnapshot={accept}
          />
          {snapshot.permissions.groupCall ? (
            <CallPanel
              key={`call:${id}:${snapshot.participantId}`}
              path={path}
              name={
                snapshot.participants.find(
                  (participant) => participant.id === snapshot.participantId,
                )?.name ?? 'Participant'
              }
              connected={connected}
              maxParticipants={snapshot.maxParticipants}
              mediaPermissions={
                snapshot.participants.find((person) => person.id === snapshot.participantId)
                  ?.mediaPermissions
              }
            />
          ) : (
            <p className={styles.groupCallNotice} role="status">
              Group audio and video are not configured on this server yet. Shared playback, chat and
              reactions remain available to everyone in this room.
            </p>
          )}
          <section ref={chatSection} id="room-chat" className={styles.chat} aria-label="Room chat">
            <header>
              <div>
                <span className={styles.eyebrow}>WATCH TOGETHER</span>
                <h2>Room chat</h2>
              </div>
              <small>{snapshot.participants.length} in room</small>
            </header>
            <div
              ref={messages}
              className={styles.messages}
              role="log"
              aria-live="polite"
              onScroll={(event) => updateChatScroll(event.currentTarget)}
            >
              {snapshot.chat.length ? (
                snapshot.chat.map((event) => (
                  <article
                    key={event.id}
                    className={
                      event.participant_id === snapshot.participantId ? styles.mine : styles.theirs
                    }
                  >
                    <small>
                      {event.participant_name ??
                        (event.role === 'host' ? snapshot.hostName : snapshot.guestName)}
                    </small>
                    <p>{event.content}</p>
                  </article>
                ))
              ) : (
                <p className={styles.muted}>Say something to everyone in the room.</p>
              )}
              {typingNames.length > 0 && (
                <div className={styles.typing} role="status" aria-live="polite">
                  <span>
                    {typingNames.join(', ')} {typingNames.length === 1 ? 'is' : 'are'} typing…
                  </span>
                  <span className={styles.typingDots} aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                </div>
              )}
            </div>
            <div className={styles.chatBottom}>
              <div className={styles.reactions} role="group" aria-label="Quick reactions">
                {emojis.map((emoji) => (
                  <RippleButton
                    key={emoji}
                    type="button"
                    className={styles.reactionButton}
                    rippleColor="rgba(255,179,182,0.42)"
                    aria-label={`Send ${emoji} reaction`}
                    disabled={!connected}
                    onClick={() => {
                      void send('reaction', emoji);
                    }}
                  >
                    {emoji}
                  </RippleButton>
                ))}
              </div>
              <form
                className={styles.composer}
                onSubmit={(event) => {
                  event.preventDefault();
                  if (message.trim()) void send('chat', message);
                }}
              >
                <input
                  aria-label="Chat message"
                  placeholder="Say something sweet…"
                  maxLength={500}
                  value={message}
                  onChange={(event) => {
                    const value = event.target.value;
                    setMessage(value);
                    updateTyping(value);
                  }}
                  onBlur={stopTyping}
                />
                <RippleButton
                  type="submit"
                  className={styles.sendButton}
                  rippleColor="rgba(255,250,249,0.5)"
                  aria-label="Send message"
                  disabled={!connected || !message.trim()}
                >
                  <LuSend aria-hidden="true" />
                </RippleButton>
              </form>
            </div>
          </section>
        </aside>
      </div>

      <BottomToolbar items={toolbarItems} />
      <footer className={styles.footer}>
        Private by invitation · Room expires {new Date(snapshot.expiresAt).toLocaleString()} · Use
        only media you have permission to share.
      </footer>
    </main>
  );
}
