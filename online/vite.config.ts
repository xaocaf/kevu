import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

interface HeaderRule { source: string; headers: { key: string; value: string }[] }

// the preview server serves the same security headers as production (vercel.json).
const rules = (JSON.parse(readFileSync(new URL('./vercel.json', import.meta.url), 'utf8')) as { headers: HeaderRule[] }).headers;
const previewHeaders: Record<string, string> = {};
for (const h of rules[0]?.headers ?? []) previewHeaders[h.key] = h.value;

export default defineConfig({
  build: { target: 'es2022', sourcemap: false, assetsInlineLimit: 0 },
  worker: { format: 'es' },
  preview: { headers: previewHeaders },
  test: { environment: 'node', include: ['tests/**/*.test.ts'], testTimeout: 120000 },
});
