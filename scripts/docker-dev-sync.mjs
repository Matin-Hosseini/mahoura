import { spawnSync } from 'node:child_process';
import { compose } from './ops-helpers.mjs';

// Temporary, registry-free development deployment using existing images.
// The Compose model is recreated so new environment and healthcheck settings
// take effect. Named data volumes are never removed.
const tag = spawnSync('docker', ['tag', 'mahoura-api:dev', 'mahoura-media-worker:dev'], {
  stdio: 'inherit',
});
if (tag.error) throw tag.error;
if (tag.status !== 0) throw new Error('Existing development API image is required.');

compose('dev', [
  'up',
  '--no-start',
  '--no-build',
  '--pull',
  'never',
  '--force-recreate',
  '--no-deps',
  'web',
  'api',
  'media-worker',
]);
for (const service of ['api', 'media-worker']) {
  compose('dev', ['cp', './apps/api/src/.', `${service}:/workspace/apps/api/src/`]);
  compose('dev', ['cp', './packages/party-contracts', `${service}:/workspace/packages/`]);
}
for (const folder of ['app', 'components', 'lib', 'public']) {
  compose('dev', ['cp', `./apps/web/${folder}/.`, `web:/workspace/apps/web/${folder}/`]);
}
compose('dev', ['cp', './packages/party-contracts', 'web:/workspace/packages/']);
compose('dev', [
  'up',
  '-d',
  '--no-build',
  '--pull',
  'never',
  '--no-recreate',
  '--wait',
  '--wait-timeout',
  '300',
  'web',
  'api',
  'media-worker',
]);
console.log('Development source synchronized; images remain unchanged.');
