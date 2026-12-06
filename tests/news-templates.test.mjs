import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { HtmlValidate } from 'html-validate';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SITE_DIR = join(REPO_ROOT, 'site');
const TEMPLATES_DIR = join(SITE_DIR, '_templates');

const REQUIRED_PLACEHOLDERS = {
  'post.html': [
    '{{title}}',
    '{{description}}',
    '{{canonical}}',
    '{{ogImage}}',
    '{{categoryLabel}}',
    '{{categoryUrl}}',
    '{{publishedAtIso}}',
    '{{publishedAtText}}',
    '{{updatedAtText}}',
    '{{cssUrl}}',
    '{{jsUrl}}',
    '{{shareUrlEncoded}}',
    '{{&coverHtml}}',
    '{{&contentHtml}}',
    '{{&relatedHtml}}',
    '{{&jsonLd}}',
  ],
  'list.html': [
    '{{title}}',
    '{{description}}',
    '{{canonical}}',
    '{{cssUrl}}',
    '{{jsUrl}}',
    '{{&categoryNavHtml}}',
    '{{&cardsHtml}}',
    '{{&paginationHtml}}',
  ],
  'card.html': [
    '{{url}}',
    '{{title}}',
    '{{excerpt}}',
    '{{categoryLabel}}',
    '{{dateText}}',
    '{{&imageHtml}}',
    '{{pinnedClass}}',
  ],
  'latest-fragment.html': ['{{&cardsHtml}}'],
  '404.html': ['{{cssUrl}}'],
  '410.html': ['{{cssUrl}}'],
};

function assertCspCompliance(name, html) {
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc\s*=)/i, `${name}: must not contain inline <script>`);
  assert.doesNotMatch(html, /<style[\s>]/i, `${name}: must not contain <style>`);
  assert.doesNotMatch(html, /\sstyle\s*=/i, `${name}: must not contain inline style= attribute`);
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, `${name}: must not contain inline event handler on*=`);
  assert.doesNotMatch(html, /cdn\.tailwindcss\.com/i, `${name}: must not reference cdn.tailwindcss.com`);
}

function renderTemplate(template, values) {
  let out = template;
  for (const [key, value] of Object.entries(values)) {
    out = out.replaceAll(`{{&${key}}}`, value).replaceAll(`{{${key}}}`, value);
  }
  return out;
}

test('all news templates and assets exist and satisfy placeholder and CSP contracts', async () => {
  const [css, js] = await Promise.all([
    readFile(join(TEMPLATES_DIR, 'assets', 'news.css'), 'utf8'),
    readFile(join(TEMPLATES_DIR, 'assets', 'news.js'), 'utf8'),
  ]);
  assert.ok(css.length > 0, 'news.css must not be empty');
  assert.ok(js.length > 0, 'news.js must not be empty');
  assert.match(js, /cambridge-theo-khoi-lop-hay-nang-luc/);
  assert.match(js, /chuan-bi-cho-buoi-kiem-tra-trinh-do/);
  assert.match(js, /ba-dau-hieu-con-dang-tien-bo/);

  for (const [filename, placeholders] of Object.entries(REQUIRED_PLACEHOLDERS)) {
    const html = await readFile(join(TEMPLATES_DIR, filename), 'utf8');
    assertCspCompliance(filename, html);
    for (const token of placeholders) {
      assert.ok(html.includes(token), `${filename} missing required placeholder ${token}`);
    }
  }

  const page404 = await readFile(join(TEMPLATES_DIR, '404.html'), 'utf8');
  assert.match(page404, /Không tìm thấy bài viết/);
  assert.match(page404, /href="\/tin-tuc\/"/);

  const page410 = await readFile(join(TEMPLATES_DIR, '410.html'), 'utf8');
  assert.match(page410, /Bài viết này không còn tồn tại/);
  assert.match(page410, /href="\/tin-tuc\/"/);
});

test('post.html CTA box links to /contact.html and Zalo OA', async () => {
  const postHtml = await readFile(join(TEMPLATES_DIR, 'post.html'), 'utf8');
  const ctaMatch = postHtml.match(/<aside\b[^>]*class="[^"]*\bnews-cta-box\b[^"]*"[^>]*>[\s\S]*?<\/aside>/);
  assert.ok(ctaMatch, 'post.html must contain aside.news-cta-box');
  const ctaHtml = ctaMatch[0];
  assert.match(ctaHtml, /<a\b[^>]*href="\/contact\.html"[^>]*>\s*Đăng ký tư vấn\s*<\/a>/);
  assert.match(
    ctaHtml,
    /<a\b[^>]*href="https:\/\/zalo\.me\/1175234011658712481"[^>]*>\s*Nhắn Zalo\s*<\/a>/,
  );
  const footerMatch = postHtml.match(/<footer\b[\s\S]*?<\/footer>/);
  assert.ok(footerMatch && footerMatch[0].includes('https://zalo.me/1175234011658712481'));
});

test('latest-fragment.html only uses classes defined in site/styles.css and contains no scripts', async () => {
  const [fragmentHtml, stylesCss] = await Promise.all([
    readFile(join(TEMPLATES_DIR, 'latest-fragment.html'), 'utf8'),
    readFile(join(SITE_DIR, 'styles.css'), 'utf8'),
  ]);
  assert.doesNotMatch(fragmentHtml, /<script/i, 'latest-fragment.html must not contain <script>');
  assertCspCompliance('latest-fragment.html', fragmentHtml);

  const classRegex = /class="([^"]+)"/g;
  const definedClasses = new Set(
    Array.from(stylesCss.matchAll(/\.([a-zA-Z0-9_-]+)/g), (m) => m[1]),
  );
  let match;
  while ((match = classRegex.exec(fragmentHtml)) !== null) {
    for (const cls of match[1].trim().split(/\s+/)) {
      assert.ok(definedClasses.has(cls), `latest-fragment.html class "${cls}" must exist in site/styles.css`);
    }
  }
});

test('site/index.html has SSI marker and site/robots.txt publishes both canonical sitemaps', async () => {
  const [indexHtml, robotsTxt] = await Promise.all([
    readFile(join(SITE_DIR, 'index.html'), 'utf8'),
    readFile(join(SITE_DIR, 'robots.txt'), 'utf8'),
  ]);

  const marker = '<!--# include virtual="/_fragments/latest-posts.html" -->';
  const occurrences = indexHtml.split(marker).length - 1;
  assert.equal(occurrences, 1, 'site/index.html must include exactly one latest-posts SSI marker');
  assert.match(indexHtml, /Tin mới/);
  assert.match(indexHtml, /href="\/tin-tuc\/"/);

  assert.match(robotsTxt, /^Sitemap:\s*https:\/\/thienuy\.edu\.vn\/sitemap\.xml\s*$/m);
  assert.match(robotsTxt, /^Sitemap:\s*https:\/\/thienuy\.edu\.vn\/sitemap-posts\.xml\s*$/m);
});

test('rendered templates pass html-validate cleanly', async () => {
  const htmlValidateConfig = JSON.parse(await readFile(join(REPO_ROOT, '.htmlvalidate.json'), 'utf8'));
  const htmlvalidate = new HtmlValidate(htmlValidateConfig);

  const [postTpl, listTpl, cardTpl, tpl404, tpl410] = await Promise.all([
    readFile(join(TEMPLATES_DIR, 'post.html'), 'utf8'),
    readFile(join(TEMPLATES_DIR, 'list.html'), 'utf8'),
    readFile(join(TEMPLATES_DIR, 'card.html'), 'utf8'),
    readFile(join(TEMPLATES_DIR, '404.html'), 'utf8'),
    readFile(join(TEMPLATES_DIR, '410.html'), 'utf8'),
  ]);

  const renderedCard = renderTemplate(cardTpl, {
    url: '/tin-tuc/kien-thuc/bai-viet-mau/',
    title: 'Bài viết mẫu về lộ trình Cambridge',
    excerpt: 'Tóm tắt ngắn gọn nội dung bài viết cho phụ huynh và học viên.',
    categoryLabel: 'Kiến thức',
    dateText: '06/12/2026',
    imageHtml: '<img src="/media/sample.webp" alt="Ảnh minh họa" width="640" height="480" loading="lazy" />',
    pinnedClass: 'is-pinned',
  });

  const renderedPost = renderTemplate(postTpl, {
    title: 'Bài viết mẫu',
    description: 'Mô tả bài viết mẫu chuẩn SEO cho Thien Uy English Center.',
    canonical: 'https://thienuy.edu.vn/tin-tuc/kien-thuc/bai-viet-mau/',
    ogImage: 'https://thienuy.edu.vn/media/sample.webp',
    categoryLabel: 'Kiến thức',
    categoryUrl: '/tin-tuc/kien-thuc/',
    publishedAtIso: '2026-12-06T08:00:00+07:00',
    publishedAtText: '06/12/2026',
    updatedAtText: '06/12/2026',
    cssUrl: '/_assets/news-test.css',
    jsUrl: '/_assets/news-test.js',
    shareUrlEncoded: 'https%3A%2F%2Fthienuy.edu.vn%2Ftin-tuc%2Fkien-thuc%2Fbai-viet-mau%2F',
    coverHtml: '<figure class="post-cover"><img src="/media/sample.webp" alt="Ảnh bìa" width="1200" height="675" /></figure>',
    contentHtml: '<p>Nội dung bài viết mẫu.</p>',
    relatedHtml: renderedCard,
    jsonLd: '{"@context":"https://schema.org","@type":"Article","headline":"Bài viết mẫu"}',
  });

  const renderedList = renderTemplate(listTpl, {
    title: 'Tin tức &amp; Kiến thức',
    description: 'Cập nhật hoạt động và kiến thức học tiếng Anh tại Thien Uy English Center.',
    canonical: 'https://thienuy.edu.vn/tin-tuc/',
    cssUrl: '/_assets/news-test.css',
    jsUrl: '/_assets/news-test.js',
    categoryNavHtml: '<a class="news-tab is-active" href="/tin-tuc/">Tất cả</a><a class="news-tab" href="/tin-tuc/hoat-dong/">Hoạt động</a>',
    cardsHtml: renderedCard,
    paginationHtml: '<nav class="news-pagination" aria-label="Phân trang"><span aria-current="page">1</span></nav>',
  });

  const rendered404 = renderTemplate(tpl404, { cssUrl: '/_assets/news-test.css' });
  const rendered410 = renderTemplate(tpl410, { cssUrl: '/_assets/news-test.css' });

  for (const [label, html] of [
    ['post.html', renderedPost],
    ['list.html', renderedList],
    ['404.html', rendered404],
    ['410.html', rendered410],
  ]) {
    const report = await htmlvalidate.validateString(html);
    assert.equal(
      report.valid,
      true,
      `${label} failed html-validate: ${JSON.stringify(report.results?.[0]?.messages ?? [])}`,
    );
  }
});

test('all static site pages link Tin tức -> /tin-tuc/ and Kiến thức -> /tin-tuc/kien-thuc/, and nginx configures 301 for /knowledge.html', async () => {
  const staticPages = [
    'index.html',
    'about.html',
    'courses.html',
    'course.html',
    'learning-path.html',
    'achievements.html',
    'activities.html',
    'knowledge.html',
    'teachers.html',
    'faq.html',
    'contact.html',
  ];

  for (const name of staticPages) {
    const html = await readFile(join(SITE_DIR, name), 'utf8');
    const navMatch = html.match(/<nav class="main-nav"[\s\S]*?<\/nav>/);
    assert.ok(navMatch, `${name}: missing main-nav`);
    assert.match(navMatch[0], /<a href="\/tin-tuc\/">Tin tức<\/a>/, `${name}: main-nav missing Tin tức`);
    assert.match(
      html,
      /<a\b[^>]*href="\/tin-tuc\/kien-thuc\/"[^>]*>Kiến thức<\/a>/,
      `${name}: missing Kiến thức -> /tin-tuc/kien-thuc/`,
    );
    assert.doesNotMatch(html, /href="knowledge\.html"/, `${name}: still links to legacy knowledge.html`);
  }

  const sitemapXml = await readFile(join(SITE_DIR, 'sitemap.xml'), 'utf8');
  assert.match(sitemapXml, /<loc>https:\/\/thienuy\.edu\.vn\/tin-tuc\/<\/loc>/);
  assert.doesNotMatch(sitemapXml, /knowledge\.html/, 'site/sitemap.xml must not list legacy knowledge.html');

  const vhost = await readFile(join(REPO_ROOT, 'deploy', 'nginx', 'thienuy-website.conf'), 'utf8');
  assert.match(
    vhost,
    /location\s*=\s*\/knowledge\.html\s*\{[\s\S]*?return\s+301\s+\/tin-tuc\/kien-thuc\/;[\s\S]*?\}/,
    'nginx vhost must configure 301 redirect from /knowledge.html to /tin-tuc/kien-thuc/',
  );
});
