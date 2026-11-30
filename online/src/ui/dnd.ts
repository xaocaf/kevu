interface Box { top: number; bottom: number; mid: number }

interface Drag {
  box: HTMLElement;
  el: HTMLElement;
  rows: HTMLElement[];
  from: number;
  to: number;
  boxes: Box[];
  commit: (keys: string[]) => void;
  id: number;
  size: number;
  startY: number;
  y: number;
  edge: number;
  scroll: boolean;
  raf: number;
}

interface Hooks {
  root: () => HTMLElement;
  render: () => void;
}

let hooks: Hooks | null = null;
let drag: Drag | null = null;
let renderWaiting = false;

export const configureDnd = (h: Hooks): void => { hooks = h; };
export const isDragging = (): boolean => drag !== null;

/** While a row is being dragged, redraws are held back and replayed afterwards. */
export function deferRender(): boolean {
  if (drag) {
    renderWaiting = true;
    return true;
  }
  renderWaiting = false;
  return false;
}

export function sortable(box: HTMLElement, commit: (keys: string[]) => void, sel: string): void {
  box.addEventListener('pointerdown', (e) => pressRow(e, box, commit, sel));
  box.addEventListener('touchmove', (e) => { if (drag) e.preventDefault(); }, { passive: false });
  box.addEventListener('contextmenu', (e) => { if (drag || box.classList.contains('pressing')) e.preventDefault(); });
  box.addEventListener('keydown', (e) => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    const el = (e.target as HTMLElement).closest<HTMLElement>(sel);
    if (!el || el.parentNode !== box) return;
    e.preventDefault();
    const keys = [...box.children].map((r) => (r as HTMLElement).dataset['key'] ?? '');
    const from = keys.indexOf(el.dataset['key'] ?? '');
    const to = from + (e.key === 'ArrowUp' ? -1 : 1);
    if (to < 0 || to >= keys.length) return;
    keys.splice(to, 0, ...keys.splice(from, 1));
    commit(keys);
  });
}

function pressRow(e: PointerEvent, box: HTMLElement, commit: (keys: string[]) => void, sel: string): void {
  const target = e.target as HTMLElement;
  if (drag || e.button !== 0 || target.closest('.tr-actions')) return;
  const el = target.closest<HTMLElement>(sel);
  if (!el || el.parentNode !== box || box.children.length < 2) return;
  const longPress = e.pointerType !== 'mouse' && !target.closest('.grip');
  const start = { x: e.clientX, y: e.clientY, id: e.pointerId };
  let timer = 0;
  const stop = (): void => {
    clearTimeout(timer);
    box.classList.remove('pressing');
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', stop);
    window.removeEventListener('pointercancel', stop);
  };
  const begin = (ev: PointerEvent | null): void => {
    stop();
    startDrag(box, el, start, commit);
    if (ev) moveDrag(ev);
  };
  const move = (ev: PointerEvent): void => {
    if (ev.pointerId !== start.id) return;
    const dist = Math.hypot(ev.clientX - start.x, ev.clientY - start.y);
    if (longPress) { if (dist > 8) stop(); return; }
    if (dist > 5) begin(ev);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', stop);
  window.addEventListener('pointercancel', stop);
  if (longPress) {
    box.classList.add('pressing');
    timer = window.setTimeout(() => begin(null), 380);
  }
  if (target.closest('.grip')) e.preventDefault();
}

function startDrag(box: HTMLElement, el: HTMLElement, start: { x: number; y: number; id: number }, commit: (keys: string[]) => void): void {
  const rows = [...box.children] as HTMLElement[];
  const from = rows.indexOf(el);
  const sy = window.scrollY;
  const boxes: Box[] = rows.map((r) => {
    const b = r.getBoundingClientRect();
    return { top: b.top + sy, bottom: b.bottom + sy, mid: (b.top + b.bottom) / 2 + sy };
  });
  const at = (i: number): Box => boxes[i] as Box;
  const pitch = from < rows.length - 1 ? at(from + 1).top - at(from).top : at(from).top - at(from - 1).top;
  const bar = box.closest('.side') ? null : hooks?.root().querySelector('.topbar, .m-head');
  drag = {
    box, el, rows, from, to: from, boxes, commit, id: start.id, size: pitch,
    startY: start.y + sy, y: start.y,
    edge: (bar ? bar.getBoundingClientRect().bottom : 0) + 36,
    scroll: !box.closest('.side'),
    raf: 0,
  };
  box.classList.add('sorting');
  el.classList.add('lifted');
  document.body.classList.add('dragging');
  window.addEventListener('pointermove', moveDrag);
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);
  window.addEventListener('keydown', escapeDrag, true);
  drag.raf = requestAnimationFrame(autoScroll);
}

function moveDrag(ev?: PointerEvent): void {
  const d = drag;
  if (!d) return;
  if (ev) {
    if (ev.pointerId !== d.id) return;
    d.y = ev.clientY;
  }
  const me = d.boxes[d.from] as Box;
  const first = d.boxes[0] as Box;
  const last = d.boxes[d.boxes.length - 1] as Box;
  const dy = Math.max(first.top - me.top - 10, Math.min(last.bottom - me.bottom + 10, d.y + window.scrollY - d.startY));
  d.el.style.transform = 'translateY(' + dy + 'px)';
  const mid = me.mid + dy;
  let to = d.from;
  for (let i = d.from + 1; i < d.boxes.length; i++) if (mid > (d.boxes[i] as Box).mid) to = i;
  for (let i = d.from - 1; i >= 0; i--) if (mid < (d.boxes[i] as Box).mid) to = i;
  if (to === d.to) return;
  d.to = to;
  d.rows.forEach((r, i) => {
    if (i === d.from) return;
    let shift = 0;
    if (i > d.from && i <= to) shift = -d.size;
    if (i < d.from && i >= to) shift = d.size;
    r.style.transform = shift ? 'translateY(' + shift + 'px)' : '';
  });
}

function autoScroll(): void {
  const d = drag;
  if (!d) return;
  const bottom = window.innerHeight - 48;
  let v = 0;
  if (d.scroll && d.y < d.edge) v = -Math.min(16, (d.edge - d.y) / 3);
  else if (d.scroll && d.y > bottom) v = Math.min(16, (d.y - bottom) / 3);
  if (v) {
    const before = window.scrollY;
    window.scrollBy(0, v);
    if (window.scrollY !== before) moveDrag();
  }
  d.raf = requestAnimationFrame(autoScroll);
}

function escapeDrag(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || !drag) return;
  e.preventDefault();
  e.stopPropagation();
  endDrag(null, true);
}

function endDrag(ev: PointerEvent | null, cancel?: boolean): void {
  const d = drag;
  if (!d || (ev && ev.pointerId !== d.id)) return;
  window.removeEventListener('pointermove', moveDrag);
  window.removeEventListener('pointerup', endDrag);
  window.removeEventListener('pointercancel', endDrag);
  window.removeEventListener('keydown', escapeDrag, true);
  cancelAnimationFrame(d.raf);
  const to = cancel || (ev && ev.type === 'pointercancel') ? d.from : d.to;
  if (to === d.from) d.rows.forEach((r) => { if (r !== d.el) r.style.transform = ''; });
  const target = (d.boxes[to] as Box).top - (d.boxes[d.from] as Box).top;
  d.el.classList.remove('lifted');
  d.el.style.transform = target ? 'translateY(' + target + 'px)' : '';
  const swallow = (e: Event): void => { e.stopPropagation(); e.preventDefault(); };
  window.addEventListener('click', swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener('click', swallow, true), 60);
  setTimeout(() => {
    drag = null;
    d.box.classList.remove('sorting');
    document.body.classList.remove('dragging');
    d.rows.forEach((r) => { r.style.transform = ''; });
    if (to !== d.from) {
      const keys = d.rows.map((r) => r.dataset['key'] ?? '');
      keys.splice(to, 0, ...keys.splice(d.from, 1));
      d.commit(keys);
    } else if (renderWaiting) {
      hooks?.render();
    }
  }, 210);
}
