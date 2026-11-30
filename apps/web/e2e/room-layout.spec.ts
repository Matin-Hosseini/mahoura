import { expect, test } from '@playwright/test';

const base = 'http://localhost:3000';

test('the narrow cinema keeps view controls and call access available', async ({ page }) => {
  const width = 320;
  await page.setViewportSize({ width, height: 640 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  try {
    await page.goto(base);
    await page.getByLabel('Your name').fill('Host');
    await page.getByRole('button', { name: 'Create a room' }).click();
    await expect(page.getByText('Live room')).toBeVisible();

    const cinema = page.getByRole('region', { name: 'Cinema screen' });
    const companion = page.getByRole('complementary', { name: 'Room companion' });
    const chat = page.getByRole('region', { name: 'Room chat' });
    const playlist = page.getByRole('region', { name: 'Playlist' });
    const focus = page.getByRole('button', { name: 'Cinema focus' });
    for (const region of [cinema, companion, chat, playlist, focus]) {
      await expect(region).toBeVisible();
      const bounds = await region.boundingBox();
      if (!bounds) throw new Error('Room element has no layout box.');
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width + 1);
    }
    await focus.click();
    await expect(focus).toHaveAttribute('aria-pressed', 'true');
    await expect(chat).not.toBeVisible();
    await expect(playlist).not.toBeVisible();
    await expect(page.getByRole('button', { name: 'Start call' })).toBeVisible();
    await page.getByRole('button', { name: 'Show chat' }).click();
    await expect(focus).toHaveAttribute('aria-pressed', 'false');
    await expect(chat).toBeVisible();
    await expect(playlist).toBeVisible();
  } finally {
    const id = /\/room\/([0-9a-f-]+)/.exec(page.url())?.[1];
    if (id) await page.request.delete(`${base}/api/party/rooms/${id}`).catch(() => undefined);
  }
});
