// Next.js writes a few inline <script> tags into every exported page (its own start-up data).
// A strict policy can't allow "any inline script", so each one is allowed by its exact hash instead.
// The policy goes into the page itself, which means it always matches the build it ships with.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import nextEnv from '@next/env';

const OUT = fileURLToPath(new URL('../out/', import.meta.url));

// The only outside address the page may talk to. Next.js reads the same variable, also from .env files.
nextEnv.loadEnvConfig(fileURLToPath(new URL('..', import.meta.url)), false, { info() {}, error: console.error });
const sync = (process.env.NEXT_PUBLIC_SYNC_URL ?? '').trim();
const syncOrigin = sync && new URL(sync).origin;
if (syncOrigin && !/^https:|^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(syncOrigin)) throw new Error('NEXT_PUBLIC_SYNC_URL must be an https address');

function* htmlFiles(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* htmlFiles(path);
    else if (name.endsWith('.html')) yield path;
  }
}

const executable = (attrs) => {
  if (/\ssrc\s*=/.test(attrs)) return false;
  const type = /\stype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1];
  return !type || type === 'module' || type === 'text/javascript';
};

let pages = 0;
let hashes = 0;
for (const file of htmlFiles(OUT)) {
  let html = readFileSync(file, 'utf8');
  const found = new Set();
  for (const m of html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (executable(m[1] ?? '') && (m[2] ?? '').length) found.add(`'sha256-${createHash('sha256').update(m[2], 'utf8').digest('base64')}'`);
  }
  const policy = [
    "default-src 'none'",
    ["script-src 'self' 'wasm-unsafe-eval'", ...found].join(' '),
    "worker-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    ["connect-src 'self'", syncOrigin].filter(Boolean).join(' '),
    "manifest-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
  if (!html.includes('<head>')) throw new Error(`no <head> in ${file}`);
  html = html.replace('<head>', `<head><meta http-equiv="Content-Security-Policy" content="${policy}">`);
  writeFileSync(file, html);
  pages++;
  hashes += found.size;
}
if (!pages) throw new Error('no pages found in out/');
console.log(`content security policy added to ${pages} pages (${hashes} inline scripts allowed by hash${syncOrigin ? `, sync at ${syncOrigin}` : ', no sync'})`);
