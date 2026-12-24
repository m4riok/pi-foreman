import { OwnerAction, Step, type Context, type StepContext, type Usage } from "../../../../api.ts";
import type { ImplementationPlan } from "../artifacts/plan.ts";
import { Coding } from "../identity.ts";
import { Instruction } from "../prompts/instruction.ts";
import { PlanningText } from "../prompts/planning.ts";
import { ReturnTo, Tools } from "./controls.ts";

class AcceptDeliverables extends OwnerAction {
  readonly label = "Advance";
  override readonly announceMessage = true;

  async run(ctx: StepContext) {
    const plan: ImplementationPlan = ctx.artifacts.get("plan");
    const issues = await plan.issues();
    if (issues.length) {
      return "FOREMAN — Cannot advance\n\n" + issues.join("\n") + "\n\nResolve the outstanding issues or select Amend.";
    }
    ctx.complete();
  }
}

export class DeliverablesReview extends Step {
  readonly name = "Deliverables Review";
  readonly description = "Discuss and amend the implementation plan with the owner before leaving Planning.";
  readonly routes = true;
  readonly actions = { advance: new AcceptDeliverables(), amend: new ReturnTo("plan", "Amend") };
  readonly routingId = Coding.ref("deliverables-review");
  readonly guidance = new Instruction("deliverables-review.guidance", PlanningText.deliverables);
  readonly settings = { planningTools: { label: "Planning tools", initial: [...Tools.reading], tools: true as const } };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: {}, prd: { scopes: ["READ"] },
  };

  enter(ctx: StepContext) { ctx.free(); }
  resume(ctx: StepContext) { ctx.free(); }

  status() { return "Review and discuss the plan here. Use /foreman to Advance or Amend."; }

  selection(ctx: Context, original: string[]) {
    const configured = ctx.settings.planningTools as string[];
    const available = [...original, ...ctx.activeTools].filter(name => Tools.coordination.has(name));
    return Array.from(new Set([...configured, ...available]));
  }

  workerTools(ctx: Context) { return [...ctx.settings.planningTools as string[], "subagent"]; }

  async observe(ctx: Context) {
    for (const id of Object.keys(this.usage)) await ctx.artifacts.find(id)?.read();
    ctx.artifacts.find("plan")?.disableTool("progress");
    ctx.artifacts.find("questionnaire")?.disableWriteTools();
  }
}
