import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey } from "@earendil-works/pi-tui";
import type { Position } from "../engine/position.ts";
import type { StatusPanel } from "../ui/status.ts";

/** One participation owns its live sends and continuations, never the saved task. */
export class Automation {
  private readonly status: StatusPanel;
  private readonly stopped = new Error("Foreman participation ended");
  private readonly foreground = new Set<() => void>();
  private ended = false;
  private interrupt?: () => void;
  private release?: () => void;
  private unsubscribe?: () => void;

  constructor(status: StatusPanel) { this.status = status; }

  get paused() { return !!this.release; }

  check(position?: Position) {
    // An advancing tool may already have committed a successor before the abort.
    if (this.ended || (position && position.entry?.id !== position.task.position[1])) throw this.stopped;
  }

  /** A paused /foreman command must return so Pi can accept ordinary editor input. */
  run<T>(ctx: ExtensionContext, work: () => Promise<T>, interrupted: T): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const detach = () => resolve(interrupted);
      this.foreground.add(detach);
      work().then(resolve, error => {
        if (error === this.stopped) resolve(interrupted);
        else if (this.foreground.has(detach)) reject(error);
        else this.status.notify(ctx.ui, "error", String(error));
      }).finally(() => this.foreground.delete(detach));
    });
  }

  private async pause() {
    this.check();
    await new Promise<void>(resolve => {
      this.release = resolve;
      this.status.setPaused(true);
      for (const detach of this.foreground) detach();
      this.foreground.clear();
    });
    this.check();
  }

  resume() {
    if (!this.release) return;
    this.status.setPaused(false);
    this.release();
    this.release = undefined;
  }

  interruptIsolated(ctx: ExtensionContext, interrupt: () => void) {
    return ctx.ui.onTerminalInput(data => {
      if (!matchesKey(data, "escape") || this.status.overlayOpen || !ctx.isIdle()) return;
      interrupt();
      return { consume: true };
    });
  }

  async send(position: Position, attempt: (resuming: boolean) => Promise<boolean>, interrupt: () => void) {
    let resuming = false;
    for (;;) {
      this.check(position);
      this.interrupt = interrupt;
      this.status.setWorking(true);
      let aborted: boolean;
      try {
        aborted = await attempt(resuming);
      } finally {
        this.interrupt = undefined;
        if (!this.ended) this.status.setWorking(false);
      }
      this.check(aborted ? position : undefined);
      if (!aborted) return;
      await this.pause();
      resuming = true;
    }
  }

  afterSettlement(pi: ExtensionAPI, ctx: ExtensionContext, proceed: () => Promise<Position>) {
    const controlled = !!this.interrupt;
    this.unsubscribe = pi.on("agent_settled", event => {
      this.unsubscribe?.();
      this.unsubscribe = undefined;
      if (this.ended) return;
      this.status.waitForSettlement(false);
      void this.run(ctx, async () => {
        if (controlled && event.aborted) await this.pause();
        await proceed();
      }, undefined).catch(error => this.status.notify(ctx.ui, "error", String(error)));
    });
  }

  stop() {
    this.ended = true;
    this.unsubscribe?.();
    this.resume();
    this.interrupt?.();
  }
}
