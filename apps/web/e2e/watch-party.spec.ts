import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Run from apps/web. The synthetic purple clip is not a real movie.
const base = 'http://localhost:3000';
const clip = Buffer.from(
  readFileSync(resolve(process.cwd(), 'e2e/fixtures/sample.webm.b64'), 'utf8'),
  'base64',
);

test('two browsers watch, pause, chat and react together', async ({ browser }) => {
  const hostContext = await browser.newContext();
  const guestContext = await browser.newContext();
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();
  try {
    await host.goto(base);
    await host.getByLabel('Your name').fill('Host');
    await host.getByRole('button', { name: 'Create a room' }).click();
    await expect(host.getByText('Live room')).toBeVisible();
    await expect(host.getByRole('link', { name: 'MaHoura home' })).toBeVisible();
    const link = await host.getByLabel('Invitation link').inputValue();
    await guest.goto(link);
    await expect(guest.getByRole('link', { name: 'MaHoura home' })).toBeVisible();
    await guest.getByLabel('Your name').fill('Guest');
    await guest.getByRole('button', { name: 'Join private room' }).click();
    await expect(guest.getByText('Live room')).toBeVisible();
    await host
      .getByLabel('Choose current film')
      .setInputFiles({ name: 'sample.webm', mimeType: 'video/webm', buffer: clip });
    await expect(host.locator('video')).toBeVisible();
    await expect(guest.locator('video')).toBeVisible();
    await expect(guest.getByRole('slider', { name: 'Seek position' })).toBeEnabled();
    await expect
      .poll(() =>
        host.locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
          const context = canvas.getContext('2d');
          return context?.getImageData(16, 9, 1, 1).data[3] ?? 0;
        }),
      )
      .toBeGreaterThan(0);
    const ambient = guest.getByRole('button', { name: 'Ambient lighting' });
    await ambient.click();
    await expect(ambient).toHaveAttribute('aria-pressed', 'false');
    await expect(host.getByRole('button', { name: 'Ambient lighting' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await guest.getByRole('button', { name: 'Play', exact: true }).click();
    await expect
      .poll(() => guest.locator('video').evaluate((element: HTMLVideoElement) => element.paused))
      .toBe(false);
    await expect
      .poll(() => host.locator('video').evaluate((element: HTMLVideoElement) => element.paused))
      .toBe(false);
    await expect
      .poll(async () => {
        const times = await Promise.all(
          [host, guest].map((page) =>
            page.locator('video').evaluate((element: HTMLVideoElement) => element.currentTime),
          ),
        );
        return Math.abs((times[0] ?? 0) - (times[1] ?? 0));
      })
      .toBeLessThan(2);
    await guest.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect
      .poll(() => host.locator('video').evaluate((element: HTMLVideoElement) => element.paused))
      .toBe(true);
    await guest.getByRole('slider', { name: 'Seek position' }).fill('3');
    await expect
      .poll(() =>
        host.locator('video').evaluate((element: HTMLVideoElement) => element.currentTime),
      )
      .toBeCloseTo(3, 0);
    await host.getByRole('slider', { name: 'Seek position' }).fill('0');
    await expect
      .poll(() =>
        guest.locator('video').evaluate((element: HTMLVideoElement) => element.currentTime),
      )
      .toBeCloseTo(0, 0);
    // Subtitle files are local: choosing one never affects the other participant.
    await guest.getByRole('button', { name: 'Player settings' }).click();
    await guest.getByLabel('Choose subtitle file (.srt, .vtt)').setInputFiles({
      name: 'local.srt',
      mimeType: 'application/x-subrip',
      buffer: Buffer.from('1\n00:00:00,000 --> 00:00:05,000\nسلام MaHoura'),
    });
    await expect(guest.getByText('local.srt', { exact: true })).toBeVisible();
    await guest.getByRole('button', { name: 'Close player settings' }).click();
    await expect(guest.getByText('سلام MaHoura', { exact: true })).toBeVisible();
    await expect(host.getByText('سلام MaHoura', { exact: true })).toHaveCount(0);
    await guest.getByRole('button', { name: 'Subtitles', exact: true }).click();
    await expect(guest.getByText('سلام MaHoura', { exact: true })).toHaveCount(0);
    await guest.getByLabel('Chat message').fill('Watching together!');
    await expect(host.getByText('Guest is typing…')).toBeVisible();
    await guest.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(host.getByText('Watching together!')).toBeVisible();
    await expect(host.getByText('Guest is typing…')).not.toBeVisible();
    // Local view changes must not remount the film or discard chat drafts/messages.
    const player = host.getByRole('region', { name: 'Video player: sample.webm' });
    const before = await player.boundingBox();
    if (!before) throw new Error('Film player has no layout box.');
    await host.locator('video').evaluate((element) => {
      element.dataset.layoutCheck = 'original';
    });
    await host.getByLabel('Chat message').fill('Unsent draft');
    await host.getByRole('button', { name: 'Hide chat' }).click();
    await expect(host.getByRole('region', { name: 'Room chat' })).not.toBeVisible();
    await expect(guest.getByRole('region', { name: 'Room chat' })).toBeVisible();
    await guest.getByLabel('Chat message').fill('A message while chat is hidden');
    await guest.getByRole('button', { name: 'Send', exact: true }).click();
    await host.getByRole('button', { name: 'Show chat' }).click();
    await expect(host.getByText('A message while chat is hidden')).toBeVisible();
    await expect(host.getByLabel('Chat message')).toHaveValue('Unsent draft');
    await host.getByLabel('Chat message').fill('');
    await host.getByRole('button', { name: 'Cinema focus' }).click();
    await expect(host.getByRole('button', { name: 'Theater mode' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(host.getByRole('region', { name: 'Playlist' })).not.toBeVisible();
    await expect(host.getByRole('region', { name: 'Private call' })).toBeVisible();
    await expect(guest.getByRole('region', { name: 'Playlist' })).toBeVisible();
    const wide = await player.boundingBox();
    if (!wide) throw new Error('Focused player has no layout box.');
    expect(wide.width).toBeGreaterThan(before.width);
    await expect(host.locator('video')).toHaveAttribute('data-layout-check', 'original');
    await host.getByRole('button', { name: 'Theater mode' }).click();
    await expect(host.getByRole('button', { name: 'Cinema focus' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await expect(host.getByRole('region', { name: 'Room chat' })).toBeVisible();
    await expect(host.getByRole('region', { name: 'Playlist' })).toBeVisible();
    await host.getByRole('button', { name: 'Send ❤️ reaction' }).click();
    await expect(guest.locator('span').filter({ hasText: /^❤️$/ })).toBeVisible();
    await guest.reload();
    await expect(guest.getByText('Live room')).toBeVisible();
    await expect(guest.getByText('Watching together!')).toBeVisible();
    await expect(guest.getByRole('button', { name: 'Ambient lighting' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    const firstSource = await host.locator('video').getAttribute('src');
    await host.getByLabel('Add films to playlist').setInputFiles([
      { name: 'second.webm', mimeType: 'video/webm', buffer: clip },
      { name: 'third.webm', mimeType: 'video/webm', buffer: clip },
    ]);
    await expect(host.getByRole('button', { name: 'Load third.webm' })).toBeEnabled();
    await expect(guest.getByText('third.webm')).toBeVisible();
    await host.getByRole('button', { name: 'Move third.webm up' }).click();
    await expect(guest.getByRole('listitem').first()).toContainText('third.webm');
    await host.getByRole('button', { name: 'Move second.webm up' }).click();
    await expect(guest.getByRole('listitem').first()).toContainText('second.webm');
    await host.getByRole('button', { name: 'Remove third.webm' }).click();
    await expect(guest.getByText('third.webm')).not.toBeVisible();
    await host.getByRole('button', { name: 'Play', exact: true }).click();
    await expect(guest.getByRole('heading', { name: 'second.webm' })).toBeVisible({
      timeout: 20_000,
    });
    await expect(guest.locator('video')).not.toHaveAttribute('src', firstSource ?? '');
    await expect(host.locator('video')).toBeVisible();
    await expect(guest.getByText('Watching together!')).toBeVisible();
  } finally {
    // Use the host session to clean up even if an assertion fails.
    const id = /\/room\/([0-9a-f-]+)/.exec(host.url())?.[1];
    if (id)
      await hostContext.request.delete(`${base}/api/party/rooms/${id}`).catch(() => undefined);
    await hostContext.close();
    await guestContext.close();
  }
});
