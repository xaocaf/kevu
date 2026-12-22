import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/core/backend';
import { Library } from '../src/core/store';
import { MemoryStorage } from '../src/core/storage';
import { AFTER_CHANGE_MS, AutoSync, MAX_RETRY_MS, POLL_MS, RETRY_MS, WAIT_MS, type AutoOutcome } from '../src/lib/sync/auto';

describe('automatic sync timing', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const make = (outcome: AutoOutcome = 'ok') => {
    const run = vi.fn(async () => outcome);
    return { run, auto: new AutoSync(run) };
  };
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  it('runs on unlock, then keeps looking for changes from other devices', async () => {
    const { run, auto } = make();
    await pass(POLL_MS * 3);
    expect(run).toHaveBeenCalledTimes(0);
    auto.now();
    await pass(0);
    expect(run).toHaveBeenCalledTimes(1);
    await pass(POLL_MS);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('joins quick saves into one sync', async () => {
    const { run, auto } = make();
    auto.now();
    await pass(0);
    for (let i = 0; i < 5; i++) { auto.changed(); await pass(500); }
    expect(run).toHaveBeenCalledTimes(1);
    await pass(AFTER_CHANGE_MS);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('syncs again when something is saved during a sync, never twice at once', async () => {
    let finish = (): void => {};
    let running = 0, most = 0;
    const run = vi.fn(async (): Promise<AutoOutcome> => {
      most = Math.max(most, ++running);
      await new Promise<void>((r) => { finish = r; });
      running--;
      return 'ok';
    });
    const auto = new AutoSync(run);
    auto.now();
    await pass(0);
    auto.changed();
    auto.now();
    await pass(POLL_MS);
    expect(run).toHaveBeenCalledTimes(1);
    finish();
    await pass(0);
    await pass(AFTER_CHANGE_MS);
    expect(run).toHaveBeenCalledTimes(2);
    expect(most).toBe(1);
  });

  it('waits longer after each failure and recovers at once on reconnect', async () => {
    let outcome: AutoOutcome = 'retry';
    const run = vi.fn(async () => { if (outcome === 'retry') throw new Error('offline'); return outcome; });
    const auto = new AutoSync(run);
    auto.now();
    await pass(0);
    await pass(RETRY_MS);
    expect(run).toHaveBeenCalledTimes(2);
    await pass(RETRY_MS);
    expect(run).toHaveBeenCalledTimes(2);
    await pass(RETRY_MS);
    expect(run).toHaveBeenCalledTimes(3);
    await pass(MAX_RETRY_MS * 20);
    const before = run.mock.calls.length;
    await pass(MAX_RETRY_MS);
    expect(run).toHaveBeenCalledTimes(before + 1);
    outcome = 'ok';
    auto.now();
    await pass(0);
    expect(run).toHaveBeenCalledTimes(before + 2);
  });

  it('asks again soon while an edit form is open, and goes quiet when off or locked', async () => {
    const waiting = make('wait');
    waiting.auto.now();
    await pass(0);
    await pass(WAIT_MS);
    expect(waiting.run).toHaveBeenCalledTimes(2);
    waiting.auto.stop();
    waiting.auto.changed();
    await pass(POLL_MS * 5);
    expect(waiting.run).toHaveBeenCalledTimes(2);

    const off = make('stop');
    off.auto.now();
    await pass(POLL_MS * 5);
    expect(off.run).toHaveBeenCalledTimes(1);
  });
});

describe('reading the vault for a redraw', () => {
  it('does not count as use, so background sync cannot hold off the idle lock', async () => {
    const storage = new MemoryStorage();
    const library = new Library(storage, { params: { timeCost: 2, memoryKib: 8192, parallelism: 1 } });
    const backend = new Backend(storage, library);
    await backend.call('setup', { password: 'fake-master-password' });
    const clock = vi.spyOn(performance, 'now');
    const start = performance.now();
    clock.mockReturnValue(start + 200_000);
    expect((await backend.snapshot()).status).toBe('open');
    clock.mockReturnValue(start + 400_000);
    expect((await backend.call('state')).autoLocked).toBe(true);
    clock.mockRestore();
  });
});
