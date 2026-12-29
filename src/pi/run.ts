import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { WorkflowExecution } from "../engine/execution.ts";
import type { Position } from "../engine/position.ts";
import type { Automation } from "./automation.ts";
import { PiConversations } from "./conversations.ts";
import type { Participation } from "./session.ts";

/** A contributor invocation can span many Pi turns. No open database belongs to it. */
export class Run {
  private readonly session: Participation;
  private readonly ctx: ExtensionContext;
  private readonly position: Position;
  private readonly execution: WorkflowExecution;
  private readonly conversations: PiConversations;
  private readonly automation: Automation;

  constructor(session: Participation, ctx: ExtensionContext, position: Position, automation: Automation) {
    this.session = session;
    this.automation = automation;
    this.ctx = ctx;
    this.position = position;
    this.execution = new WorkflowExecution(position);
    this.conversations = new PiConversations(session, ctx, position, automation, async () => {
      await this.save();
      automation.check();
      await session.present(ctx, position);
    });
  }

  async begin(created: boolean) {
    const { task, step } = this.position;
    if (task.initializing) {
      await this.session.present(this.ctx, this.position);
      await this.execution.initialize(this.conversations);
      return this.finish();
    }
    if (!step || task.waiting) return this.session.show(this.ctx, this.position);
    if (created || task.reenter) return this.enter();
    if (step.value.observe) {
      await this.session.workspace.storage(async () => this.position.observe("refresh", this.automation.conversations));
    }
    await this.session.present(this.ctx, this.position, "starting");
    await this.execution.resume(this.conversations);
    return this.finish();
  }

  async enter(): Promise<Position> {
    this.position.task.entered();
    await this.position.observe("entry", this.automation.conversations);
    await this.save();
    await this.session.present(this.ctx, this.position, "starting");
    this.automation.check();
    // A background step can finish during a foreground reply. Let the next
    // conversation deliver its guidance without steering that reply.
    if (this.ctx.isIdle()) this.conversations.guideMain();
    await this.execution.enter(this.conversations);
    this.conversations.guideMain();
    return this.finish();
  }

  async owner(name: string, input: Record<string, unknown>) {
    await this.position.observe("refresh", this.automation.conversations);
    const action = this.position.actions?.[name];
    await this.execution.owner(this.conversations, name, input);
    const { message } = this.execution;
    if (action?.announceMessage && message) {
      this.session.pi.sendMessage({ customType: "foreman.action", content: message, display: true });
    }
    await this.finish("owner");
    return message ?? "";
  }

  private save() {
    return this.session.workspace.tasks(this.ctx, store => {
      this.automation.check();
      return store.save(this.position.task);
    });
  }

  private async finish(source: "contributor" | "owner" = "contributor"): Promise<Position> {
    await this.save();
    this.automation.check();
    const next = this.execution.destination;
    if (next?.step && source === "owner" && !this.ctx.isIdle()) {
      // Pi may be waiting for the tool that opened this decision. Its successor must not await that run.
      this.session.presentation.status.waitForSettlement(true);
      this.session.afterSettlement(this.ctx, this.execution);
      return next;
    }
    if (next) return this.session.arrive(this.ctx, this.execution);
    // A tool can advance the shared task while this invocation awaits Pi.
    const current = await this.session.refresh(this.ctx);
    if (!current) return this.position;
    current.interaction = this.position.interaction;
    if (current.decision) await this.session.inspect(this.ctx, current);
    return current;
  }
}
