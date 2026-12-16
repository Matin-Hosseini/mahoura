import { targetPosition, type Snapshot } from './protocol';

export function playbackPlan(
  state: Snapshot['playback'],
  now: number,
  video: Pick<HTMLVideoElement, 'duration' | 'currentTime' | 'readyState' | 'seeking'>,
  align: boolean,
) {
  const target = targetPosition(state, now, video.duration);
  const drift = target - video.currentTime;
  const distance = Math.abs(drift);
  const holding = !!state.buffering?.length && now < state.changedAt;
  const play = state.playing && !holding;
  // Do not repeatedly seek into an empty buffer. An explicit seek or a new
  // room anchor still takes priority, including during a group hold.
  const loading = video.readyState < 3 || video.seeking;
  const seek = align || !play ? distance > 0.15 : !loading && distance > 1.25;
  const correct = play && !seek && !loading && distance > 0.12;
  return { play, target, seek, rate: correct ? 1 + Math.sign(drift) * 0.04 : 1 };
}

export function observeBuffering(
  video: HTMLVideoElement,
  report: (waiting: boolean) => void,
  alreadyWaiting: boolean,
) {
  let timer: number | undefined;
  let reported = alreadyWaiting;
  function ready() {
    window.clearTimeout(timer);
    timer = undefined;
    if (reported) report(false);
    reported = false;
  }
  function waiting() {
    if (reported || timer !== undefined || video.paused || video.ended) return;
    timer = window.setTimeout(() => {
      timer = undefined;
      if (video.readyState >= 3 || video.ended || video.error) return;
      reported = true;
      report(true);
    }, 850);
  }
  video.addEventListener('waiting', waiting);
  video.addEventListener('canplay', ready);
  video.addEventListener('playing', ready);
  video.addEventListener('error', ready);
  // A stall may have started before the play acknowledgement or reconnect.
  if (video.readyState >= 3 || video.error) ready();
  else waiting();
  return () => {
    window.clearTimeout(timer);
    video.removeEventListener('waiting', waiting);
    video.removeEventListener('canplay', ready);
    video.removeEventListener('playing', ready);
    video.removeEventListener('error', ready);
  };
}
