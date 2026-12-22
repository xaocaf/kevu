/** Decides when to sync. It only keeps time: `run` does the work and must make
 *  no request while sync is off. */

export type AutoOutcome =
  /** Everything is synced; look for changes from other devices later. */
  | 'ok'
  /** Unreachable or incomplete; try again, waiting longer each time. */
  | 'retry'
  /** Not a good moment, such as an open edit form; ask again shortly. */
  | 'wait'
  /** Sync is off or needs the user; do nothing until the next trigger. */
  | 'stop';

export const AFTER_CHANGE_MS = 3_000;
export const WAIT_MS = 2_000;
export const POLL_MS = 60_000;
export const RETRY_MS = 15_000;
export const MAX_RETRY_MS = 300_000;

export class AutoSync {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private active = false;
  private running = false;
  private again: number | null = null;
  private failures = 0;

  constructor(private readonly run: () => Promise<AutoOutcome>) {}

  /** The vault was unlocked, the network came back or the tab is visible again. */
  now(): void {
    this.active = true;
    this.schedule(0);
  }

  /** Something was saved. Quick changes in a row become one sync. */
  changed(): void {
    if (this.active) this.schedule(AFTER_CHANGE_MS);
  }

  /** The vault was locked. */
  stop(): void {
    this.active = false;
    this.again = null;
    this.failures = 0;
    clearTimeout(this.timer);
  }

  private schedule(ms: number): void {
    if (this.running) { this.again = this.again === null ? ms : Math.min(this.again, ms); return; }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), ms);
  }

  private async tick(): Promise<void> {
    this.running = true;
    const outcome = await this.run().catch((): AutoOutcome => 'retry');
    this.running = false;
    if (!this.active) return;
    if (outcome !== 'retry') this.failures = 0;
    const again = this.again;
    this.again = null;
    if (again !== null) this.schedule(again);
    else if (outcome === 'ok') this.schedule(POLL_MS);
    else if (outcome === 'wait') this.schedule(WAIT_MS);
    else if (outcome === 'retry') this.schedule(Math.min(RETRY_MS * 2 ** this.failures++, MAX_RETRY_MS));
  }
}
