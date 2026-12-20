import { api, ApiError, type Snapshot } from './protocol';

type Handlers = {
  accept: (snapshot: Snapshot) => boolean;
  connection: (live: boolean) => void;
  ended: (message: string) => void;
};

// The server sends a full snapshot every two seconds. An open socket alone
// cannot establish that the local playhead is still authoritative.
export function followRoom(path: string, handlers: Handlers) {
  let stream: EventSource | undefined;
  let timer: number | undefined;
  let retryMs = 1000;
  let disposed = false;
  let probe: AbortController | undefined;

  function reset() {
    window.clearTimeout(timer);
    stream?.close();
    stream = undefined;
    probe?.abort();
    probe = undefined;
  }

  function retry() {
    reset();
    handlers.connection(false);
    timer = window.setTimeout(connect, retryMs);
    retryMs = Math.min(8000, retryMs * 2);
    // EventSource hides HTTP status codes. Confirm a terminal session error
    // separately, without treating a failed network request as a lost room.
    const request = new AbortController();
    probe = request;
    void api<Snapshot>(path, 'GET', undefined, request.signal).catch((error: unknown) => {
      if (request.signal.aborted || !(error instanceof ApiError)) return;
      if ([401, 403, 404, 410].includes(error.status)) {
        dispose();
        handlers.ended(
          error.status === 401 || error.status === 403
            ? 'Your room membership is no longer active.'
            : 'This room has ended or expired.',
        );
      }
    });
  }

  function watch() {
    window.clearTimeout(timer);
    timer = window.setTimeout(retry, 8000);
  }

  function connect() {
    if (disposed) return;
    reset();
    const source = new EventSource(`${path}/events`);
    stream = source;
    watch();
    source.onmessage = (event: MessageEvent<string>) => {
      if (source !== stream) return;
      let state: Snapshot;
      try {
        state = JSON.parse(event.data) as Snapshot;
      } catch {
        return;
      }
      if (
        !state?.playback ||
        !Number.isFinite(state.serverNow) ||
        !Number.isInteger(state.revision)
      )
        return;
      if (!handlers.accept(state)) return;
      retryMs = 1000;
      watch();
      handlers.connection(true);
    };
    source.onerror = () => {
      if (source === stream) retry();
    };
  }

  function offline() {
    reset();
    handlers.connection(false);
  }

  function dispose() {
    disposed = true;
    reset();
    window.removeEventListener('online', connect);
    window.removeEventListener('offline', offline);
  }

  window.addEventListener('online', connect);
  window.addEventListener('offline', offline);
  connect();
  return dispose;
}
