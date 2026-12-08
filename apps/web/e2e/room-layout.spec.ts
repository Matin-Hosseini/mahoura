import { expect, test } from '@playwright/test';

const base = 'http://localhost:3000';

async function createRoom(page: import('@playwright/test').Page) {
  await page.goto(base);
  await page.getByLabel('Your name').fill('Host');
  await page.getByRole('button', { name: 'Create a room' }).click();
  await expect(page.getByText('Live room', { exact: true })).toBeVisible();
}

async function cleanRoom(page: import('@playwright/test').Page) {
  const id = /\/room\/([0-9a-f-]+)/.exec(page.url())?.[1];
  if (id) await page.request.delete(`${base}/api/party/rooms/${id}`).catch(() => undefined);
}

test('mobile room keeps cinema, participants, chat and quick navigation in view', async ({
  page,
}) => {
  const width = 320;
  await page.setViewportSize({ width, height: 720 });
  await page.emulateMedia({ reducedMotion: 'reduce' });

  try {
    await createRoom(page);

    const cinema = page.getByRole('region', { name: 'Cinema screen' });
    const companion = page.getByRole('complementary', { name: 'Room companion' });
    const lounge = page.getByRole('region', { name: 'Live lounge' });
    const chat = page.getByRole('region', { name: 'Room chat' });
    const playlist = page.getByRole('region', { name: 'Playlist' });
    const toolbar = page.getByRole('navigation', { name: 'Quick room actions' });

    for (const region of [cinema, companion, lounge, chat, playlist, toolbar]) {
      await expect(region).toBeVisible();
      const bounds = await region.boundingBox();
      if (!bounds) throw new Error('Room element has no layout box.');
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width + 1);
    }

    await expect(page.getByRole('button', { name: 'Turn microphone on' })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Turn camera on' })).toBeEnabled();
    await expect(toolbar.getByRole('button', { name: 'Cinema' })).toBeVisible();
    await expect(toolbar.getByRole('button', { name: 'Playlist' })).toBeVisible();
    await expect(toolbar.getByRole('button', { name: 'Chat' })).toBeVisible();

    await expect(
      page.getByRole('button', { name: /Cinema focus|Hide chat|Start call/ }),
    ).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width + 1,
    );
  } finally {
    await cleanRoom(page);
  }
});

test('desktop room gives the cinema the dominant column and hides mobile navigation', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });

  try {
    await createRoom(page);

    const cinema = await page.getByRole('region', { name: 'Cinema screen' }).boundingBox();
    const companion = await page
      .getByRole('complementary', { name: 'Room companion' })
      .boundingBox();
    if (!cinema || !companion) throw new Error('Room columns have no layout boxes.');

    expect(cinema.x).toBeLessThan(companion.x);
    expect(cinema.width).toBeGreaterThan(companion.width);
    await expect(page.getByRole('navigation', { name: 'Quick room actions' })).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      1441,
    );
  } finally {
    await cleanRoom(page);
  }
});
