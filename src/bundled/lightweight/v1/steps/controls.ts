import { OwnerAction, type StepContext } from "../../../../api.ts";
import { Coding } from "../identity.ts";

export class Tools {
  static readonly reading = ["read", "grep", "find", "ls", "codemode"];
  static readonly workers = ["subagent_agents", "subagent_status", "subagent_steer", "subagent_stop", "subagent_wait", "subagent_reply"];
  static readonly launches = ["subagent", "subagent_workflow"];
  static readonly coordination = new Set([...Tools.workers, ...Tools.launches, "subagent_resume", "intercom"]);
}

export class ReturnTo extends OwnerAction {
  readonly label: string;
  private readonly destination: string;

  constructor(step: string, label: string) {
    super();
    this.destination = Coding.ref(step);
    this.label = label;
  }

  run(ctx: StepContext) { ctx.routeTo!(this.destination, true); }
}

export abstract class Advance extends OwnerAction {
  readonly label: string = "Advance";
  override readonly announceMessage = true;
  protected readonly correction: string = "";
  protected abstract issues(ctx: StepContext): string[] | Promise<string[]>;

  async run(ctx: StepContext) {
    const issues = await this.issues(ctx);
    if (issues.length) return "FOREMAN — Cannot advance\n\n" + issues.join("\n") + this.correction;
    ctx.complete();
  }
}

export abstract class ApproveDraft extends Advance {
  protected override readonly correction = "\n\nResolve the outstanding issues or select Amend.";
}

export class Finish extends OwnerAction {
  readonly label: string;
  constructor(label: string) { super(); this.label = label; }
  run(ctx: StepContext) { ctx.complete(); }
}
