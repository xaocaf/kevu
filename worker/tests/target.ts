/** Runs the real Worker with a local, throwaway D1 database. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { createTestHarness } from 'wrangler';
import { D1CloudDb, type CloudDb, type D1Like } from '../src/db';

export const SITE = 'https://kevu.example';

export interface Target {
  base: string;
  db: CloudDb;
  d1: D1Like;
  /** Makes stored versions look older. */
  age: (fileId: string, fromRevision: number, to: Date) => Promise<void>;
  /** Every stored value as text, to look for things that must never be there. */
  dump: () => Promise<string>;
  close: () => Promise<void>;
}

export async function startTarget(vars: Record<string, number | string> = {}): Promise<Target> {
  const path = fileURLToPath(new URL('../wrangler.jsonc', import.meta.url));
  const config = ts.parseConfigFileTextToJson(path, readFileSync(path, 'utf8')).config;
  const server = createTestHarness({ workers: [{ config: { ...config, vars: { ...config.vars, ALLOWED_ORIGINS: SITE, ...vars } } }] });
  const { url } = await server.listen();
  const worker = server.getWorker();
  await worker.applyD1Migrations('KEVU_D1_DB' as never);
  const d1 = (await worker.getEnv() as { KEVU_D1_DB: D1Like }).KEVU_D1_DB;
  return {
    base: url.origin,
    db: new D1CloudDb(d1),
    d1,
    age: async (fileId, from, to) => {
      await d1.prepare('UPDATE SyncVersion SET createdAt = ? WHERE fileId = ? AND revision >= ?').bind(to.getTime(), fileId, from).all();
    },
    dump: async () => JSON.stringify(await Promise.all(['Vault', 'Device', 'SyncFile', 'SyncVersion']
      .map(async (t) => (await d1.prepare(`SELECT * FROM ${t}`).all()).results))),
    close: () => server.close(),
  };
}
