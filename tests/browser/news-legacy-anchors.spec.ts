import { expect, test } from '@playwright/test';

const LEGACY_ANCHORS: ReadonlyArray<[string, string]> = [
  ['#cambridge', '/tin-tuc/cambridge-theo-khoi-lop-hay-nang-luc/'],
  ['#placement', '/tin-tuc/chuan-bi-cho-buoi-kiem-tra-trinh-do/'],
  ['#progress', '/tin-tuc/ba-dau-hieu-con-dang-tien-bo/'],
];

function requireBaseUrl(): string {
  const raw = process.env.BASE_URL?.trim();
  if (!raw) {
    throw new Error('BASE_URL env is required to run news-legacy-anchors.spec.ts');
  }
  return raw.replace(/\/+$/, '');
}

test('knowledge.html 301 redirects to /tin-tuc/kien-thuc/ on same origin', async ({ request }) => {
  const baseUrl = requireBaseUrl();
  const baseOrigin = new URL(baseUrl).origin;

  const response = await request.get(`${baseUrl}/knowledge.html`, { maxRedirects: 0 });
  expect(response.status(), 'fixture chưa có redirect').toBe(301);

  const location = response.headers()['location'];
  expect(location, 'fixture chưa có redirect').toBeTruthy();

  const resolved = new URL(location, baseUrl);
  expect(resolved.origin, 'fixture chưa có redirect').toBe(baseOrigin);
  expect(resolved.pathname, 'fixture chưa có redirect').toBe('/tin-tuc/kien-thuc/');
});

for (const [hash, expectedPath] of LEGACY_ANCHORS) {
  test(`knowledge.html${hash} lands on ${expectedPath} and links CTA to /contact.html`, async ({ page }) => {
    const baseUrl = requireBaseUrl();
    const baseOrigin = new URL(baseUrl).origin;

    await page.goto(`${baseUrl}/knowledge.html${hash}`);
    await page.waitForURL((url) => url.origin === baseOrigin && url.pathname === expectedPath);

    await expect(page.locator('h1.news-article__title')).toBeVisible();

    const ctaLink = page.locator('.news-cta-box a[href="/contact.html"]');
    await expect(ctaLink).toBeVisible();
    await ctaLink.click();

    await page.waitForURL((url) => url.origin === baseOrigin && url.pathname === '/contact.html');
    await expect(page).toHaveURL(`${baseOrigin}/contact.html`);
  });
}
