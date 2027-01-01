'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type Snapshot } from './protocol';

type Options = {
  path: string;
  snapshot: Snapshot | null;
  setError: (message: string) => void;
  report: (error: unknown) => void;
};

export function useRoomChat({ path, snapshot, setError, report }: Options) {
  const [message, setMessage] = useState('');
  const messages = useRef<HTMLDivElement>(null);
  const followChat = useRef(true);
  const typingActive = useRef(false);
  const typingLastSent = useRef(0);
  const typingTimer = useRef<number | null>(null);
  const typingQueue = useRef<Promise<void>>(Promise.resolve());
  const typingSequence = useRef(0);

  const publishTyping = useCallback(
    (typing: boolean) => {
      // Serialize requests, but discard superseded signals that have not started yet.
      const sequence = ++typingSequence.current;
      typingQueue.current = typingQueue.current
        .catch(() => undefined)
        .then(async () => {
          if (sequence !== typingSequence.current) return;
          await api<{ ok: boolean }>(
            `${path}/typing`,
            'POST',
            { typing },
            AbortSignal.timeout(2000),
          );
        })
        .catch(() => undefined);
    },
    [path],
  );
  const stopTyping = useCallback(() => {
    if (typingTimer.current !== null) window.clearTimeout(typingTimer.current);
    typingTimer.current = null;
    if (!typingActive.current) return;
    typingActive.current = false;
    publishTyping(false);
  }, [publishTyping]);
  const updateTyping = useCallback(
    (value: string) => {
      if (!value.trim()) {
        stopTyping();
        return;
      }
      const now = Date.now();
      if (!typingActive.current || now - typingLastSent.current >= 1600) {
        typingActive.current = true;
        typingLastSent.current = now;
        publishTyping(true);
      }
      if (typingTimer.current !== null) window.clearTimeout(typingTimer.current);
      typingTimer.current = window.setTimeout(stopTyping, 2400);
    },
    [publishTyping, stopTyping],
  );

  useEffect(() => () => stopTyping(), [stopTyping]);

  const lastChat = snapshot?.chat.at(-1)?.id;
  const typingNames = snapshot
    ? snapshot.participants
        .filter(
          (participant) =>
            participant.id !== snapshot.participantId &&
            snapshot.typing.participants.includes(participant.id),
        )
        .map((participant) => participant.name)
    : [];
  const typingKey = typingNames.join('|');
  useEffect(() => {
    const list = messages.current;
    if (list && followChat.current) list.scrollTop = list.scrollHeight;
  }, [lastChat, typingKey]);

  function updateChatScroll(list: HTMLDivElement) {
    followChat.current = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
  }

  async function send(kind: 'chat' | 'reaction', content: string) {
    if (kind === 'chat') stopTyping();
    setError('');
    try {
      if (kind === 'chat') await typingQueue.current;
      await api(`${path}/${kind}`, 'POST', { content });
      if (kind === 'chat') setMessage((previous) => (previous === content ? '' : previous));
    } catch (error) {
      report(error);
    }
  }

  return {
    message,
    setMessage,
    messages,
    updateChatScroll,
    typingNames,
    stopTyping,
    updateTyping,
    send,
  };
}
