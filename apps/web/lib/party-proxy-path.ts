const roomId = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';

const roomRoutes = [
  'join',
  'events',
  'clock',
  'video',
  'hls(?:/[0-9]{1,10}/(?:(?:master|low|high)\\.m3u8|(?:low|high)-[0-9]{5}\\.ts))?',
  'playback',
  'playback/buffering',
  'playback/auto-next',
  'chat',
  'reaction',
  'typing',
  'presence',
  'call/token',
  'leave',
  'moderation/lock',
  `queue(?:/(?:select|move|${roomId}))?`,
  `invites(?:/${roomId})?`,
  `participants/${roomId}(?:/(?:role|media))?`,
].join('|');

const allowedPartyProxyPath = new RegExp(`^rooms(?:/${roomId}(?:/(?:${roomRoutes}))?)?$`);

export function isAllowedPartyProxyPath(path: string): boolean {
  return allowedPartyProxyPath.test(path);
}
