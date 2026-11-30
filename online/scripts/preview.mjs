// Serves out/ with the same security headers Vercel will send (from vercel.json), for checking a build locally.
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = fileURLToPath(new URL('../out/', import.meta.url));
const PORT = Number(process.env.PORT ?? 4173);
const rules = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')).headers.map((r) => ({
  re: new RegExp(`^${r.source}$`),
  headers: r.headers,
}));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.ico': 'image/x-icon', '.map': 'application/json' };

function resolve(url) {
  const path = normalize(decodeURIComponent(url.split('?')[0])).replace(/^(\.\.[/\\])+/, '');
  for (const candidate of [path, path + '.html', join(path, 'index.html')]) {
    const full = join(OUT, candidate);
    if (full.startsWith(OUT) && existsSync(full) && statSync(full).isFile()) return full;
  }
  return null;
}

createServer((req, res) => {
  const url = req.url ?? '/';
  const file = resolve(url);
  const headers = {};
  for (const r of rules) if (r.re.test(url.split('?')[0])) for (const h of r.headers) headers[h.key] = h.value;
  const target = file ?? join(OUT, '404.html');
  res.writeHead(file ? 200 : 404, { ...headers, 'Content-Type': types[extname(target)] ?? 'application/octet-stream' });
  res.end(existsSync(target) ? readFileSync(target) : 'not found');
}).listen(PORT, () => console.log(`http://localhost:${PORT}`));
