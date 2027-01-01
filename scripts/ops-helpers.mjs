import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

export function compose(mode, args) {
  if (!['dev', 'prod'].includes(mode)) throw new Error('Use dev or prod.');
  const result = spawnSync(
    'docker',
    ['compose', '--env-file', `.env.${mode}`, '-f', `compose.${mode}.yaml`, ...args],
    { cwd: root, encoding: 'utf8', timeout: 420_000 },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Compose failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

export async function eventually(action, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    try {
      return await action();
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await delay(500);
    }
  }
}

export async function roomRequest(path, { method = 'GET', cookie, json, body, status = 200 } = {}) {
  const response = await fetch(`http://127.0.0.1:3000/api/party/rooms${path}`, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/octet-stream' } : {}),
    },
    body: json !== undefined ? JSON.stringify(json) : body,
    signal: AbortSignal.timeout(15_000),
  });
  if (!(Array.isArray(status) ? status : [status]).includes(response.status)) {
    await response.body?.cancel();
    throw new Error(`${method}: expected HTTP ${status}, received ${response.status}`);
  }
  return response;
}

export function sessionCookie(response) {
  const value = response.headers.get('set-cookie')?.split(';')[0];
  if (!value) throw new Error('Room session cookie is missing.');
  return value;
}
