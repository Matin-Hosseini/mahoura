'use client';

import { useSyncExternalStore } from 'react';

const preferenceKey = 'mahoura:ambient-light';
const preferenceEvent = 'mahoura:ambient-light-change';
const motionQuery = '(prefers-reduced-motion: reduce)';
let fallbackPreference: boolean | undefined;

function getPreference() {
  try {
    const stored = window.localStorage.getItem(preferenceKey);
    if (stored === 'on' || stored === 'off') return stored === 'on';
  } catch {
    // Storage can be unavailable in private or restricted browser contexts.
  }
  return fallbackPreference ?? !(window.matchMedia?.(motionQuery).matches ?? false);
}

function subscribePreference(listener: () => void) {
  const motion = window.matchMedia?.(motionQuery);
  window.addEventListener('storage', listener);
  window.addEventListener(preferenceEvent, listener);
  motion?.addEventListener('change', listener);
  return () => {
    window.removeEventListener('storage', listener);
    window.removeEventListener(preferenceEvent, listener);
    motion?.removeEventListener('change', listener);
  };
}

function setPreference(enabled: boolean) {
  fallbackPreference = enabled;
  try {
    window.localStorage.setItem(preferenceKey, enabled ? 'on' : 'off');
  } catch {
    // Keep the preference for this page even when storage is disabled.
  }
  window.dispatchEvent(new Event(preferenceEvent));
}

export function useAmbientPreference() {
  const enabled = useSyncExternalStore(subscribePreference, getPreference, () => false);
  return [enabled, setPreference] as const;
}

// Paint a tiny, blurred copy of the decoded frame. No pixel readback, extra video
// element, network requests or React renders are required for animation.
export function startAmbientLighting(video: HTMLVideoElement, canvas: HTMLCanvasElement) {
  canvas.width = 32;
  canvas.height = 18;
  const context = canvas.getContext('2d');
  if (!context) return;

  const motion = window.matchMedia?.(motionQuery);
  let timer: number | undefined;
  let buffering = false;
  let disposed = false;
  const outsideFullscreen = () =>
    !!document.fullscreenElement && !document.fullscreenElement.contains(canvas);
  const cancel = () => {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
  };
  const clear = () => context.clearRect(0, 0, canvas.width, canvas.height);
  const paint = () => {
    if (disposed || document.hidden || video.readyState < 2 || !video.videoWidth) return;
    try {
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
    } catch {
      // A frame may become unavailable while the source changes.
      clear();
    }
  };
  const tick = () => {
    cancel();
    if (disposed || document.hidden || outsideFullscreen()) return;
    paint();
    if (!video.paused && !video.ended && !video.seeking && !buffering && !motion?.matches) {
      timer = window.setTimeout(tick, 160);
    }
  };
  const wait = () => {
    buffering = true;
    cancel();
  };
  const resume = () => {
    buffering = false;
    tick();
  };
  const reset = () => {
    cancel();
    buffering = false;
    clear();
  };
  const listeners = [
    ['loadeddata', resume],
    ['playing', resume],
    ['canplay', resume],
    ['pause', tick],
    ['ended', tick],
    ['seeked', tick],
    ['seeking', cancel],
    ['waiting', wait],
    ['emptied', reset],
    ['error', reset],
  ] as const;
  for (const [event, listener] of listeners) video.addEventListener(event, listener);
  document.addEventListener('visibilitychange', tick);
  document.addEventListener('fullscreenchange', tick);
  motion?.addEventListener('change', tick);
  tick();

  return () => {
    disposed = true;
    cancel();
    for (const [event, listener] of listeners) video.removeEventListener(event, listener);
    document.removeEventListener('visibilitychange', tick);
    document.removeEventListener('fullscreenchange', tick);
    motion?.removeEventListener('change', tick);
    clear();
  };
}
