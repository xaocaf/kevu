/**
 * Screens fade in with CSS animations that start at zero opacity. A browser that does not advance
 * animations (a hidden or throttled tab, some embedded views) would leave them invisible forever.
 * Any animation whose clock has stopped between two checks is jumped to its end state, which is the visible one.
 */
export function watchStalledAnimations(): void {
  if (typeof document.getAnimations !== 'function') return;
  let seen = new Map<Animation, number>();
  setInterval(() => {
    const next = new Map<Animation, number>();
    for (const a of document.getAnimations()) {
      if (a.playState === 'finished' || a.effect?.getComputedTiming().iterations === Infinity) continue;
      const t = Number(a.currentTime ?? 0);
      if (seen.get(a) === t) {
        try { a.finish(); } catch { /* cannot be finished, leave it */ }
      } else {
        next.set(a, t);
      }
    }
    seen = next;
  }, 700);
}
