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

export class Finish extends OwnerAction {
  readonly label: string;
  constructor(label: string) { super(); this.label = label; }
  run(ctx: StepContext) { ctx.complete(); }
}
