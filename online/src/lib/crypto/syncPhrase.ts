/** A sync phrase is 128 bits of randomness, shown as 8 groups of 4 uppercase hex chars.
 *  It is a credential: never stored, logged or placed in a URL. */

const RAW_BYTES = 16;
const GROUP = 4;
const GROUPS = 8;

export class SyncPhraseError extends Error {
  override name = 'SyncPhraseError';
}

export function generateSyncPhrase(): string {
  const raw = crypto.getRandomValues(new Uint8Array(RAW_BYTES));
  try {
    return formatSyncPhrase(raw);
  } finally {
    raw.fill(0);
  }
}

export function formatSyncPhrase(raw: Uint8Array): string {
  if (raw.length !== RAW_BYTES) throw new SyncPhraseError('A sync phrase needs 16 random bytes.');
  const hex = Array.from(raw, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  return (hex.match(new RegExp(`.{${GROUP}}`, 'g')) ?? []).join('-');
}

/** Typed input ignores spaces, dashes and case. */
export function normalizeSyncPhrase(input: string): string {
  return input.replace(/[\s-]/g, '').toUpperCase();
}

export function isSyncPhrase(input: string): boolean {
  return new RegExp(`^[0-9A-F]{${RAW_BYTES * 2}}$`).test(normalizeSyncPhrase(input));
}

/** The 16 raw bytes used as HKDF input; the phrase string itself is not kept. */
export function syncPhraseToBytes(input: string): Uint8Array {
  if (!isSyncPhrase(input)) throw new SyncPhraseError('That is not a sync phrase.');
  const hex = normalizeSyncPhrase(input);
  const out = new Uint8Array(RAW_BYTES);
  for (let i = 0; i < RAW_BYTES; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export { RAW_BYTES as SYNC_PHRASE_BYTES, GROUP as SYNC_PHRASE_GROUP, GROUPS as SYNC_PHRASE_GROUPS };
