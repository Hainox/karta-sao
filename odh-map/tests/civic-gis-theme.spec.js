import { test, expect } from '@playwright/test';

const BASE = 'http://127.0.0.1:8766';

async function stubExternalAssets(page) {
  await page.route('https://**/*', route => {
    const url = route.request().url();
    if (url.includes('api-maps.yandex.ru')) {
      return route.fulfill({ contentType: 'text/javascript', body: 'window.ymaps3 = null;' });
    }
    if (url.includes('api.open-meteo.com')) {
      return route.fulfill({ contentType: 'application/json', body: '{}' });
    }
    return route.abort();
  });
}

test('Civic GIS: переключение светлой/вечерней темы сохраняется между хабом и картами', async ({ page }) => {
  await stubExternalAssets(page);
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.goto(`${BASE}/hub/`);
  const toggle = page.locator('.cg-theme-toggle');
  await expect(toggle).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  await toggle.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');

  // Переход в кабинет приёмки — тёмная тема сохраняется, кнопка темы видна.
  await page.goto(`${BASE}/districts/review.html`);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('.cg-theme-toggle')).toBeVisible();

  // Возврат в светлую тему.
  await page.locator('.cg-theme-toggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('Civic GIS: пиктограммы слоёв и мобильная шторка работают без горизонтального переполнения', async ({ page }) => {
  await stubExternalAssets(page);
  await page.setViewportSize({ width: 390, height: 844 });

  await page.goto(`${BASE}/districts/voykovskiy.html`);
  // Динамические слои из manifest.json получают векторные пиктограммы .cg-layer-icon svg.
  await expect(page.locator('.layer-row .cg-layer-icon svg').first()).toBeVisible({ timeout: 5000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  // Мобильная шторка сворачивает панель, открывая полноэкранную карту, и возвращает её обратно.
  const handle = page.locator('.cg-sheet-handle');
  await expect(handle).toBeVisible();
  await handle.click();
  await expect(page.locator('body')).toHaveClass(/cg-sheet-collapsed/);
  const fab = page.locator('.cg-sheet-fab');
  await expect(fab).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await fab.click();
  await expect(page.locator('body')).not.toHaveClass(/cg-sheet-collapsed/);
  await expect(handle).toBeVisible();
});
