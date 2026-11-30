import { argon2id } from 'hash-wasm';

export interface KdfParams {
  timeCost: number;
  memoryKib: number;
  parallelism: number;
}

export const KEY_LEN = 32;

/** Turns a UTF-8 password and a salt into a 32-byte key. Must be Argon2id, version 0x13. */
export type Deriver = (password: Uint8Array, salt: Uint8Array, params: KdfParams) => Promise<Uint8Array>;

export const deriveInline: Deriver = async (password, salt, params) =>
  argon2id({
    password,
    salt,
    parallelism: params.parallelism,
    iterations: params.timeCost,
    memorySize: params.memoryKib,
    hashLength: KEY_LEN,
    outputType: 'binary',
  });

interface Reply { key?: Uint8Array; error?: string }

/** Runs the derivation in a throwaway worker so the page stays responsive and the 256 MiB of wasm memory is released afterwards. */
export const deriveInWorker: Deriver = (password, salt, params) =>
  new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./argon.worker.ts', import.meta.url), { type: 'module' });
    const finish = () => worker.terminate();
    worker.onmessage = (ev: MessageEvent<Reply>) => {
      finish();
      if (ev.data.key) resolve(ev.data.key);
      else reject(new Error(ev.data.error ?? 'key derivation failed'));
    };
    worker.onerror = () => {
      finish();
      reject(new Error('key derivation failed'));
    };
    const pw = password.slice();
    worker.postMessage({ password: pw, salt, params }, [pw.buffer]);
  });

export const defaultDeriver: Deriver = typeof Worker === 'undefined' ? deriveInline : deriveInWorker;
