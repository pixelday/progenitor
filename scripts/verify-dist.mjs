// Checks the built site in dist/ and fails the build (exit 1) if anything is wrong.
// It runs last in `npm run build`, so Cloudflare never deploys a build that fails it.
// Every check prints PASS or FAIL. Loosening a check is its own change, with a stated reason.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { gzipSync } from 'node:zlib';

const DIST = 'dist';

// The share image's file name is a setting, because a new name is how a cached preview gets
// replaced. It is read from src/site.ts, so the image is checked before launch as well.
const SHARE_IMAGE = readFileSync('src/site.ts', 'utf8').match(/shareImage:\s*\{\s*path:\s*'\/([^']+)'/)?.[1];

// Files the host and the launch checks rely on. The list grows with the site.
// sitemap.xml and llms.txt are not here: they exist only on a launched site (check 7).
const REQUIRED = [
  'index.html',
  '404.html',
  'privacy-policy.html',
  'terms.html',
  'accessibility.html',
  'sitemap.html',
  '_headers',
  'robots.txt',
  'manifest.webmanifest',
  'favicon.ico',
  'favicon.svg',
  'apple-touch-icon.png',
  'icon-192.png',
  'icon-512.png',
  SHARE_IMAGE ?? 'the share image (no shareImage.path found in src/site.ts)',
];

// Raster files and the pixel size each must have.
const PNG_SIZES = {
  'apple-touch-icon.png': [180, 180],
  'icon-192.png': [192, 192],
  'icon-512.png': [512, 512],
  ...(SHARE_IMAGE && { [SHARE_IMAGE]: [1200, 630] }),
};

// The starter's own icons and share image, by SHA-256. A launched site must have replaced them.
const STARTER_ASSETS = {
  'favicon.svg': 'd581fc010024c7150fef6410676a31f4958fe746329c6c450b28390da99dc80c',
  'favicon.ico': '73169e7fead41469b2c8327e6e60be82d49195f319056bad0efe6c8afa25f97b',
  'apple-touch-icon.png': '9b3ebe5c83fc7b604ecbc473508e1e537edb40ccc1aef8c5ac1cf2fa6fa3335f',
  'icon-192.png': 'bfbc88e1dcf9b28d9795b71b0fceae6538e1fff752972630a19e8d765194a0b2',
  'icon-512.png': '62a5c595ae8ff229572ee23f4ec7847c9cf1ee54fe45f7dfb16dba19bb80e74c',
  [SHARE_IMAGE]: '9291d8a6c8677d9a3f08c50ea6826dfac532bf476ecfda5d14d1fe2f02f73b97',
};
// The starter's share image alt text. A launched site must have written its own.
const STARTER_ALT = 'Describe the share image here.';

// The demo switch in src/site.ts: 'true', 'false', or undefined if it cannot be read (check 17).
const DEMO = readFileSync('src/site.ts', 'utf8').match(/^\s*demo: (true|false),$/m)?.[1];

// Pages allowed to load JavaScript: the home page while the demo's island is on, and any page
// a site adds here for an island of its own. Every other page must ship none, except the
// theme script: the light, dark or system choice, inlined into every page's <head>. It is
// allowed only as <script> plus the exact text of this file plus </script>; any other script
// still fails.
const PAGES_WITH_JS = [...(DEMO === 'false' ? [] : ['index.html'])];
const THEME_SCRIPT = 'src/scripts/theme.js';
const themeScript = existsSync(THEME_SCRIPT) ? readFileSync(THEME_SCRIPT, 'utf8') : null;

// Gzipped size of all JS in dist/_astro. Measured at 83.4 KB on 2026-11-25: React is about
// 67 KB of it, the island with Base UI's Input and ToggleGroup about 16 KB. Every island
// lives on one page today; move to per-page budgets when that changes.
const JS_BUDGET_KB = 90;

// Gzipped size of all CSS in dist/_astro, and of the largest single page. Measured at 6.8 KB
// and 4.3 KB (index.html) on 2026-11-26. The home page holds every record twice, as HTML and
// as the island's props, so it grows fastest with the data. Past its budget, split the list
// into pages.
const CSS_BUDGET_KB = 15;
const PAGE_BUDGET_KB = 50;

// Workers Static Assets on the free plan takes at most 20,000 files per version and 25 MiB
// per file. A build past either would pass every other check and fail at the deploy.
const MAX_FILES = 20000;
const MAX_FILE_MIB = 25;

// The files allowed to render a raw string: structured data, with "<" escaped, and the theme
// script, which inlines a source file and never data.
const SET_HTML_ALLOWED = ['src/components/JsonLd.astro', 'src/components/ThemeScript.astro'];

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
  );
const rel = (path) => relative(DIST, path).split(sep).join('/');
const inDist = (name) => existsSync(join(DIST, name)) && statSync(join(DIST, name)).isFile();
const text = (name) => (inDist(name) ? readFileSync(join(DIST, name), 'utf8') : '');

let failed = false;
function check(name, problems) {
  if (problems.length === 0) {
    console.log(`PASS  ${name}`);
    return;
  }
  failed = true;
  console.log(`FAIL  ${name}`);
  for (const problem of problems.slice(0, 20)) console.log(`      ${problem}`);
  if (problems.length > 20) console.log(`      ...and ${problems.length - 20} more`);
}

if (!existsSync(DIST)) {
  console.log(`FAIL  ${DIST}/ does not exist. Run "astro build" first.`);
  process.exit(1);
}

const files = walk(DIST);
const pages = files
  .filter((path) => path.endsWith('.html'))
  .map((path) => ({ name: rel(path), html: readFileSync(path, 'utf8') }));
const robots = text('robots.txt');

// Small readers for built HTML. Astro writes double-quoted attributes.
const attr = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`, 'i'))?.[1];
const tags = (html, name) => html.match(new RegExp(`<${name}\\b[^>]*>`, 'gi')) ?? [];
const meta = (html, key) =>
  tags(html, 'meta')
    .filter((tag) => attr(tag, 'name') === key || attr(tag, 'property') === key)
    .map((tag) => attr(tag, 'content') ?? '');
const linkHref = (html, relValue) =>
  tags(html, 'link')
    .filter((tag) => attr(tag, 'rel') === relValue)
    .map((tag) => attr(tag, 'href') ?? '');
const titleOf = (html) => html.match(/<title>([^<]*)<\/title>/i)?.[1] ?? '';
const hasNoindex = (html) => meta(html, 'robots').some((content) => /noindex/i.test(content));
const canonicalOf = (html) => linkHref(html, 'canonical')[0];
const jsonLdBlocks = (html) =>
  [...html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)].map((match) => match[1]);
// The path a built page is served at: index.html -> /, terms.html -> /terms,
// records/x.html -> /records/x, and a folder's index, a/index.html -> /a/.
const servedPath = (name) => `/${name.replace(/index\.html$/, '').replace(/\.html$/, '')}`;

// 1. Required files.
check(
  'required files exist',
  REQUIRED.filter((name) => !inDist(name)).map((name) => `missing ${name}`),
);

// 2. Every page carries Astro's CSP <meta>, and every inline script and style is hashed in it,
//    structured-data blocks included.
const inlineBlocks = (html, tag) =>
  [...html.matchAll(new RegExp(`<${tag}(\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'gi'))]
    .map((match) => ({ attrs: match[1] ?? '', body: match[2] }))
    .filter(({ attrs }) => !/\ssrc\s*=/.test(attrs));
const hashes = (body) =>
  ['sha256', 'sha384', 'sha512'].map((alg) => `'${alg}-${createHash(alg).update(body).digest('base64')}'`);

const cspProblems = [];
for (const { name, html } of pages) {
  const policy = html.match(/<meta[^>]*http-equiv=["']?content-security-policy["']?[^>]*content="([^"]*)"/i)?.[1];
  if (!policy) {
    cspProblems.push(`${name}: no Content-Security-Policy <meta>`);
    continue;
  }
  for (const tag of ['script', 'style']) {
    for (const { body } of inlineBlocks(html, tag)) {
      if (!hashes(body).some((hash) => policy.includes(hash))) {
        cspProblems.push(`${name}: inline <${tag}> with no hash in the policy: ${body.slice(0, 60)}...`);
      }
    }
  }
}
check('CSP <meta> on every page, with a hash for every inline script and style', cspProblems);

// 3. Nothing the CSP would block silently, and nothing the HTML checker rejects: style
//    attributes, data: URIs, and a <style> element outside <head>.
check(
  'no style="" attributes, no data: URIs and no <style> in <body>',
  pages.flatMap(({ name, html }) => [
    ...(/<[^>]+\sstyle\s*=\s*["']/i.test(html) ? [`${name}: style="" attribute`] : []),
    ...(/(src|href|srcset|poster)\s*=\s*["']data:/i.test(html) ? [`${name}: data: URI`] : []),
    ...(/<style[\s>]/i.test(html.slice(html.search(/<body[\s>]/i))) ? [`${name}: <style> in <body>`] : []),
  ]),
);

// 4. The floor every page stands on: language, charset first, a zoomable viewport, a unique
//    title, a description, a theme color, the icon links, the manifest link and exactly one
//    <h1>. The theme color is one <meta>, or one for each color scheme.
const titles = new Map();
for (const { name, html } of pages) titles.set(titleOf(html), [...(titles.get(titleOf(html)) ?? []), name]);
const THEME_COLOR_PAIR = ['(prefers-color-scheme: dark)', '(prefers-color-scheme: light)'];
const themeColorOk = (html) => {
  const metas = tags(html, 'meta').filter((tag) => attr(tag, 'name') === 'theme-color');
  const media = metas.map((tag) => attr(tag, 'media') ?? '').sort();
  if (metas.some((tag) => (attr(tag, 'content') ?? '').trim() === '')) return false;
  return (media.length === 1 && media[0] === '') || media.join() === THEME_COLOR_PAIR.join();
};
check(
  'every page has lang, charset, viewport, a unique title, a description, icons and one <h1>',
  pages.flatMap(({ name, html }) => {
    const viewport = meta(html, 'viewport')[0] ?? '';
    const sameTitle = titles.get(titleOf(html));
    const icons = linkHref(html, 'icon');
    return [
      ...(/<html[^>]*\slang="[a-z]{2,3}(-[A-Za-z0-9]+)*"/.test(html) ? [] : [`${name}: <html> has no lang`]),
      ...(/<head[^>]*>\s*<meta charset="utf-8">/i.test(html) ? [] : [`${name}: <meta charset> is not first in <head>`]),
      ...(/width=device-width/.test(viewport) ? [] : [`${name}: no viewport`]),
      ...(/user-scalable\s*=\s*(no|0)|maximum-scale/i.test(viewport) ? [`${name}: viewport disables zoom`] : []),
      ...(titleOf(html).trim() === '' ? [`${name}: empty <title>`] : []),
      ...(sameTitle.length > 1 ? [`${name}: shares its <title> with ${sameTitle.filter((other) => other !== name).join(', ')}`] : []),
      ...((meta(html, 'description')[0] ?? '').trim() === '' ? [`${name}: no meta description`] : []),
      ...(themeColorOk(html) ? [] : [`${name}: needs one theme-color, or one for each of ${THEME_COLOR_PAIR.join(' and ')}`]),
      ...(icons.includes('/favicon.ico') && icons.includes('/favicon.svg') ? [] : [`${name}: missing an icon link`]),
      ...(linkHref(html, 'apple-touch-icon').length === 1 ? [] : [`${name}: no apple-touch-icon link`]),
      ...(linkHref(html, 'manifest').length === 1 ? [] : [`${name}: no manifest link`]),
      ...((html.match(/<h1[\s>]/gi) ?? []).length === 1 ? [] : [`${name}: needs exactly one <h1>`]),
    ];
  }),
);

// 5. Icons and the share card are what their names say. A PNG renamed to .ico works only
//    because browsers sniff it, and a wrong-sized share card is cropped by every platform.
const bytes = (name) => (inDist(name) ? readFileSync(join(DIST, name)) : Buffer.alloc(0));
const PNG_SIGNATURE = '89504e470d0a1a0a';
// The sizes inside an ICO file: a 6-byte header, then one 16-byte entry per image.
const icoSizes = (data) =>
  data.subarray(0, 4).toString('hex') === '00000100'
    ? Array.from({ length: data.readUInt16LE(4) }, (_, i) => `${data[6 + 16 * i] || 256}x${data[7 + 16 * i] || 256}`)
    : null;
const ico = icoSizes(bytes('favicon.ico'));
let manifest = null;
try {
  manifest = JSON.parse(text('manifest.webmanifest'));
} catch {
  // Reported below.
}
check('icons, share card and manifest are well formed', [
  ...(ico === null ? ['favicon.ico is not an ICO file'] : []),
  ...(ico !== null && !ico.includes('32x32') ? [`favicon.ico holds ${ico.join(', ') || 'no images'}, but the page links it as 32x32`] : []),
  ...(/<svg[\s>]/.test(text('favicon.svg')) ? [] : ['favicon.svg is not an SVG file']),
  ...Object.entries(PNG_SIZES).flatMap(([name, [width, height]]) => {
    const data = bytes(name);
    if (data.subarray(0, 8).toString('hex') !== PNG_SIGNATURE) return [`${name} is not a PNG file`];
    const size = `${data.readUInt32BE(16)}x${data.readUInt32BE(20)}`;
    return size === `${width}x${height}` ? [] : [`${name} is ${size}, expected ${width}x${height}`];
  }),
  ...(manifest === null
    ? ['manifest.webmanifest is not valid JSON']
    : [
        ...(manifest.name && manifest.short_name ? [] : ['manifest has no name or short_name']),
        ...(Array.isArray(manifest.icons) && manifest.icons.length > 0 ? [] : ['manifest lists no icons']),
        ...(manifest.icons ?? [])
          .filter((icon) => !inDist(String(icon.src).replace(/^\//, '')))
          .map((icon) => `manifest icon ${icon.src} does not exist`),
      ]),
]);

// 6. Indexability: exactly one of a noindex robots meta or a canonical link. Never both, never
//    neither. The 404 page is always noindex.
check(
  'each page has exactly one of noindex or canonical; 404 is noindex',
  pages.flatMap(({ name, html }) => {
    const noindex = hasNoindex(html);
    const canonical = canonicalOf(html);
    if (name === '404.html') return noindex && !canonical ? [] : [`${name}: must be noindex with no canonical`];
    if (noindex && canonical) return [`${name}: both noindex and canonical`];
    if (!noindex && !canonical) return [`${name}: neither noindex nor canonical`];
    return [];
  }),
);

// 7. The launch switch moves every consumer together, or the build fails. A site is launched
//    when its pages carry canonicals. Launched: one origin; every page has a share card whose
//    URL is its canonical; robots.txt names sitemap.xml; sitemap.xml lists exactly the
//    indexable pages; structured data parses. Not launched: nothing states an absolute URL,
//    and neither sitemap.xml nor llms.txt exists.
const indexable = pages.filter(({ html }) => canonicalOf(html));
const launched = indexable.length > 0;
const origins = [...new Set(indexable.map(({ html }) => new URL(canonicalOf(html)).origin))];
const origin = origins[0];
const sitemapLocs = [...text('sitemap.xml').matchAll(/<loc>([^<]*)<\/loc>/g)].map((match) => match[1]);
const blocksAi = /^user-agent:\s*GPTBot\s*$/im.test(robots);
const switchProblems = [];
if (launched) {
  if (origins.length > 1) switchProblems.push(`canonicals use more than one origin: ${origins.join(', ')}`);
  if (!robots.includes(`Sitemap: ${origin}/sitemap.xml`)) switchProblems.push(`robots.txt has no "Sitemap: ${origin}/sitemap.xml" line`);
  if (!inDist('sitemap.xml')) switchProblems.push('sitemap.xml does not exist');
  const canonicals = indexable.map(({ html }) => canonicalOf(html));
  for (const url of canonicals.filter((url) => !sitemapLocs.includes(url))) switchProblems.push(`sitemap.xml does not list ${url}`);
  for (const url of sitemapLocs.filter((url) => !canonicals.includes(url))) switchProblems.push(`sitemap.xml lists ${url}, which is not an indexable page`);
  if (inDist('llms.txt') === blocksAi) {
    switchProblems.push(blocksAi ? 'llms.txt exists although robots.txt blocks AI crawlers' : 'llms.txt is missing although robots.txt allows AI crawlers');
  }
  for (const { name, html } of indexable) {
    const canonical = canonicalOf(html);
    const image = meta(html, 'og:image')[0] ?? '';
    if (servedPath(name) !== new URL(canonical).pathname) switchProblems.push(`${name}: canonical ${canonical} is not this page`);
    if (meta(html, 'og:url')[0] !== canonical) switchProblems.push(`${name}: og:url is not the canonical`);
    for (const key of ['og:type', 'og:site_name', 'og:locale', 'og:title', 'og:description', 'og:image:alt', 'twitter:card']) {
      if ((meta(html, key)[0] ?? '').trim() === '') switchProblems.push(`${name}: no ${key}`);
    }
    if (!image.startsWith(`${origin}/`) || !inDist(image.slice(origin.length + 1))) switchProblems.push(`${name}: og:image "${image}" is not a file on this site`);
    for (const block of jsonLdBlocks(html)) {
      try {
        if (JSON.parse(block)['@context'] !== 'https://schema.org') switchProblems.push(`${name}: structured data has no schema.org @context`);
      } catch {
        switchProblems.push(`${name}: structured data is not valid JSON`);
      }
    }
  }
  if (!jsonLdBlocks(text('index.html')).some((block) => /"@type":"WebSite"/.test(block))) switchProblems.push('index.html: no WebSite structured data');
} else {
  if (/^sitemap:/im.test(robots)) switchProblems.push('robots.txt names a sitemap before launch');
  for (const name of ['sitemap.xml', 'llms.txt']) if (inDist(name)) switchProblems.push(`${name} exists before launch`);
  for (const { name, html } of pages) {
    if (meta(html, 'og:url').length || meta(html, 'og:image').length) switchProblems.push(`${name}: share card before launch`);
    if (jsonLdBlocks(html).length) switchProblems.push(`${name}: structured data before launch`);
  }
}
check(`the launch switch is applied everywhere (this build is ${launched ? 'LAUNCHED' : 'not launched'})`, switchProblems);

// 8. The sitemap page links every built page except the 404, so a page cannot be added
//    without entering the registry (src/lib/pages.ts) that sitemap.xml and llms.txt read.
const sitemapPageLinks = new Set(tags(text('sitemap.html'), 'a').map((tag) => attr(tag, 'href')));
check(
  'the sitemap page lists every page',
  pages
    .filter(({ name }) => name !== '404.html' && !sitemapPageLinks.has(servedPath(name)))
    .map(({ name }) => `${servedPath(name)} is built but is not on the sitemap page: add it to src/lib/pages.ts`),
);

// 9. A launched site carries none of the starter's placeholders.
check('a launched site has no starter placeholders', [
  ...(launched
    ? Object.entries(STARTER_ASSETS)
        .filter(([name, sha256]) => createHash('sha256').update(bytes(name)).digest('hex') === sha256)
        .map(([name]) => `${name} is still the starter's: replace it in public/`)
    : []),
  ...indexable.flatMap(({ name, html }) => [
    ...(/^https?:\/\/(www\.)?example\.com(\/|$)/i.test(canonicalOf(html)) ? [`${name}: canonical is still example.com`] : []),
    ...(html.includes('data-starter-placeholder') ? [`${name}: starter placeholder text`] : []),
    ...(/<title>[^<]*Site name/.test(html) ? [`${name}: title still says "Site name"`] : []),
    ...(meta(html, 'og:image:alt')[0] === STARTER_ALT ? [`${name}: share image alt is still the starter's`] : []),
  ]),
]);

// 10. robots.txt never blocks crawling, before or after launch: a blocked page cannot show
//     its noindex. The <meta name="robots"> does the pre-launch job.
const blocksAll = robots
  .split(/\n\s*\n/)
  .some((group) => /^user-agent:\s*\*\s*$/im.test(group) && /^disallow:\s*\/\s*$/im.test(group));
check('robots.txt never blocks everything', blocksAll ? ['"Disallow: /" applies to every crawler'] : []);

// 11. Weight: only the listed pages load JavaScript, and the JavaScript, the CSS and the
//     largest page each stay inside a budget. A structured-data block is data, not script,
//     and the theme script is allowed everywhere, byte for byte.
const withoutAllowedScripts = (html) => {
  const rest = html.replace(/<script[^>]*type="application\/ld\+json"[^>]*>[\s\S]*?<\/script>/gi, '');
  return themeScript === null ? rest : rest.replaceAll(`<script>${themeScript}</script>`, '');
};
const loadsJs = (html) => /<script[\s>]|<astro-island[\s>]/i.test(withoutAllowedScripts(html));
check(
  `${PAGES_WITH_JS.length ? `only ${PAGES_WITH_JS.join(', ')}` : 'no page'} loads JavaScript, beyond ${THEME_SCRIPT}`,
  pages.filter(({ name, html }) => !PAGES_WITH_JS.includes(name) && loadsJs(html)).map(({ name }) => name),
);
const jsKB =
  files
    .filter((path) => rel(path).startsWith('_astro/') && path.endsWith('.js'))
    .reduce((total, path) => total + gzipSync(readFileSync(path), { level: 9 }).length, 0) / 1024;
check(`JS is ${jsKB.toFixed(1)} KB gzipped (budget ${JS_BUDGET_KB} KB)`, jsKB <= JS_BUDGET_KB ? [] : ['over budget']);
const cssKB =
  files
    .filter((path) => rel(path).startsWith('_astro/') && path.endsWith('.css'))
    .reduce((total, path) => total + gzipSync(readFileSync(path), { level: 9 }).length, 0) / 1024;
check(`CSS is ${cssKB.toFixed(1)} KB gzipped (budget ${CSS_BUDGET_KB} KB)`, cssKB <= CSS_BUDGET_KB ? [] : ['over budget']);
const [largest = { name: 'none', kb: 0 }] = pages
  .map(({ name, html }) => ({ name, kb: gzipSync(html, { level: 9 }).length / 1024 }))
  .sort((a, b) => b.kb - a.kb);
check(
  `the largest page, ${largest.name}, is ${largest.kb.toFixed(1)} KB gzipped (budget ${PAGE_BUDGET_KB} KB)`,
  largest.kb <= PAGE_BUDGET_KB ? [] : ['over budget: split the record list into pages'],
);

// 12. Internal links, assets and #fragments point at something that exists. Links to pages use
//     the form the host serves without a redirect: /terms for terms.html, and a trailing slash
//     only for a folder's index.html.
const idsOf = (html) => new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]));
const pageByName = new Map(pages.map((page) => [page.name, page]));
const linkProblems = [];
for (const { name, html } of pages) {
  const urls = [...html.matchAll(/\s(?:href|src|component-url|renderer-url)="([^"]*)"/g)].map((match) => match[1]);
  for (const url of urls) {
    if (/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(url)) continue; // absolute URL: not ours to check
    const [pathAndQuery, fragment] = url.split('#');
    const path = pathAndQuery.split('?')[0];
    let target = name;
    if (path !== '') {
      if (!path.startsWith('/')) {
        linkProblems.push(`${name}: relative link "${url}" (use a root-relative path)`);
        continue;
      }
      const file = path.slice(1);
      if (path.endsWith('.html')) {
        linkProblems.push(`${name}: "${url}" names the .html file (link the page without it)`);
        continue;
      }
      if (path.endsWith('/')) target = `${file}index.html`;
      else target = inDist(`${file}.html`) ? `${file}.html` : file;
      if (!inDist(target)) {
        linkProblems.push(
          `${name}: "${url}" does not exist in ${DIST}/ (a page link has no trailing slash; only a folder index ends in one)`,
        );
        continue;
      }
    }
    if (fragment && pageByName.has(target) && !idsOf(pageByName.get(target).html).has(fragment)) {
      linkProblems.push(`${name}: "${url}" points at a missing id`);
    }
  }
}
check('internal links, assets and #fragments resolve', linkProblems);

// 13. Residue that should never reach production.
check(
  'no localhost or TODO in built HTML',
  pages.filter(({ html }) => /localhost|\bTODO\b/.test(html)).map(({ name }) => name),
);

// 14. Data never renders as raw HTML. The structured-data component is one exception, and
//     the component that inlines the theme script the other.
check(
  `src/ uses set:html only in ${SET_HTML_ALLOWED.join(', ')}`,
  walk('src')
    .map((path) => path.split(sep).join('/'))
    .filter((path) => /\.(astro|tsx?|jsx?|mdx?)$/.test(path) && !SET_HTML_ALLOWED.includes(path))
    .filter((path) => /set:html|dangerouslySetInnerHTML/.test(readFileSync(path, 'utf8'))),
);

// 15. The host's limits on what one deploy may upload. Wrangler's "Read N files" line counts
//     folders too, so it prints a larger number than this check. Its upload list does not.
check(
  `${files.length} files (limit ${MAX_FILES}), none over ${MAX_FILE_MIB} MiB`,
  [
    ...(files.length > MAX_FILES ? [`${files.length} files is over the limit of ${MAX_FILES}`] : []),
    ...files
      .filter((path) => statSync(path).size > MAX_FILE_MIB * 1024 * 1024)
      .map((path) => `${rel(path)} is ${(statSync(path).size / 1024 / 1024).toFixed(1)} MiB`),
  ],
);

// 16. One YAML file drives two outputs: a static page per record, and the island's props,
//     which Astro writes into the home page's HTML. The props must hold every record that
//     has a page, and only the fields of RecordSummary in src/lib/records.ts: anything more
//     is published in the page source without anyone choosing to.
const SUMMARY_SOURCE = 'src/lib/records.ts';
const summaryFields = (existsSync(SUMMARY_SOURCE) ? readFileSync(SUMMARY_SOURCE, 'utf8') : '')
  .match(/export type RecordSummary = \{([\s\S]*?)\n\};/)?.[1]
  .match(/^\s+\w+\??:/gm)
  ?.map((line) => line.trim().replace(/\??:$/, ''));
// Astro serializes island props as [type, value] pairs: 0 a plain value or object, 1 an array.
const revive = ([type, value]) =>
  type === 1
    ? value.map(revive)
    : type === 0 && value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, revive(inner)]))
      : value;
const unescape = (value) => value.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const islandRecords = pages.flatMap(({ name, html }) =>
  tags(html, 'astro-island').flatMap((tag) => {
    const props = attr(tag, 'props');
    if (!props) return [];
    const records = revive([0, JSON.parse(unescape(props))]).records;
    return Array.isArray(records) ? [{ name, records }] : [];
  }),
);
const recordPages = pages.map(({ name }) => name.match(/^records\/([^/]+)\.html$/)?.[1]).filter(Boolean);
check(
  `the island's props hold every record and only the fields of RecordSummary`,
  summaryFields === undefined
    ? [`cannot read the RecordSummary type from ${SUMMARY_SOURCE}`]
    : islandRecords.flatMap(({ name, records }) => {
        const ids = records.map((record) => record.id);
        return [
          ...records.flatMap((record) =>
            Object.keys(record)
              .filter((key) => !summaryFields.includes(key))
              .map((key) => `${name}: record "${record.id}" carries "${key}", which RecordSummary does not have`),
          ),
          ...recordPages.filter((id) => !ids.includes(id)).map((id) => `${name}: /records/${id} is built, but its record is not in the props`),
          ...ids.filter((id) => !recordPages.includes(id)).map((id) => `${name}: "${id}" is in the props, but /records/${id} is not built`),
        ];
      }),
);

// 17. The demo switch moves every consumer together. On: the home page carries the record
//     browser, an island with the records in its props. Off: no page carries it. A site's
//     own islands are not this check's business: check 11 decides which pages may load
//     JavaScript.
check(
  `the demo switch is applied everywhere (demo is ${DEMO === undefined ? 'UNREADABLE' : DEMO === 'true' ? 'ON' : 'OFF'})`,
  DEMO === undefined
    ? ['cannot read "demo: true," or "demo: false," from src/site.ts']
    : DEMO === 'true'
      ? islandRecords.some(({ name }) => name === 'index.html')
        ? []
        : ['demo is on, but index.html has no island holding the records']
      : islandRecords.map(({ name }) => `demo is off, but ${name} still has the record browser`),
);

// 18. Every record in the YAML has an id, no id repeats, and each id has a page. Astro's file
//     loader logs a record with no id and skips it, and only warns on a repeated id, so
//     neither stops the build on its own, and check 16 compares two outputs of that same
//     loader. So the YAML is read here directly: one record per line that starts with "- ".
const RECORDS_SOURCE = 'src/data/records.yml';
const recordItems = existsSync(RECORDS_SOURCE) ? readFileSync(RECORDS_SOURCE, 'utf8').split(/^- /m).slice(1) : null;
const yamlIds = (recordItems ?? []).map((item) =>
  `  ${item}`.match(/^  id:[ \t]*(.*?)[ \t]*$/m)?.[1].replace(/^(['"])(.*)\1$/, '$2'),
);
check(
  `${RECORDS_SOURCE}: ${yamlIds.length} records, each with its own id and a page`,
  recordItems === null
    ? [`cannot read ${RECORDS_SOURCE}`]
    : [
        ...yamlIds.flatMap((id, i) => (id ? [] : [`record ${i + 1} has no id, so the build left it out`])),
        ...yamlIds.filter((id, i) => id && yamlIds.indexOf(id) !== i).map((id) => `"${id}" is the id of more than one record`),
        ...[...new Set(yamlIds.filter(Boolean))].filter((id) => !recordPages.includes(id)).map((id) => `"${id}" has no page at /records/${id}`),
        ...recordPages.filter((id) => !yamlIds.includes(id)).map((id) => `/records/${id} is built, but no record has that id`),
      ],
);

console.log(failed ? '\nverify-dist: FAILED' : `\nverify-dist: ${pages.length} pages checked, all passed`);
process.exit(failed ? 1 : 0);
