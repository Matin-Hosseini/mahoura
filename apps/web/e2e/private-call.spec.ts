import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Synthetic camera and microphone: never request physical devices in automation.
test.use({
  launchOptions: {
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  },
});
const base = 'http://localhost:3000';
const clip = Buffer.from(
  readFileSync(resolve(process.cwd(), 'e2e/fixtures/sample.webm.b64'), 'utf8'),
  'base64',
);

test('private lounge connects on room entry and keeps devices opt-in during film changes', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const hostContext = await browser.newContext({ permissions: ['microphone', 'camera'] });
  const guestContext = await browser.newContext({ permissions: ['microphone', 'camera'] });
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();
  try {
    await host.goto(base);
    await host.getByLabel('Your name').fill('Host');
    await host.getByRole('button', { name: 'Create a room' }).click();
    await expect(host.getByText('Live room')).toBeVisible();

    const roomId = /\/room\/([0-9a-f-]+)/.exec(host.url())?.[1];
    if (!roomId) throw new Error('Host room URL is missing its room ID.');
    const invite = await host.evaluate(async (id) => {
      const response = await fetch(`/api/party/rooms/${id}`);
      if (!response.ok) throw new Error('Could not read the room invitation.');
      return (await response.json()).invite as string;
    }, roomId);

    await guest.goto(`${base}/room/${roomId}#invite=${invite}`);
    await guest.getByLabel('Your name').fill('Guest');
    await guest.getByRole('button', { name: 'Join private room' }).click();
    await expect(guest.getByText('Live room')).toBeVisible();

    for (const page of [host, guest]) {
      await expect(page.getByRole('button', { name: 'Turn microphone on' })).toHaveAttribute(
        'aria-pressed',
        'false',
      );
      await expect(page.getByRole('button', { name: 'Turn camera on' })).toHaveAttribute(
        'aria-pressed',
        'false',
      );
      await expect(page.getByRole('button', { name: 'Turn microphone on' })).toBeEnabled();
      await expect(page.getByRole('button', { name: 'Turn camera on' })).toBeEnabled();
      await expect(
        page.getByRole('button', { name: /Start call|Join call|Leave call/ }),
      ).toHaveCount(0);
    }

    await expect(host.getByText('Ready to talk')).toBeVisible({ timeout: 30_000 });
    await expect(guest.getByText('Ready to talk')).toBeVisible({ timeout: 30_000 });

    for (const page of [host, guest]) {
      await page.getByRole('button', { name: 'Turn microphone on' }).click();
      await expect(page.getByRole('button', { name: 'Turn microphone off' })).toBeVisible();
      await page.getByRole('button', { name: 'Turn camera on' }).click();
      await expect(page.getByRole('button', { name: 'Turn camera off' })).toBeVisible();
    }

    for (const [page, partner] of [
      [host, 'Guest'],
      [guest, 'Host'],
    ] as const) {
      const remote = page.getByLabel(`${partner} video`);
      const enable = page.getByRole('button', { name: 'Enable partner audio' });
      if (await enable.isVisible()) await enable.click();
      await expect
        .poll(
          () =>
            remote.evaluate((element: HTMLVideoElement) => {
              const stream = element.srcObject as MediaStream | null;
              return (
                !!stream
                  ?.getAudioTracks()
                  .some((track) => track.readyState === 'live' && !track.muted) &&
                element.videoWidth > 0
              );
            }),
          { timeout: 20_000 },
        )
        .toBe(true);
    }

    await host
      .getByLabel('Choose current film')
      .setInputFiles({ name: 'first.webm', mimeType: 'video/webm', buffer: clip });
    await expect(guest.getByRole('heading', { name: 'first.webm' })).toBeVisible();
    await host
      .getByLabel('Add films to playlist')
      .setInputFiles({ name: 'second.webm', mimeType: 'video/webm', buffer: clip });
    await host.getByRole('button', { name: 'Load second.webm' }).click();
    await expect(guest.getByRole('heading', { name: 'second.webm' })).toBeVisible();
    await expect(host.getByText('Ready to talk')).toBeVisible();

    const remoteVideo = host.getByLabel('Guest video');
    await remoteVideo.evaluate((element) => {
      element.dataset.layoutCheck = 'original';
    });
    await expect(remoteVideo).toHaveAttribute('data-layout-check', 'original');

    await guest.getByLabel('Chat message').fill('Still here!');
    await guest.getByRole('button', { name: 'Send message' }).click();
    await expect(host.getByText('Still here!')).toBeVisible();

    await host.getByRole('button', { name: 'Turn camera off' }).click();
    await expect(host.getByRole('button', { name: 'Turn camera on' })).toBeVisible();
    await host.getByRole('button', { name: 'Turn microphone off' }).click();
    await expect(host.getByRole('button', { name: 'Turn microphone on' })).toBeVisible();
    await expect(host.getByText('Ready to talk')).toBeVisible();
    await expect(remoteVideo).toHaveAttribute('data-layout-check', 'original');
  } finally {
    const id = /\/room\/([0-9a-f-]+)/.exec(host.url())?.[1];
    if (id)
      await hostContext.request.delete(`${base}/api/party/rooms/${id}`).catch(() => undefined);
    await hostContext.close();
    await guestContext.close();
  }
});
