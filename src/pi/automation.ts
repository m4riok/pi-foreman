import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ConversationView, ModelChoice } from "../api.ts";
import type { Position } from "../engine/position.ts";
import type { Logging } from "../storage/logging.ts";
import type { StatusPanel } from "../ui/status.ts";

export interface Interrupt {
  isolated: boolean;
  abort: () => void;
}

type Caller = "command" | "restore";

/** One participation owns its live sends and continuations, never the saved task. */
export class Automation {
  private readonly status: StatusPanel;
  private readonly stopped = new Error("Foreman participation ended");
  private readonly foreground = new Map<() => void, Caller>();
  private ended = false;
  private interrupt?: Interrupt;
  private release?: () => void;
  private unsubscribe?: () => void;

  // Observations and owner actions span separate Runs within the same step.
  conversations: Record<string, ConversationView> = Object.create(null);

  // The isolated conversation outlives individual sends, including pauses.
  backgroundModel?: ModelChoice;

  readonly logging: Logging;

  constructor(status: StatusPanel, logging: Logging) {
    this.status = status;
    this.logging = logging;
  }

  private report(ctx: ExtensionContext, error: unknown) {
    this.logging.error(error);
    this.status.notify(ctx.ui, "error", String(error));
  }

  get paused() { return !!this.release; }

  check(position?: Position) {
    // An advancing tool may already have committed a successor before the abort.
    if (this.ended || (position && position.entry?.id !== position.task.position[1])) throw this.stopped;
  }

  run<T>(ctx: ExtensionContext, work: () => Promise<T>, interrupted: T, caller: Caller = "command"): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const detach = () => resolve(interrupted);
      this.foreground.set(detach, caller);
      work().then(resolve, error => {
        if (error === this.stopped) resolve(interrupted);
        else if (this.foreground.has(detach)) reject(error);
        else this.report(ctx, error);
      }).finally(() => this.foreground.delete(detach));
    });
  }

  private detachForeground(only?: Caller) {
    for (const [detach, caller] of this.foreground) {
      if (only && caller !== only) continue;
      detach();
      this.foreground.delete(detach);
    }
  }

  private async pause() {
    this.check();
    await new Promise<void>(resolve => {
      this.release = resolve;
      this.status.setPaused(true);
      this.detachForeground();
    });
    this.check();
  }

  resume() {
    if (!this.release) return;
    this.status.setPaused(false);
    this.release();
    this.release = undefined;
  }

  get canPause() { return this.interrupt?.isolated === true; }

  requestPause() {
    if (this.interrupt?.isolated) this.interrupt.abort();
  }

  async send(position: Position, attempt: (resuming: boolean) => Promise<boolean>, interrupt: Interrupt) {
    let resuming = false;
    for (;;) {
      this.check(position);
      this.interrupt = interrupt;
      this.status.setWorking(true);
      let aborted: boolean;
      try {
        const pending = attempt(resuming);
        // Pi keeps the editor hidden until restoration returns. Release only that
        // caller; the workflow still awaits the foreground or isolated result.
        this.detachForeground("restore");
        aborted = await pending;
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

  waitForForeground(pi: ExtensionAPI) {
    return new Promise<void>((resolve, reject) => {
      const off = pi.on("agent_settled", () => {
        off();
        this.unsubscribe = undefined;
        resolve();
      });
      this.unsubscribe = () => {
        off();
        reject(this.stopped);
      };
    });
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
      }, undefined).catch(error => this.report(ctx, error));
    });
  }

  stop() {
    this.ended = true;
    this.unsubscribe?.();
    this.resume();
    this.interrupt?.abort();
  }
}
