/** Address of the sync API, fixed when the site is built. Empty: this site has no sync and never shows it. */
export const SYNC_URL = (process.env.NEXT_PUBLIC_SYNC_URL ?? '').trim().replace(/\/+$/, '');
