import { deriveInline, type KdfParams } from './kdf';

interface Job { password: Uint8Array; salt: Uint8Array; params: KdfParams }

const scope = self as unknown as {
  onmessage: ((ev: MessageEvent<Job>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

scope.onmessage = (ev) => {
  const { password, salt, params } = ev.data;
  deriveInline(password, salt, params)
    .then((key) => scope.postMessage({ key }, [key.buffer]))
    .catch(() => scope.postMessage({ error: 'key derivation failed' }))
    .finally(() => password.fill(0));
};
