/** Event passed to handlers: every event kind the app listens for, with the element types it relies on. */
export type Ev = PointerEvent & KeyboardEvent & SubmitEvent & { currentTarget: HTMLElement; target: HTMLElement };
export type Handler = (e: Ev) => unknown;
export type PropVal = string | number | boolean | null | undefined | Handler;
export type Props = Record<string, PropVal>;
export type Kid = Node | string | number | boolean | null | undefined | Kid[];

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = String(v);
      else if (k === 'value') (el as unknown as HTMLInputElement).value = String(v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as unknown as EventListener);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  appendKids(el, kids);
  return el;
}

function appendKids(el: Element, kids: Kid[]): void {
  for (const kid of kids) {
    if (Array.isArray(kid)) appendKids(el, kid);
    else if (kid === null || kid === undefined || kid === false || kid === '') continue;
    else el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
}

export const ICONS: Record<string, string> = {
  vault: 'M4 5h16v14H4zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 9v1.2M12 13.8V15M7 19v1.5M17 19v1.5',
  star: 'M12 3.8l2.5 5.1 5.6.8-4 3.9.9 5.6-5-2.6-5 2.6.9-5.6-4-3.9 5.6-.8z',
  grid: 'M4 4h6.5v6.5H4zM13.5 4H20v6.5h-6.5zM4 13.5h6.5V20H4zM13.5 13.5H20V20h-6.5z',
  trash: 'M4 7h16M9.5 7V4.5h5V7M6.5 7l.8 12.5h9.4L17.5 7M10 11v5M14 11v5',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  plus: 'M12 5v14M5 12h14',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  unlock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 6.9-.8M12 14.5v2',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  down: 'M7 10l5 5 5-5',
  right: 'M10 7l5 5-5 5',
  back: 'M15 6l-6 6 6 6',
  folder: 'M3.5 7A1.5 1.5 0 0 1 5 5.5h4l2 2h8A1.5 1.5 0 0 1 20.5 9v8.5A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z',
  folderPlus: 'M3.5 7A1.5 1.5 0 0 1 5 5.5h4l2 2h8A1.5 1.5 0 0 1 20.5 9v8.5A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5zM12 10.5v5M9.5 13h5',
  filePlus: 'M14 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8zM14 3.5V8h4.5M12 11v6M9 14h6',
  mail: 'M4 6h16v12H4zM4 7l8 6 8-6',
  users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.3a3.5 3.5 0 0 1 0 6.4M18.5 14.2a6.5 6.5 0 0 1 3 5.8',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20.5a7.5 7.5 0 0 1 15 0',
  card: 'M3 6h18v12H3zM3 10h18M7 15h3',
  wallet: 'M4 7.5A1.5 1.5 0 0 1 5.5 6H18v3M4 7.5v10A1.5 1.5 0 0 0 5.5 19H20V9H5.5A1.5 1.5 0 0 1 4 7.5zM16 14h.01',
  code: 'M8.5 8l-4 4 4 4M15.5 8l4 4-4 4M13.5 5.5l-3 13',
  wifi: 'M2.5 9a14 14 0 0 1 19 0M5.5 12.5a9.5 9.5 0 0 1 13 0M8.5 16a5 5 0 0 1 7 0M12 19.5h.01',
  key: 'M15 3.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM11 13L3.5 20.5M6 18l2.5 2.5M8.5 15.5L11 18',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
  eyeOff: 'M4 4l16 16M10.6 6.1A9.8 9.8 0 0 1 12 6c6 0 9.5 6 9.5 6a17 17 0 0 1-2.6 3.3M6.6 7.6A16 16 0 0 0 2.5 12s3.5 6.5 9.5 6.5a9 9 0 0 0 4.1-1M10 10.2a2.5 2.5 0 0 0 3.6 3.5',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
  restore: 'M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4',
  x: 'M6 6l12 12M18 6L6 18',
  alert: 'M12 4l9 16H3zM12 10v4M12 17h.01',
  refresh: 'M20 12a8 8 0 1 1-2.3-5.6M20 4v4h-4',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  cloud: 'M7 18.5a4.5 4.5 0 0 1-.6-8.96 6 6 0 0 1 11.5 1.02A4 4 0 0 1 17.5 18.5z',
  cloudUp: 'M7 18.5a4.5 4.5 0 0 1-.6-8.96 6 6 0 0 1 11.5 1.02A4 4 0 0 1 17.5 18.5M12 20.5v-8M9 15l3-3 3 3',
  cloudDown: 'M7 18.5a4.5 4.5 0 0 1-.6-8.96 6 6 0 0 1 11.5 1.02A4 4 0 0 1 17.5 18.5M12 12v8.5M9 17.5l3 3 3-3',
  cloudCheck: 'M7 18.5a4.5 4.5 0 0 1-.6-8.96 6 6 0 0 1 11.5 1.02A4 4 0 0 1 17.5 18.5zM9.3 13.6l2 2 3.6-3.8',
  cloudOff: 'M7 18.5a4.5 4.5 0 0 1-.6-8.96 6 6 0 0 1 11.5 1.02A4 4 0 0 1 17.5 18.5zM4 4l16 16',
  devices: 'M3.5 5.5h13v9h-13zM7 18.5h5M10 14.5v4M15.5 10.5h5v9h-5z',
  paste: 'M8.5 5H6v15.5h12V5h-2.5M9 3.5h6v3H9z',
  file: 'M14 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8zM14 3.5V8h4.5',
  unplug: 'M9 3.5v4M15 3.5v4M6.5 7.5h11v3a5.5 5.5 0 0 1-11 0zM12 16v4.5',
  download: 'M12 4v11M7.5 11l4.5 4.5 4.5-4.5M5 19.5h14',
};
export const LOGO = 'M24 85V60.871l31.746 27.211 30.785-65.968 2.114-4.53-9.061-4.229-27.33 58.563L26.683 50l30.571-26.204 3.796-3.254-6.508-7.592L24 39.129V15H14v70z';

export function icon(name: string, cls?: string | null): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', name === 'logo' ? '0 0 102 102' : '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', (name === 'logo' ? 'logo' : 'i') + (name === 'more' || name === 'grip' ? ' dots' : '') + (cls ? ' ' + cls : ''));
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', name === 'logo' ? LOGO : (ICONS[name] ?? ''));
  svg.append(path);
  return svg;
}

export interface IbExtra { iconClass?: string | null; [attr: string]: PropVal }

export function ib(name: string, label: string, onclick: Handler, cls?: string, extra?: IbExtra): HTMLButtonElement {
  const { iconClass, ...attrs } = extra ?? {};
  return h('button', {
    class: 'icon-btn' + (cls ? ' ' + cls : ''), type: 'button', 'aria-label': label, 'data-tip': label,
    onclick: (e: Ev) => { e.stopPropagation(); onclick(e); },
    ...attrs,
  }, icon(name, iconClass));
}
