import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const action = process.argv[2] ?? 'start';

if (!['start', 'off'].includes(action)) {
  throw new Error('Usage: node scripts/docker-prod-public.mjs [start|off]');
}

function tailscaleBinary() {
  const candidates = [
    process.env.TAILSCALE_BIN,
    ...(process.platform === 'win32'
      ? [
          join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Tailscale', 'tailscale.exe'),
          join(
            process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
            'Tailscale',
            'tailscale.exe',
          ),
          'tailscale.exe',
        ]
      : ['tailscale']),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (isAbsolute(candidate) && !existsSync(candidate)) continue;
    const result = spawnSync(candidate, ['version'], {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
      stdio: 'ignore',
    });
    if (!result.error && result.status === 0) return candidate;
  }

  return undefined;
}

function run(binary, args, { inherit = false } = {}) {
  const result = spawnSync(binary, args, {
    cwd: root,
    encoding: inherit ? undefined : 'utf8',
    windowsHide: true,
    stdio: inherit ? 'inherit' : 'pipe',
  });

  if (result.error) throw result.error;
  if (result.status !== 0) {
    const details = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
    throw new Error(details || `${binary} exited with code ${result.status}.`);
  }

  return result;
}

async function main() {
  const binary = tailscaleBinary();
  if (!binary) {
    throw new Error(
      'Tailscale CLI was not found. Install Tailscale on this Windows host, sign in, then retry. ' +
        'If it is installed in a custom location, set TAILSCALE_BIN to the full tailscale.exe path.',
    );
  }

  run(binary, ['status'], { inherit: true });

  if (action === 'off') {
    run(binary, ['funnel', '--bg', '--https=443', '8080', 'off'], { inherit: true });
    console.log('Mahoura public Funnel has been stopped.');
    return;
  }

  if (!existsSync(join(root, '.env.prod'))) {
    throw new Error('Missing .env.prod. Run "pnpm docker:env" first.');
  }
  const prodEnv = readFileSync(join(root, '.env.prod'), 'utf8');
  if (!/^PARTY_CREATE_KEY=[a-fA-F0-9]{64}\s*$/m.test(prodEnv)) {
    throw new Error(
      'Public access requires PARTY_CREATE_KEY set to a 64-digit random hex key in .env.prod. Recreate the production API before enabling Funnel.',
    );
  }

  let health;
  try {
    health = await fetch('http://127.0.0.1:8080/api/health', {
      signal: AbortSignal.timeout(7000),
    });
  } catch {
    throw new Error(
      'Production Web is not reachable on 127.0.0.1:8080. Run "pnpm docker:prod:up" first.',
    );
  }
  if (!health.ok) {
    throw new Error(
      `Production Web health check failed (${health.status}). Check the prod Compose logs.`,
    );
  }

  run(binary, ['funnel', '--bg', '--https=443', '8080'], { inherit: true });

  const status = run(binary, ['funnel', 'status']);
  const output = [status.stdout, status.stderr].filter(Boolean).join('\n');
  const match = output.match(/https:\/\/[a-z0-9.-]+\.ts\.net\/?/i);

  console.log(output.trim());
  if (!match) {
    throw new Error(
      'Funnel started, but its public URL was not found in the status output. ' +
        'Run "tailscale funnel status" to inspect it.',
    );
  }

  console.log('\nMahoura public URL:');
  console.log(match[0]);
  console.log('\nOpen this URL, create a room, then use Copy invite inside the room.');
}

main().catch((error) => {
  console.error(`Public deployment failed: ${error.message}`);
  process.exitCode = 1;
});
