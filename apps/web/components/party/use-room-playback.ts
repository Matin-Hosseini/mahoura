'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, type Snapshot } from './protocol';
import { followRoom } from './room-stream';
import { observeBuffering, playbackPlan } from './playback-sync';
import { RoomClock } from './room-clock';

type Options = {
  path: string;
  setError: (message: string) => void;
  setBusy: (busy: boolean) => void;
  report: (error: unknown) => void;
};

// Own the server snapshot, SSE connection, clock and authoritative playback state.
export function useRoomPlayback({ path, setError, setBusy, report }: Options) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [invite, setInvite] = useState('');
  const [booting, setBooting] = useState(true);
  const [connected, setConnected] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [expiredHold, setExpiredHold] = useState<number>();
  const video = useRef<HTMLVideoElement>(null);
  const current = useRef<Snapshot | null>(null);
  const received = useRef(0);
  const clock = useRef(new RoomClock());
  const live = useRef(false);
  const realign = useRef(true);
  const bufferQueue = useRef(Promise.resolve());
  const command = useRef(false);
  const completionPending = useRef(false);

  const accept = useCallback((value: Snapshot) => {
    if (
      current.current &&
      (value.revision < current.current.revision ||
        (value.revision === current.current.revision &&
          value.serverNow < current.current.serverNow))
    )
      return false;
    const previous = current.current?.playback;
    if (
      previous?.revision !== value.playback.revision ||
      previous.changedAt !== value.playback.changedAt
    )
      realign.current = true;
    current.current = value;
    received.current = performance.now();
    setSnapshot(value);
    return true;
  }, []);

  useEffect(() => {
    let active = true;
    // The invite is a fragment, never part of HTTP requests or referrer URLs.
    const secret = new URLSearchParams(location.hash.slice(1)).get('invite') ?? '';
    void api<Snapshot>(path)
      .then((value) => {
        if (!active) return;
        accept(value);
        history.replaceState(null, '', location.pathname);
      })
      .catch(() => {
        if (active) setInvite(secret);
      })
      .finally(() => {
        if (active) setBooting(false);
      });
    return () => {
      active = false;
    };
  }, [path, accept]);

  const joined = snapshot !== null;
  useEffect(() => {
    if (!joined) return;
    const heartbeat = () => {
      void api<{ ok: boolean }>(`${path}/presence`, 'POST', {}, AbortSignal.timeout(5000)).catch(
        () => undefined,
      );
    };
    heartbeat();
    const timer = window.setInterval(heartbeat, 60_000);
    return () => window.clearInterval(timer);
  }, [joined, path]);

  useEffect(() => {
    if (!joined) return;
    return followRoom(path, {
      accept,
      connection(online) {
        live.current = online;
        if (!online) {
          clock.current.reset();
          realign.current = true;
          const element = video.current;
          if (element) {
            element.playbackRate = 1;
            element.pause();
          }
        }
        setConnected(online);
      },
      ended(message) {
        current.current = null;
        setError(message);
        setSnapshot(null);
      },
    });
  }, [joined, path, accept, setError]);

  useEffect(() => {
    if (!connected) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let initial = 3;
    async function sample() {
      const sent = performance.now();
      try {
        const response = await api<{ serverReceived?: number; serverNow: number }>(
          `${path}/clock`,
          'GET',
          undefined,
          AbortSignal.any([controller.signal, AbortSignal.timeout(2000)]),
        );
        if (!controller.signal.aborted)
          clock.current.add(sent, performance.now(), response.serverNow, response.serverReceived);
      } catch {
        // The latest SSE snapshot remains the fallback if clock probes fail.
      } finally {
        if (!controller.signal.aborted)
          timer = window.setTimeout(() => void sample(), --initial > 0 ? 250 : 15_000);
      }
    }
    void sample();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [connected, path]);

  const version = snapshot?.video?.version;
  const revision = snapshot?.playback.revision;
  const playing = snapshot?.playback.playing;
  const holdUntil = snapshot?.playback.buffering?.length ? snapshot.playback.changedAt : undefined;
  const startAt = snapshot?.playback.playing ? snapshot.playback.changedAt : undefined;
  const waitingForMe = !!snapshot?.playback.buffering?.includes(snapshot.participantId);
  const groupPlayback = (snapshot?.participants.length ?? 0) > 1;
  useEffect(() => {
    const element = video.current;
    if (
      !element ||
      !connected ||
      !playing ||
      (!groupPlayback && !waitingForMe) ||
      blocked ||
      version === undefined ||
      revision === undefined
    )
      return;
    return observeBuffering(
      element,
      (waiting) => {
        // Preserve waiting -> ready order even when the first POST is slow.
        bufferQueue.current = bufferQueue.current.then(async () => {
          if (
            !live.current ||
            current.current?.playback.revision !== revision ||
            current.current.video?.version !== version
          )
            return;
          await api(
            `${path}/playback/buffering`,
            'POST',
            {
              waiting,
              version,
              expectedPlaybackRevision: revision,
            },
            AbortSignal.timeout(3000),
          ).catch(() => undefined);
        });
      },
      waitingForMe,
    );
  }, [connected, playing, blocked, path, revision, version, waitingForMe, groupPlayback]);

  const startLocal = useCallback((element: HTMLVideoElement) => {
    void element
      .play()
      .then(() => {
        if (video.current === element) setBlocked(false);
      })
      .catch((failure: unknown) => {
        // pause() and changing the source can interrupt a pending play().
        if (
          video.current === element &&
          failure instanceof Error &&
          failure.name === 'NotAllowedError'
        )
          setBlocked(true);
      });
  }, []);

  const synchronize = useCallback(() => {
    const element = video.current;
    const state = current.current;
    if (
      !live.current ||
      !element ||
      !state?.video?.ready ||
      element.readyState < 1 ||
      command.current ||
      !(element.getAttribute('data-film-src') ?? element.getAttribute('src'))?.endsWith(
        `?v=${state.video.version}`,
      )
    )
      return;
    const localNow = performance.now();
    const now = clock.current.now(localNow, state.serverNow + localNow - received.current);
    const plan = playbackPlan(state.playback, now, element, realign.current);
    realign.current = false;
    if (!plan.play && !element.paused) element.pause();
    if (plan.seek) element.currentTime = plan.target;
    if (element.playbackRate !== plan.rate) element.playbackRate = plan.rate;
    if (plan.play && !element.ended && element.paused && !blocked) startLocal(element);
  }, [blocked, startLocal]);
  useEffect(() => {
    synchronize();
  }, [snapshot, connected, synchronize]);
  useEffect(() => {
    const state = current.current;
    if (!connected || startAt === undefined || !state) return;
    const localNow = performance.now();
    const now = clock.current.now(localNow, state.serverNow + localNow - received.current);
    const remaining = startAt - now;
    if (remaining <= 0) return;
    const timeout = window.setTimeout(() => {
      if (holdUntil === startAt) setExpiredHold(startAt);
      synchronize();
    }, remaining);
    return () => window.clearTimeout(timeout);
  }, [connected, holdUntil, startAt, synchronize]);
  useEffect(() => {
    if (!connected) return;
    const timer = window.setInterval(synchronize, 200);
    return () => window.clearInterval(timer);
  }, [connected, synchronize]);

  async function control(playing: boolean, at?: number, completed = false) {
    const element = video.current;
    const state = current.current;
    if (
      !element ||
      !state?.video?.ready ||
      !(element.getAttribute('data-film-src') ?? element.getAttribute('src'))?.endsWith(
        `?v=${state.video.version}`,
      )
    )
      return;
    if (!live.current) return;
    const version = state.video.version;
    if (command.current) {
      if (completed) completionPending.current = true;
      return;
    }
    command.current = true;
    setBusy(true);
    setError('');
    const next = Math.max(0, Math.min(element.duration || 0, at ?? element.currentTime));
    // A user gesture can unlock autoplay, but the authoritative scheduled
    // anchor controls actual start. Pause locally until the command settles.
    if (at !== undefined) element.currentTime = next;
    element.playbackRate = 1;
    if (playing && element.paused) startLocal(element);
    element.pause();
    try {
      const updated = await api<Snapshot>(
        `${path}/playback`,
        'POST',
        {
          playing,
          position: next,
          completed,
          scheduled: playing,
          version,
          expectedPlaybackRevision: state.playback.revision,
        },
        AbortSignal.timeout(8000),
      );
      accept(updated);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        try {
          accept(await api<Snapshot>(path));
          setError('The room changed while your command was being sent. Latest state restored.');
        } catch (refreshError) {
          report(refreshError);
        }
      } else {
        report(error);
      }
    } finally {
      command.current = false;
      realign.current = true;
      setBusy(false);
      const shouldComplete = completionPending.current;
      completionPending.current = false;
      if (
        shouldComplete &&
        !completed &&
        current.current?.video?.version === version &&
        video.current?.ended
      )
        void control(false, undefined, true);
      else synchronize();
    }
  }

  function isCommandPending() {
    return command.current;
  }

  function beginQueueCommand() {
    if (command.current) return false;
    command.current = true;
    return true;
  }

  function finishQueueCommand(version: number | undefined) {
    command.current = false;

    if (completionPending.current) {
      completionPending.current = false;

      if (current.current?.video?.version === version && video.current?.ended) {
        void control(false, undefined, true);
      }
    }

    synchronize();
  }

  function setLocalVolume(value: number, silence: boolean) {
    const element = video.current;

    if (element) {
      element.volume = value;
      element.muted = silence;
    }
  }

  function unlock() {
    const element = video.current;
    if (!element || !live.current) return;
    void element
      .play()
      .then(() => {
        setBlocked(false);
        if (!live.current || !current.current?.playback.playing) element.pause();
        synchronize();
      })
      .catch(() => setBlocked(true));
  }

  return {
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
  };
}
