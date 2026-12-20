import { expect, test } from '@playwright/test';

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`branded entry fits a ${viewport.width}px viewport`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('http://localhost:3000');
    await expect(page.getByRole('link', { name: 'MaHoura home' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('One little cinema.');
    for (const src of ['/brand/symbol.png', '/brand/logo.webp']) {
      const image = page.locator(`img[src="${src}"]`);
      await expect(image).toBeVisible();
      await image.scrollIntoViewIfNeeded();
      await expect
        .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
        .toBeGreaterThan(0);
    }
    const button = page.getByRole('button', { name: 'Create a room' });
    await expect(button).toBeDisabled();
    await page.getByLabel('Your name').fill('Host');
    await expect(button).toBeEnabled();
    const bounds = await button.boundingBox();
    if (!bounds) throw new Error('Create room button has no layout box.');
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width);
  });
}
