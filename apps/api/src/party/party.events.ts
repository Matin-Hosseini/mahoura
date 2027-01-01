import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import Redis from 'ioredis';
import { PartyTyping } from './party.typing';
import type { Role } from './party.protocol';

const PARTY_EVENTS_CHANNEL = 'mahoura:party:events:v1';

export class PartyEvents {
  private readonly logger = new Logger(PartyEvents.name);
  private readonly signals = new EventEmitter();
  private readonly instanceId = randomUUID();
  private readonly redisPublisher?: Redis;
  private readonly redisSubscriber?: Redis;
  readonly typing = new PartyTyping((id) => this.notify(id));

  constructor() {
    const { REDIS_HOST, REDIS_PASSWORD } = process.env;
    if (REDIS_HOST && REDIS_PASSWORD) {
      const redisOptions = {
        host: REDIS_HOST,
        port: Number(process.env.REDIS_PORT ?? 6379),
        password: REDIS_PASSWORD,
        lazyConnect: false,
        maxRetriesPerRequest: 1,
        retryStrategy: (times: number) => Math.min(times * 500, 5000),
      };
      const publisher = new Redis(redisOptions);
      const subscriber = new Redis(redisOptions);
      this.redisPublisher = publisher;
      this.redisSubscriber = subscriber;
      publisher.on('error', () => this.logger.warn('Party Redis publisher unavailable'));
      subscriber.on('error', () => this.logger.warn('Party Redis subscriber unavailable'));
      subscriber.on('message', (channel, payload) => {
        if (channel !== PARTY_EVENTS_CHANNEL) return;
        try {
          const message = JSON.parse(payload) as {
            roomId?: string;
            source?: string;
            type?: string;
            participantId?: string;
            role?: Role;
            typing?: boolean;
          };
          if (!message.roomId || message.source === this.instanceId) return;
          if (
            message.type === 'typing' &&
            typeof message.participantId === 'string' &&
            (message.role === 'host' || message.role === 'guest') &&
            typeof message.typing === 'boolean'
          ) {
            this.typing.set(
              message.roomId,
              message.participantId,
              message.role,
              message.typing,
              false,
            );
          }
          this.signals.emit(message.roomId);
        } catch {
          this.logger.warn('Ignored malformed party Redis notification');
        }
      });
      void subscriber.subscribe(PARTY_EVENTS_CHANNEL).catch(() => {
        this.logger.warn('Could not subscribe to party Redis notifications');
      });
    }
    this.signals.setMaxListeners(0);
  }

  notify(id: string) {
    this.signals.emit(id);
    if (this.redisPublisher) {
      const payload = JSON.stringify({ roomId: id, source: this.instanceId });
      void this.redisPublisher.publish(PARTY_EVENTS_CHANNEL, payload).catch(() => {
        this.logger.warn('Could not publish party room notification');
      });
    }
  }

  publishTyping(id: string, participantId: string, role: Role, typing: boolean) {
    if (!this.redisPublisher) return;
    void this.redisPublisher
      .publish(
        PARTY_EVENTS_CHANNEL,
        JSON.stringify({
          type: 'typing',
          roomId: id,
          source: this.instanceId,
          participantId,
          role,
          typing,
        }),
      )
      .catch(() => this.logger.warn('Could not publish party typing presence'));
  }
  subscribe(id: string, listener: () => void) {
    this.signals.on(id, listener);
    return () => {
      this.signals.off(id, listener);
    };
  }

  onShutdown(listener: () => void) {
    this.signals.on('shutdown', listener);
    return () => {
      this.signals.off('shutdown', listener);
    };
  }

  async destroy() {
    this.typing.clear();
    this.signals.emit('shutdown');
    this.signals.removeAllListeners();
    await Promise.all(
      [this.redisPublisher, this.redisSubscriber].filter(Boolean).map(async (client) => {
        try {
          await client!.quit();
        } catch {
          client!.disconnect();
        }
      }),
    );
  }
}
