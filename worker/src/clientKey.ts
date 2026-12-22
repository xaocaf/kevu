/** Groups requests from one client. The address is set by Cloudflare itself, so a
 *  client cannot choose it. An IPv6 user owns a whole /64, so that counts as one. */
export function clientKey(ip: string | null): string {
  if (!ip) return 'unknown';
  if (!ip.includes(':')) return ip;
  const [head = '', tail] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const gap = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  return [...left, ...Array<string>(gap).fill('0'), ...right].slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '').toLowerCase()).join(':');
}
