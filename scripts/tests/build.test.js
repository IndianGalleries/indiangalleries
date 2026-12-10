'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const { build } = require('../build-blog.js');
const { renderMarkdown } = require('../lib/markdown');

const REAL = path.resolve(__dirname, '..', '..');
const quiet = () => {};

async function makeSite(articles) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'igblog-'));
  fs.mkdirSync(path.join(root, 'blogs'));
  fs.mkdirSync(path.join(root, 'media', 'blog'), { recursive: true });
  fs.writeFileSync(path.join(root, 'header.html'), '<html><body><header><a href="index.html">Home</a><a class="nav-link" href="blogs/">Blog</a><img src="/Images/x.webp"></header></body></html>');
  fs.writeFileSync(path.join(root, 'footer.html'), '<html><body><footer><a href="aboutus.html">About</a></footer><div>©</div></body></html>');
  fs.writeFileSync(path.join(root, 'index.html'), '<html><head><title>Home</title><link rel="canonical" href="https://www.indiangalleries.net/"></head></html>');
  fs.writeFileSync(path.join(root, 'tablelamps.html'), '<html><head><title>Table Lamps</title><meta name="description" content="Handcrafted table lamps."><link rel="canonical" href="https://www.indiangalleries.net/tablelamps.html"></head></html>');
  const cfg = JSON.parse(fs.readFileSync(path.join(REAL, 'blog.config.json'), 'utf8'));
  cfg.products = cfg.products.filter((p) => p.url === '/tablelamps.html');
  fs.writeFileSync(path.join(root, 'blog.config.json'), JSON.stringify(cfg));
  await sharp({ create: { width: 600, height: 900, channels: 3, background: '#335' } }).png().toFile(path.join(root, 'media', 'blog', 'a.png'));
  for (const [file, fm, body] of articles) {
    fs.writeFileSync(path.join(root, 'blogs', file), `---\n${fm}\n---\n${body}\n`);
  }
  return root;
}

const fm = (o = {}) =>
  Object.entries({
    title: '"Choosing Table Lamps"', slug: 'choosing-table-lamps', category: 'Lighting',
    excerpt: 'How to pick table lamps.', featured_image: '/media/blog/a.png', image_alt: 'A lamp',
    date: '2026-05-01', published: 'true', ...o
  }).map(([k, v]) => `${k}: ${v}`).join('\n');
const BODY = '# Choosing Table Lamps\n\nIntro about table lamps.\n\n## One\n\ntext\n\n### Sub\n\ntext\n\n## Two\n\ntext';
const read = (root, ...p) => fs.readFileSync(path.join(root, ...p), 'utf8');

test('only published articles are generated, listed and put in the sitemap', async () => {
  const root = await makeSite([
    ['live.md', fm(), BODY],
    ['draft.md', fm({ title: '"Hidden"', slug: 'hidden-draft', published: 'false' }), '# Hidden\n\nsecret'],
    ['nopub.md', fm({ title: '"No flag"', slug: 'no-flag', published: undefined }).replace(/published: undefined\n?/, ''), '# x\n\ny']
  ]);
  const r = await build({ root, log: quiet });
  assert.equal(r.articles.length, 1);
  assert.ok(fs.existsSync(path.join(root, 'blogs/choosing-table-lamps/index.html')));
  assert.ok(!fs.existsSync(path.join(root, 'blogs/hidden-draft')));
  assert.ok(!fs.existsSync(path.join(root, 'blogs/no-flag')));
  const listing = read(root, 'blogs/index.html');
  assert.ok(listing.includes('Choosing Table Lamps'));
  assert.ok(!/Hidden|secret/.test(listing));
  const sm = read(root, 'sitemap.xml');
  assert.ok(sm.includes('https://www.indiangalleries.net/blogs/choosing-table-lamps/'));
  assert.ok(sm.includes('<loc>https://www.indiangalleries.net/blogs/</loc>'));
  assert.ok(!sm.includes('hidden-draft'));
  assert.ok(sm.includes('<loc>https://www.indiangalleries.net/tablelamps.html</loc>'));
});

test('article page has full SEO metadata, one H1, valid JSON-LD and root-absolute header links', async () => {
  const root = await makeSite([['live.md', fm({ seo_title: '"Pick Table Lamps | Indian Galleries"', meta_description: '"A short unique description."' }), BODY]]);
  await build({ root, log: quiet });
  const html = read(root, 'blogs/choosing-table-lamps/index.html');
  assert.match(html, /<title>Pick Table Lamps \| Indian Galleries<\/title>/);
  assert.match(html, /<meta name="description" content="A short unique description\.">/);
  assert.match(html, /<link rel="canonical" href="https:\/\/www\.indiangalleries\.net\/blogs\/choosing-table-lamps\/">/);
  for (const m of ['og:title', 'og:description', 'og:image', 'og:url', 'twitter:card', 'twitter:image']) {
    assert.ok(html.includes(m), `missing ${m}`);
  }
  assert.equal((html.match(/<h1[ >]/g) || []).length, 1);
  assert.equal((html.match(/<meta name="description"/g) || []).length, 1);
  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
  assert.ok(ld.some((o) => o['@type'] === 'BlogPosting' && o.headline === 'Choosing Table Lamps'));
  assert.ok(ld.some((o) => o['@type'] === 'BreadcrumbList' && o.itemListElement.length === 3));
  assert.ok(html.includes('href="/index.html"') && !html.includes('href="index.html"'));
  assert.ok(html.includes('href="/aboutus.html"'));
  assert.ok(html.includes('class="nav-link active" aria-current="page" href="/blogs/"'));
  assert.ok(html.includes('href="#one"') && html.includes('id="one"'));
  assert.ok(html.includes('href="/tablelamps.html"'));
});

test('stale generated pages are removed when an article is unpublished', async () => {
  const root = await makeSite([['live.md', fm(), BODY]]);
  await build({ root, log: quiet });
  assert.ok(fs.existsSync(path.join(root, 'blogs/choosing-table-lamps/index.html')));
  fs.writeFileSync(path.join(root, 'blogs/live.md'), `---\n${fm({ published: 'false' })}\n---\n${BODY}\n`);
  await build({ root, log: quiet });
  assert.ok(!fs.existsSync(path.join(root, 'blogs/choosing-table-lamps')));
  assert.ok(!read(root, 'sitemap.xml').includes('choosing-table-lamps'));
  assert.deepEqual(fs.readdirSync(path.join(root, 'blogs/assets/img')), []);
  assert.match(read(root, 'blogs/index.html'), /noindex/);
  assert.ok(!read(root, 'sitemap.xml').includes('/blogs/</loc>'));
});

test('never overwrites a hand-written file', async () => {
  const root = await makeSite([['live.md', fm(), BODY]]);
  fs.writeFileSync(path.join(root, 'blogs/index.html'), '<h1>Hand made</h1>');
  await assert.rejects(build({ root, log: quiet }), /Refusing to overwrite/);
  assert.equal(read(root, 'blogs/index.html'), '<h1>Hand made</h1>');
});

test('invalid published articles fail the build with a clear message', async () => {
  const bad = await makeSite([['a.md', fm({ category: 'Nonsense' }), BODY]]);
  await assert.rejects(build({ root: bad, log: quiet }), /category must be one of/);
  const missing = await makeSite([['a.md', fm({ featured_image: '/media/blog/missing.png' }), BODY]]);
  await assert.rejects(build({ root: missing, log: quiet }), /Image not found/);
  const dup = await makeSite([['a.md', fm(), BODY], ['b.md', fm({ title: '"Other"' }), BODY]]);
  await assert.rejects(build({ root: dup, log: quiet }), /also used by/);
});

test('markdown: leading H1 dropped, other H1 demoted, ids unique, links normalised', async () => {
  const r = await renderMarkdown('# Title\n\n# Again\n\n## Same\n\n## Same\n\n[a](page.html) [b](https://x.org) [c](https://www.indiangalleries.net/y)', { siteHost: 'www.indiangalleries.net' });
  assert.ok(!/<h1/.test(r.html));
  assert.match(r.html, /<h2 id="again">Again<\/h2>/);
  assert.deepEqual(r.toc.map((t) => t.id), ['again', 'same', 'same-2']);
  const n = await renderMarkdown('## 1. Understand Shapes\n\n## 2024\n', { siteHost: 'x.org' });
  assert.deepEqual(n.toc.map((t) => t.id), ['understand-shapes', 'section-2024']);
  assert.match(r.html, /href="\/page\.html"/);
  assert.match(r.html, /href="https:\/\/x\.org" target="_blank" rel="noopener noreferrer"/);
  assert.doesNotMatch(r.html, /indiangalleries\.net\/y" target/);
});
const solid = (w, h) => sharp({ create: { width: w, height: h, channels: 3, background: '#335' } }).png();
const meta = (root, name) => sharp(path.join(root, 'blogs/assets/img', name)).metadata();
const files = (root) => fs.readdirSync(path.join(root, 'blogs/assets/img'));

test('square featured image keeps its full square on every variant; social image is 1200x630 with the whole picture inside', async () => {
  const root = await makeSite([['sq.md', fm({ featured_image: '/media/blog/sq.png' }), BODY]]);
  await solid(1080, 1080).toFile(path.join(root, 'media/blog/sq.png'));
  await build({ root, log: quiet });
  for (const v of ['card', 'wide', 'hero', 'hero-sm']) {
    const m = await meta(root, `choosing-table-lamps-${v}-v2.webp`);
    assert.equal(m.width, m.height, `${v} must stay square, got ${m.width}x${m.height}`);
  }
  const og = await meta(root, 'choosing-table-lamps-og-v2.jpg');
  assert.deepEqual([og.width, og.height], [1200, 630]);
  // whole image visible: centre is the image colour, the outer edge is the ivory canvas (nothing cut off)
  const { data, info } = await sharp(path.join(root, 'blogs/assets/img/choosing-table-lamps-og-v2.jpg')).raw().toBuffer({ resolveWithObject: true });
  const px = (x, y) => [...data.slice((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)];
  const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 12);
  assert.ok(near(px(600, 315), [0x33, 0x33, 0x55]), 'centre should be the image');
  assert.ok(near(px(20, 315), [0xf5, 0xf8, 0xff]), 'left edge should be the ivory canvas');
  assert.ok(near(px(300, 5), [0xf5, 0xf8, 0xff]) || near(px(300, 5), [0x33, 0x33, 0x55]), 'sanity');
  const html = read(root, 'blogs/index.html');
  assert.ok(html.includes('style="--igb-ar:1.0000"'), 'card frame uses the image\'s own ratio');
});

test('tall and very wide images are not cropped; frames are limited to 4:5 .. 8:5', async () => {
  const tall = await makeSite([['t.md', fm(), BODY]]); // a.png is 600x900 (2:3)
  await build({ root: tall, log: quiet });
  const m = await meta(tall, 'choosing-table-lamps-card-v2.webp');
  assert.ok(Math.abs(m.width / m.height - 600 / 900) < 0.01, 'card keeps 2:3');
  assert.ok(read(tall, 'blogs/index.html').includes('--igb-ar:0.8000'), 'frame limited to 4:5');

  const wide = await makeSite([['w.md', fm({ featured_image: '/media/blog/w.png' }), BODY]]);
  await solid(2000, 500).toFile(path.join(wide, 'media/blog/w.png'));
  await build({ root: wide, log: quiet });
  const w = await meta(wide, 'choosing-table-lamps-card-v2.webp');
  assert.ok(Math.abs(w.width / w.height - 4) < 0.05, 'wide card keeps 4:1');
  assert.ok(read(wide, 'blogs/index.html').includes('--igb-ar:1.6000'), 'frame limited to 8:5');
});

test('every image tag reserves its size (width/height) and CSS never uses object-fit: cover', async () => {
  const root = await makeSite([['live.md', fm(), BODY]]);
  await build({ root, log: quiet });
  for (const f of ['blogs/index.html', 'blogs/choosing-table-lamps/index.html']) {
    const imgs = [...read(root, f).matchAll(/<img [^>]*src="\/blogs\/assets\/img[^>]*>/g)].map((m) => m[0]);
    assert.ok(imgs.length > 0);
    for (const tag of imgs) assert.match(tag, /width="\d+" height="\d+"/, tag);
  }
  const css = fs.readFileSync(path.join(REAL, 'css/blog/blog.css'), 'utf8');
  assert.ok(!/object-fit:\s*cover/.test(css), 'object-fit: cover would crop images');
});

/* ---------- optional product gallery ---------- */
const GALLERY = `
  - image: /media/blog/g1.png
    alt: Gold star ornament with beaded edge
    caption: Gold star ornament
  - image: /media/blog/g2.png
    alt: ""
  - image:
    alt: empty row saved by the CMS`;

async function galleryRoot(extra = {}) {
  const root = await makeSite([['live.md', fm({ gallery: GALLERY, ...extra }), BODY]]);
  await solid(1500, 1000).toFile(path.join(root, 'media/blog/g1.png'));
  await solid(800, 1200).toFile(path.join(root, 'media/blog/g2.png'));
  return root;
}

test('gallery renders each image with its own alt text, optional caption, reserved size and lazy loading', async () => {
  const root = await galleryRoot();
  const r = await build({ root, log: quiet });
  const html = read(root, 'blogs/choosing-table-lamps/index.html');
  assert.equal((html.match(/<figure class="igb-gallery__figure">/g) || []).length, 2, 'empty CMS row is skipped');
  assert.ok(html.includes('alt="Gold star ornament with beaded edge"'));
  assert.ok(html.includes('<figcaption class="igb-gallery__caption">Gold star ornament</figcaption>'));
  assert.equal((html.match(/igb-gallery__caption/g) || []).length, 1, 'caption only where provided');
  assert.ok(html.includes('alt="Choosing Table Lamps - product image 2"'), 'generic alt only as a fallback');
  assert.ok(r.warnings.some((w) => /gallery image 2 has no alt text/.test(w)));
  const tags = [...html.matchAll(/<img [^>]*igb-gallery[^>]*>|<img [^>]*-gallery-[^>]*>/g)].map((m) => m[0]);
  assert.equal(tags.length, 2);
  for (const t of tags) {
    assert.match(t, /width="\d+" height="\d+"/);
    assert.match(t, /loading="lazy"/);
    assert.match(t, /srcset=/);
  }
  assert.match(html, /--igb-ar:1\.50\d\d/, '3:2 image keeps its ratio');
  // proportions preserved in the files
  const big = files(root).find((f) => /gallery-.*-1100-v2/.test(f) && f);
  assert.ok(files(root).some((f) => /gallery-.*-640-v2\.webp$/.test(f)));
  const sizes = await Promise.all(files(root).filter((f) => /gallery-.*-1100-v2\.webp$/.test(f)).map((f) => meta(root, f)));
  assert.deepEqual(sizes.map((m) => +(m.width / m.height).toFixed(2)).sort(), [0.67, 1.5]);
  assert.ok(big);
  // JSON-LD lists the gallery images too
  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
  assert.equal(ld.find((o) => o['@type'] === 'BlogPosting').image.length, 3);
});

test('articles without a gallery are unchanged and show no gallery section', async () => {
  const root = await makeSite([['live.md', fm(), BODY]]);
  await build({ root, log: quiet });
  const html = read(root, 'blogs/choosing-table-lamps/index.html');
  assert.ok(!html.includes('igb-gallery'));
  assert.ok(!files(root).some((f) => f.includes('gallery')));
});

test('a plain list of image paths is also accepted as a gallery', async () => {
  const root = await makeSite([['live.md', fm({ gallery: '\n  - /media/blog/a.png' }), BODY]]);
  await build({ root, log: quiet });
  assert.equal((read(root, 'blogs/choosing-table-lamps/index.html').match(/igb-gallery__figure/g) || []).length, 1);
});

test('gallery problems fail the build clearly', async () => {
  const missing = await makeSite([['a.md', fm({ gallery: '\n  - image: /media/blog/nope.png\n    alt: x' }), BODY]]);
  await assert.rejects(build({ root: missing, log: quiet }), /gallery: Image not found/);
  const remote = await makeSite([['a.md', fm({ gallery: '\n  - image: https://example.org/x.jpg\n    alt: x' }), BODY]]);
  await assert.rejects(build({ root: remote, log: quiet }), /uploaded to the media library/);
  const notList = await makeSite([['a.md', fm({ gallery: 'just text' }), BODY]]);
  await assert.rejects(build({ root: notList, log: quiet }), /gallery must be a list/);
});
