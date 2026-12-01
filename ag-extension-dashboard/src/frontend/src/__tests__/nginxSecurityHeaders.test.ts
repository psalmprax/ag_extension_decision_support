import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * nginx only inherits add_header from the server block when a location sets none of its own.
 * The SPA page and the static assets have their own Cache-Control, so for a long time they
 * went out with no security headers at all. Every location that adds a header must include
 * the shared list again.
 */
const conf = readFileSync(resolve(__dirname, '../../nginx.conf'), 'utf8');
const snippet = readFileSync(resolve(__dirname, '../../security-headers.conf'), 'utf8');
const INCLUDE = 'include /etc/nginx/snippets/security-headers.conf;';

function locationBlocks(text: string): Array<{ head: string; body: string }> {
  const blocks: Array<{ head: string; body: string }> = [];
  const re = /location\s+([^{]+)\{/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    let depth = 1;
    let i = re.lastIndex;
    while (depth > 0 && i < text.length) {
      if (text[i] === '{') depth++;
      if (text[i] === '}') depth--;
      i++;
    }
    blocks.push({ head: match[1].trim(), body: text.slice(re.lastIndex, i - 1) });
  }
  return blocks;
}

describe('nginx security headers', () => {
  it('lists the headers once, in the shared file', () => {
    for (const header of ['Content-Security-Policy', 'Strict-Transport-Security', 'X-Frame-Options', 'X-Content-Type-Options', 'Referrer-Policy', 'Permissions-Policy', 'Cross-Origin-Opener-Policy']) {
      expect(snippet).toContain(`add_header ${header}`);
      expect(conf).not.toContain(`add_header ${header}`);
    }
  });

  it('includes them at server level', () => {
    const serverLevel = conf.slice(0, conf.search(/^\s*location\s/m));
    expect(serverLevel).toContain(INCLUDE);
  });

  it('includes them again in every location that adds its own header', () => {
    const withHeaders = locationBlocks(conf).filter(block => /add_header/.test(block.body));
    expect(withHeaders.length).toBeGreaterThan(0);
    for (const block of withHeaders) expect({ location: block.head, includes: block.body.includes(INCLUDE) }).toEqual({ location: block.head, includes: true });
  });

  // The page draws tiles as images (img-src), and the service worker fetches the same tiles to
  // cache them for offline use, which counts as a connection (connect-src). The service worker
  // file gets this policy too, so a tile host missing from connect-src fails every tile.
  it('allows the map tile servers both as images and as connections from the service worker', () => {
    const csp = snippet.match(/Content-Security-Policy "([^"]+)"/)![1];
    const directive = (name: string) => csp.split(';').map(part => part.trim()).find(part => part.startsWith(`${name} `))!.split(/\s+/);
    for (const host of ['https://tile.openstreetmap.org', 'https://*.tile.openstreetmap.org', 'https://server.arcgisonline.com', 'https://*.tile.opentopomap.org']) {
      expect(directive('img-src')).toContain(host);
      expect(directive('connect-src')).toContain(host);
    }
  });

  // Read-aloud answers come back as base64 audio and play from a data: URL (recorded voice notes
  // play from blob: URLs). With media-src 'self' alone the browser refuses to load them.
  it('runs only script files from allowed hosts, never script written into the page', () => {
    const csp = snippet.match(/Content-Security-Policy "([^"]+)"/)![1];
    // script-src-elem and script-src-attr override script-src for <script> tags and on…=
    // attributes, so all three count. 'unsafe-inline' in any lets injected markup run.
    for (const name of ['script-src', 'script-src-elem', 'script-src-attr']) {
      const directive = csp.split(';').map(part => part.trim()).find(part => part.startsWith(`${name} `));
      expect(directive, name).not.toMatch(/'unsafe-inline'|'unsafe-eval'/);
    }
    // The page itself must then carry none: one script, loaded from a file.
    const page = readFileSync(resolve(__dirname, '../../index.html'), 'utf8');
    expect(page.match(/<script(?![^>]*\bsrc=)[^>]*>/g) ?? []).toEqual([]);
    expect(page.match(/\son[a-z]+\s*=\s*["']/g) ?? []).toEqual([]);
  });

  it('applies no inline style except the toast styles carrying the page load’s nonce', () => {
    const csp = snippet.match(/Content-Security-Policy "([^"]+)"/)![1];
    const directive = (name: string) => csp.split(';').map(part => part.trim()).find(part => part.startsWith(`${name} `));
    for (const name of ['style-src', 'style-src-elem']) expect(directive(name), name).not.toContain("'unsafe-inline'");
    expect(directive('style-src-elem')).toContain("'nonce-$request_id'");
    expect(directive('style-src-attr')).toBe("style-src-attr 'none'");
    // The page gets the same nonce as the header, through sub_filter on the page's own location.
    const page = locationBlocks(conf).find(block => block.head === '/')!;
    expect(page.body).toContain("sub_filter '__CSP_NONCE__' $request_id;");
    const html = readFileSync(resolve(__dirname, '../../index.html'), 'utf8');
    expect(html).toContain('<meta name="csp-nonce" content="__CSP_NONCE__" />');
    expect(html).not.toMatch(/<style[\s>]|\sstyle=/);
  });

  it('lets spoken answers and voice notes play', () => {
    const csp = snippet.match(/Content-Security-Policy "([^"]+)"/)![1];
    const media = csp.split(';').map(part => part.trim()).find(part => part.startsWith('media-src '))!.split(/\s+/);
    expect(media).toEqual(expect.arrayContaining(["'self'", 'data:', 'blob:']));
  });

  it('never caches the service worker as immutable', () => {
    const worker = locationBlocks(conf).find(block => block.head.endsWith('= /sw.js'));
    expect(worker?.body).toContain('add_header Cache-Control "no-cache";');
  });

  it('draws the street map from the host the offline download stores tiles under', async () => {
    const { TILE_LAYERS } = await import('@/components/map/mapConstants');
    const offline = readFileSync(resolve(__dirname, '../lib/offlineTiles.ts'), 'utf8');
    expect(TILE_LAYERS.street.url).toBe('https://tile.openstreetmap.org/{z}/{x}/{y}.png');
    expect(offline).toContain('https://tile.openstreetmap.org/${z}/${x}/${y}.png');
  });

  it('isolates the page from other sites\' windows, but keeps the windows it opens itself', () => {
    expect(snippet).toContain('add_header Cross-Origin-Opener-Policy "same-origin-allow-popups" always;');
  });

  it('serves a real robots.txt, and marks every staging response noindex', () => {
    const robots = locationBlocks(conf).find(block => block.head === '= /robots.txt');
    expect(robots?.body).toContain('try_files $uri =404;');
    expect(robots?.body).toContain(INCLUDE);
    // Crawlers may fetch staging pages, so they see the noindex; a Disallow would hide it from them.
    expect(robots?.body).not.toContain('Disallow');
    expect(conf).toMatch(/map \$host \$robots_tag \{\s*~\*\^staging\\\.\s+"noindex, nofollow";\s*default\s+"";\s*\}/);
    expect(snippet).toContain('add_header X-Robots-Tag $robots_tag always;');
    const file = readFileSync(resolve(__dirname, '../../public/robots.txt'), 'utf8');
    const rules = file.split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('#'));
    expect(rules).toEqual(['User-agent: *', 'Allow: /', 'Disallow: /api/']);
  });
});
