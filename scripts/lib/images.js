'use strict';
/**
 * Image optimisation for blog output. Originals in media/blog/ are never
 * modified; resized copies go to blogs/assets/img/ (generated, git-ignored).
 *
 * Images are NEVER cropped. Every on-page variant is scaled to fit inside a
 * size limit and keeps the original proportions. Only the social-sharing image
 * is placed on a fixed 1200x630 canvas (the size social networks expect), with
 * the whole picture centred on an ivory background.
 *
 * FILE HANDLING (important on Windows): sharp/libvips never opens or writes a
 * file by path here. Node reads the source into a Buffer, sharp returns a Buffer
 * plus the real output size, and Node writes the file. Node closes its handles
 * before each awaited call resolves, so no generated file is ever left open or
 * memory-mapped and every output can be deleted immediately. (libvips opens files
 * without delete-sharing on Windows, which caused EBUSY during stale-image cleanup.)
 */
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');

// Belt and braces: no libvips file/operation cache.
sharp.cache(false);

// Bump when the output format changes so stale cached files are never reused.
const IMG_VERSION = 'v2';
const IVORY = '#f5f8ff';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const once = (fn) => {
  let p;
  return () => (p = p || fn());
};

function isRemote(ref) {
  return /^(https?:)?\/\//i.test(ref || '');
}

/** Resolve a CMS image reference (e.g. "/media/blog/x.png") to a file inside root. */
function resolveLocal(root, ref) {
  if (!ref || isRemote(ref)) return null;
  const clean = decodeURI(ref.split(/[?#]/)[0]).replace(/^\/+/, '');
  const abs = path.resolve(root, clean);
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    throw new Error(`Image path escapes the project: ${ref}`);
  }
  if (!fs.existsSync(abs)) throw new Error(`Image not found: ${ref}`);
  return abs;
}

const isFresh = (outFile, srcFile) =>
  fs.existsSync(outFile) && fs.statSync(outFile).mtimeMs >= fs.statSync(srcFile).mtimeMs;

/** Size of an existing image, read from a Buffer so no file handle is retained. */
async function sizeOf(file) {
  const m = await sharp(await fsp.readFile(file)).metadata();
  return { width: m.width, height: m.height };
}

/**
 * Produce `outFile` from the source image unless an up-to-date copy exists.
 * `loadSource` returns the source Buffer (read once per image); `apply` adds the resize/encode steps.
 * Returns the real output width/height from sharp's awaited result (no re-reading of the new file).
 */
async function produce(outFile, srcFile, loadSource, apply) {
  if (isFresh(outFile, srcFile)) return sizeOf(outFile);
  const { data, info } = await apply(sharp(await loadSource()).rotate()).toBuffer({ resolveWithObject: true });
  await fsp.writeFile(outFile, data);
  return { width: info.width, height: info.height };
}

const inside = (w, h) => ({ width: w, height: h, fit: 'inside', withoutEnlargement: true });

/**
 * Featured-image variants for the listing, article hero and social cards.
 * Widths/heights are the real output dimensions (used for width/height attributes).
 */
async function featuredVariants({ root, ref, slug, outDir, urlBase }) {
  const src = resolveLocal(root, ref);
  if (!src) return null; // remote image: caller uses the URL as-is
  fs.mkdirSync(outDir, { recursive: true });
  const loadSource = once(() => fsp.readFile(src));
  const spec = [
    ['card', 'webp', (s) => s.resize(inside(800, 1000)).webp({ quality: 80 })],
    ['wide', 'webp', (s) => s.resize(inside(1200, 1000)).webp({ quality: 80 })],
    ['hero', 'webp', (s) => s.resize(inside(1200, 1500)).webp({ quality: 80 })],
    ['hero-sm', 'webp', (s) => s.resize(inside(600, 750)).webp({ quality: 80 })],
    [
      'og',
      'jpg',
      (s) => s.resize(1200, 630, { fit: 'contain', background: IVORY }).flatten({ background: IVORY }).jpeg({ quality: 84, mozjpeg: true })
    ]
  ];
  const out = {};
  for (const [name, ext, apply] of spec) {
    const file = path.join(outDir, `${slug}-${name}-${IMG_VERSION}.${ext}`);
    const dims = await produce(file, src, loadSource, apply);
    out[name] = { url: `${urlBase}/${slug}-${name}-${IMG_VERSION}.${ext}`, ...dims };
  }
  return out;
}

/** Product-gallery image: a small and a large version, proportions preserved. */
async function galleryImage({ root, ref, slug, outDir, urlBase }) {
  const src = resolveLocal(root, ref);
  if (!src) throw new Error(`Gallery images must be uploaded to the media library (not an external URL): ${ref}`);
  fs.mkdirSync(outDir, { recursive: true });
  const loadSource = once(() => fsp.readFile(src));
  const hash = crypto.createHash('md5').update(ref).digest('hex').slice(0, 8);
  const base = `${slug}-gallery-${hash}`;
  const make = async (suffix, box) => {
    const name = `${base}-${suffix}-${IMG_VERSION}.webp`;
    const dims = await produce(path.join(outDir, name), src, loadSource, (s) => s.resize(inside(...box)).webp({ quality: 80 }));
    return { url: `${urlBase}/${name}`, ...dims };
  };
  const small = await make('640', [640, 800]);
  const large = await make('1100', [1100, 1400]);
  return { small, large };
}

/** Optimise an image referenced inside the article body (proportions preserved). */
async function bodyImage({ root, ref, outDir, urlBase }) {
  if (!ref || isRemote(ref) || /\.(svg|gif)$/i.test(ref)) return null;
  const src = resolveLocal(root, ref);
  fs.mkdirSync(outDir, { recursive: true });
  const hash = crypto.createHash('md5').update(ref).digest('hex').slice(0, 8);
  const name = `body-${path.basename(src, path.extname(src)).toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${hash}.webp`;
  const dims = await produce(path.join(outDir, name), src, () => fsp.readFile(src), (s) =>
    s.resize({ width: 1200, withoutEnlargement: true }).webp({ quality: 80 })
  );
  return { src: `${urlBase}/${name}`, ...dims };
}

const RETRYABLE = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY', 'EMFILE', 'ENFILE']);

/**
 * Delete a file, waiting briefly (bounded exponential backoff, ~6s worst case) if Windows reports it busy,
 * e.g. while an antivirus scanner or the search indexer is looking at a just-written file.
 * This is only a safety net: nothing in the build holds these files. A file that stays locked still throws.
 */
async function removeFile(file, { attempts = 8, baseDelay = 50 } = {}) {
  for (let i = 0; ; i++) {
    try {
      await fsp.rm(file, { force: true });
      return;
    } catch (e) {
      if (!RETRYABLE.has(e.code) || i >= attempts - 1) throw e;
      await sleep(baseDelay * 2 ** i);
    }
  }
}

module.exports = { featuredVariants, galleryImage, bodyImage, resolveLocal, isRemote, removeFile };
