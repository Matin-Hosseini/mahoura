import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const mode = process.argv[2] ?? 'dev';
assert(['dev', 'prod'].includes(mode), 'Use dev or prod.');
const root = fileURLToPath(new URL('../', import.meta.url));
const base = `http://127.0.0.1:${mode === 'dev' ? 3000 : 8080}/api/party/rooms`;

async function request(path, status, options = {}) {
  const response = await fetch(base + path, { ...options, signal: AbortSignal.timeout(30000) });
  assert.equal(response.status, status, `${options.method ?? 'GET'} ${path}`);
  return response;
}

function checkObject(key, exists) {
  const script = `
    import { S3Client, HeadObjectCommand } from '@aws-sdk/client-s3';
    import { access } from 'node:fs/promises';
    const [key, expected] = process.argv.slice(1);
    const client = new S3Client({
      endpoint:process.env.PARTY_S3_ENDPOINT,region:process.env.PARTY_S3_REGION,forcePathStyle:true,
      credentials:{accessKeyId:process.env.PARTY_S3_ACCESS_KEY,secretAccessKey:process.env.PARTY_S3_SECRET_KEY}
    });
    let head;
    try {
      head = await client.send(new HeadObjectCommand({Bucket:process.env.PARTY_S3_BUCKET,Key:key}));
    } catch (error) {
      if (error?.$metadata?.httpStatusCode !== 404) throw error;
    } finally { client.destroy(); }
    if (Boolean(head) !== (expected === 'true')) throw new Error('Unexpected object presence');
    if (expected === 'true') {
      const local = process.env.PARTY_MEDIA_DIR + '/' + key.split('/').at(-1);
      const present = await access(local).then(()=>true,()=>false);
      if (present) throw new Error('Completed upload still exists in local staging');
    }
  `;
  const result = spawnSync(
    'docker',
    [
      'compose',
      '--env-file',
      `.env.${mode}`,
      '-f',
      `compose.${mode}.yaml`,
      'exec',
      '-T',
      '-w',
      mode === 'dev' ? '/workspace/apps/api' : '/app',
      'api',
      'node',
      '--input-type=module',
      '-e',
      script,
      key,
      String(exists),
    ],
    { cwd: root, encoding: 'utf8', timeout: 30000 },
  );
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
}

const created = await request('', 201, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ name: 'Object Storage Smoke' }),
});
const cookie = created.headers.get('set-cookie')?.split(';')[0];
assert(cookie);
const room = `/${(await created.json()).id}`;
const headers = { Cookie: cookie };
let closed = false;
try {
  const sample = Buffer.concat([
    Buffer.from([0, 0, 0, 16]),
    Buffer.from('ftypisom'),
    Buffer.alloc(4),
  ]);
  const reserved = await request(`${room}/video`, 200, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'storage-smoke.mp4',
      type: 'video/mp4',
      size: sample.length,
      fingerprint: createHash('sha256')
        .update(Buffer.concat([sample, sample]))
        .digest('hex'),
    }),
  });
  const { version } = (await reserved.json()).video;
  const path = `${room}/video?v=${version}`;
  const key = `media/${room.slice(1)}${version ? `.${version}` : ''}.video`;
  await request(`${path}&offset=0`, 200, {
    method: 'PUT',
    headers: { ...headers, 'Content-Type': 'application/octet-stream' },
    body: sample,
  });
  checkObject(key, true);
  await request(path, 401);
  const ranged = await request(path, 206, { headers: { ...headers, Range: 'bytes=4-7' } });
  assert.equal(await ranged.text(), 'ftyp');
  assert.equal(ranged.headers.get('content-range'), `bytes 4-7/${sample.length}`);
  const head = await request(path, 200, { method: 'HEAD', headers });
  assert.equal(Number(head.headers.get('content-length')), sample.length);
  await request(path, 416, { headers: { ...headers, Range: 'bytes=9999-' } });
  await request(room, 200, { method: 'DELETE', headers });
  closed = true;
  checkObject(key, false);
  console.log(
    `${mode}: MinIO object persistence, local staging cleanup, authenticated ranges and deletion OK.`,
  );
} finally {
  if (!closed) await request(room, 200, { method: 'DELETE', headers }).catch(() => undefined);
}
