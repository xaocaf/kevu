import type { Item } from '../core/types';

export const plural = (n: number, word: string): string => n + ' ' + word + (n === 1 ? '' : 's');
export const now = (): number => Math.floor(Date.now() / 1000);

export function when(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts * 1000);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const day = new Date(d);
  day.setHours(0, 0, 0, 0);
  const days = Math.round((today.getTime() - day.getTime()) / 86400000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return days + ' days ago';
  const opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' };
  if (d.getFullYear() !== today.getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString(undefined, opts);
}

export interface Cat { id: string; name: string; icon: string; re: RegExp | null }

export const CATS: Cat[] = [
  { id: 'email', name: 'Email', icon: 'mail', re: /mail|proton|outlook|hotmail|yahoo|aol|icloud/i },
  { id: 'social', name: 'Social', icon: 'users', re: /facebook|instagram|twitter|tiktok|discord|telegram|vimeo|steam|reddit|snapchat|whatsapp|session|pof\.|linkedin|youtube|x\.com/i },
  { id: 'wallets', name: 'Wallets', icon: 'wallet', re: /wallet|phantom|metamask|trust|ledger|seed|coin|tron|infura|crypto|exodus/i },
  { id: 'finance', name: 'Banking', icon: 'card', re: /bank|paypal|wise|remitly|western union|binance|gate|stripe|revolut|visa|card/i },
  { id: 'dev', name: 'Dev & hosting', icon: 'code', re: /github|gitlab|cloudflare|namecheap|freenom|ftp|host|ngrok|cursor|neon|infinityfree|vercel|api|pgp|db\b|monomv|proxy|vpn|iproyal|kleenscan|tri\.age|threat/i },
  { id: 'wifi', name: 'Wi-Fi', icon: 'wifi', re: /wi-?fi|router|ssid/i },
  { id: 'other', name: 'Other', icon: 'key', re: null },
];
const OTHER = CATS[CATS.length - 1] as Cat;

export const catById = (id: string): Cat => CATS.find((c) => c.id === id) ?? OTHER;

export function categoryOf(item: { category?: string; title?: string; website?: string }): Cat {
  if (item.category) return catById(item.category);
  const hay = [item.title, item.website].join(' ');
  for (const c of CATS) if (c.re?.test(hay)) return c;
  return OTHER;
}

const SETS = ['abcdefghijkmnopqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '!@#$%^&*-_=+?'];

function randInt(n: number): number {
  const buf = new Uint32Array(1);
  const limit = Math.floor(0x100000000 / n) * n;
  do { crypto.getRandomValues(buf); } while ((buf[0] ?? 0) >= limit);
  return (buf[0] ?? 0) % n;
}

export function generate(len?: number): string {
  const all = SETS.join('');
  const out = SETS.map((set) => set.charAt(randInt(set.length)));
  while (out.length < (len || 20)) out.push(all.charAt(randInt(all.length)));
  for (let i = out.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    const a = out[i] as string;
    out[i] = out[j] as string;
    out[j] = a;
  }
  return out.join('');
}

const COMMON = /^(password|passw0rd|qwerty|letmein|welcome|admin|iloveyou|abc123|monkey|dragon|123456|111111)/i;

export function weakness(item: Item, items: Item[]): string | null {
  const pw = item.password || '';
  if (!pw || pw.includes('\n')) return null;
  if (items.some((o) => o.id !== item.id && !o.deleted && o.password === pw)) {
    return 'This password is also used for another item. If one site leaks it, both are at risk.';
  }
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
  if (pw.length < 10 || COMMON.test(pw) || (pw.length < 14 && classes < 3)) {
    return 'This password is easy to guess. Make a stronger one, then change it on the website too.';
  }
  return null;
}

export function ranked(order: string[] | undefined, ids: string[]): string[] {
  const known = (order ?? []).filter((id) => ids.includes(id));
  return known.concat(ids.filter((id) => !known.includes(id)));
}

export function byRank<T>(list: T[], rankOf: (x: T) => number): T[] {
  return list.slice().sort((a, b) => {
    const x = rankOf(a), y = rankOf(b);
    return x === y ? 0 : x < y ? -1 : 1;
  });
}
