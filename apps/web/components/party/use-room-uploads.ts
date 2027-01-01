'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';
import { api, chunkSize, videoFingerprint, videoType, type Snapshot } from './protocol';

type Options = {
  path: string;
  current: RefObject<Snapshot | null>;
  accept: (snapshot: Snapshot) => boolean;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  setError: (message: string) => void;
  report: (error: unknown) => void;
};

// Active and playlist uploads share locks to prevent overlapping reservations.
export function useRoomUploads({
  path,
  current,
  accept,
  busy,
  setBusy,
  setError,
  report,
}: Options) {
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [queueUploading, setQueueUploading] = useState('');
  const queueLock = useRef(false);
  const uploadLock = useRef(false);
  const uploadAbort = useRef<AbortController | null>(null);

  useEffect(() => () => uploadAbort.current?.abort(), []);

  async function upload(file: File) {
    if (uploadLock.current || queueLock.current) return;
    uploadLock.current = true;
    const controller = new AbortController();
    uploadAbort.current = controller;
    setUploading(true);
    setError('');
    try {
      const type = videoType(file.name);
      if (!type || file.size < 1 || file.size > 5 * 1024 ** 3)
        throw new Error('Choose an MP4, WebM or MKV file up to 5 GiB.');
      const state = await api<Snapshot>(
        `${path}/video`,
        'POST',
        {
          name: file.name,
          size: file.size,
          type,
          fingerprint: await videoFingerprint(file),
        },
        controller.signal,
      );
      accept(state);
      if (!state.video) throw new Error('Video reservation is missing.');
      const version = state.video.version;
      let offset = state.video.uploaded;
      setProgress(offset / file.size);
      while (offset < file.size) {
        const chunk = file.slice(offset, offset + chunkSize);
        const response = await fetch(`${path}/video?offset=${offset}&v=${version}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: chunk,
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('Upload interrupted. Select the same file to resume.');
        const result = (await response.json()) as { uploaded: number };
        if (result.uploaded !== offset + chunk.size) throw new Error('Unexpected upload offset.');
        offset = result.uploaded;
        setProgress(offset / file.size);
      }
      accept(await api<Snapshot>(path, 'GET', undefined, controller.signal));
    } catch (error) {
      if (!controller.signal.aborted) report(error);
    } finally {
      if (uploadAbort.current === controller) uploadAbort.current = null;
      uploadLock.current = false;
      setUploading(false);
    }
  }

  async function cancelUpload() {
    const state = current.current;
    if (
      !state?.permissions.manageMedia ||
      !state.video ||
      state.video.ready ||
      state.video.uploaded >= state.video.size ||
      busy
    )
      return;
    if (!window.confirm('Cancel the current upload and remove its partial file?')) return;
    uploadAbort.current?.abort();
    setBusy(true);
    setError('');
    try {
      accept(await api<Snapshot>(`${path}/video?v=${state.video.version}`, 'DELETE'));
      setProgress(0);
    } catch (error) {
      report(error);
    } finally {
      setBusy(false);
    }
  }

  async function enqueue(files: File[]) {
    if (uploadLock.current || queueLock.current || !files.length) return;
    queueLock.current = true;
    setError('');
    try {
      for (const file of files) {
        setQueueUploading(file.name);
        const type = videoType(file.name);
        if (!type || file.size < 1 || file.size > 5 * 1024 ** 3)
          throw new Error('Choose MP4, WebM or MKV files up to 5 GiB each.');
        const item = await api<{ id: string; uploaded: number }>(`${path}/queue`, 'POST', {
          name: file.name,
          size: file.size,
          type,
          fingerprint: await videoFingerprint(file),
        });
        let offset = item.uploaded;
        accept(await api<Snapshot>(path));
        while (offset < file.size) {
          const chunk = file.slice(offset, offset + chunkSize);
          const response = await fetch(`${path}/queue/${item.id}?offset=${offset}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: chunk,
          });
          if (!response.ok)
            throw new Error('Upload interrupted. Add the same file again to resume.');
          const result = (await response.json()) as { uploaded: number };
          if (result.uploaded !== offset + chunk.size) throw new Error('Unexpected upload offset.');
          offset = result.uploaded;
        }
        const state = await api<Snapshot>(path);
        accept(state);
        // Adding a batch to an empty room loads the first uploaded film; the
        // remaining files continue uploading while that film is available.
        const first = state.queue[0];
        if (!state.video && first && first.uploaded === first.size) {
          accept(
            await api<Snapshot>(`${path}/queue/select`, 'POST', {
              id: first.id,
              version: state.videoVersion ?? 0,
            }),
          );
        }
      }
    } catch (error) {
      report(error);
    } finally {
      queueLock.current = false;
      setQueueUploading('');
    }
  }

  return {
    uploading,
    progress,
    queueUploading,
    uploadLock,
    queueLock,
    upload,
    cancelUpload,
    enqueue,
  };
}
