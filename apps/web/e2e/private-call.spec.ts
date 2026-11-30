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

test('private call keeps devices opt-in and survives film replacement', async ({ browser }) => {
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
    await guest.goto(await host.getByLabel('Invitation link').inputValue());
    await guest.getByLabel('Your name').fill('Guest');
    await guest.getByRole('button', { name: 'Join private room' }).click();
    await expect(guest.getByText('Live room')).toBeVisible();

    await host.getByRole('button', { name: 'Start call' }).click();
    await expect(guest.getByText('Host is waiting in the call')).toBeVisible();
    await guest.getByRole('button', { name: 'Join call' }).click();
    for (const page of [host, guest]) {
      await expect(page.getByText('Call connected')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole('button', { name: 'Turn microphone on' })).toHaveAttribute(
        'aria-pressed',
        'false',
      );
      await expect(page.getByRole('button', { name: 'Turn camera on' })).toHaveAttribute(
        'aria-pressed',
        'false',
      );
      await page.getByRole('button', { name: 'Turn microphone on' }).click();
      await expect(page.getByRole('button', { name: 'Turn microphone off' })).toBeVisible();
      await page.getByRole('button', { name: 'Turn camera on' }).click();
      await expect(page.getByRole('button', { name: 'Turn camera off' })).toBeVisible();
    }
    for (const [page, partner] of [
      [host, 'Guest'],
      [guest, 'Host'],
    ] as const) {
      const remote = page.getByLabel(`${partner} call video`);
      const enable = page.getByRole('button', { name: 'Enable call audio' });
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
    await expect(guest.getByText('Call connected')).toBeVisible();
    const remoteVideo = host.getByLabel('Guest call video');
    await remoteVideo.evaluate((element) => {
      element.dataset.layoutCheck = 'original';
    });
    await host.getByRole('button', { name: 'Cinema focus' }).click();
    await expect(host.getByText('Call connected')).toBeVisible();
    await expect(host.getByRole('button', { name: 'Turn microphone off' })).toBeVisible();
    await expect(remoteVideo).toHaveAttribute('data-layout-check', 'original');
    await expect(host.getByRole('region', { name: 'Room chat' })).not.toBeVisible();
    await host.getByRole('button', { name: 'Show chat' }).click();
    await expect(host.getByRole('button', { name: 'Cinema focus' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await expect(remoteVideo).toHaveAttribute('data-layout-check', 'original');
    await expect(host.getByText('Call connected')).toBeVisible();
    await guest.getByLabel('Chat message').fill('Still here!');
    await guest.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(host.getByText('Still here!')).toBeVisible();

    await host.getByRole('button', { name: 'Turn camera off' }).click();
    await expect(host.getByRole('button', { name: 'Turn camera on' })).toBeVisible();
    await host.getByRole('button', { name: 'Leave call' }).click();
    await expect(guest.getByText('Waiting for your partner')).toBeVisible();
    await expect(guest.getByRole('button', { name: 'Turn camera on' })).toBeVisible();
    await expect(guest.getByRole('button', { name: 'Turn microphone on' })).toBeVisible();
    await guest.getByRole('button', { name: 'Leave call' }).click();
  } finally {
    const id = /\/room\/([0-9a-f-]+)/.exec(host.url())?.[1];
    if (id)
      await hostContext.request.delete(`${base}/api/party/rooms/${id}`).catch(() => undefined);
    await hostContext.close();
    await guestContext.close();
  }
});
