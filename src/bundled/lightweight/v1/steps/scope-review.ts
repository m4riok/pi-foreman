import { OwnerAction, Step, type Context, type StepContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";
import { Coding } from "../identity.ts";
import { Instruction } from "../prompts/instruction.ts";
import { PlanningText } from "../prompts/planning.ts";
import { Tools } from "./controls.ts";

class FinishScope extends OwnerAction {
  readonly label = "Finish scope review";
  override readonly announceMessage = true;

  async run(ctx: StepContext) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    const issues = await questionnaire.reviewIssues();
    if (issues.length) return "FOREMAN — Cannot advance\n\n" + issues.join("\n");
    ctx.complete();
  }
}

export class ScopeReview extends Step {
  readonly name = "Scope Review";
  readonly description = "Review requirements and open decisions with the owner. Only the owner can finish this discussion.";
  readonly actions = { finish: new FinishScope() };
  readonly routingId = Coding.ref("scope-review");
  readonly guidance = new Instruction("scope-review.guidance", PlanningText.scopeReview);
  readonly settings = { planningTools: { label: "Planning tools", initial: [...Tools.reading], tools: true as const } };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: { scopes: ["READ"] }, prd: { scopes: ["READ"] },
  };

  enter(ctx: StepContext) { ctx.free(); }
  resume(ctx: StepContext) { ctx.free(); }

  selection(ctx: Context, original: string[]) {
    const configured = ctx.settings.planningTools as string[];
    const available = [...original, ...ctx.activeTools].filter(name => Tools.coordination.has(name));
    return Array.from(new Set([...configured, ...available]));
  }

  workerTools(ctx: Context) { return [...ctx.settings.planningTools as string[], "subagent"]; }

  async observe(ctx: Context) {
    for (const id of Object.keys(this.usage)) await ctx.artifacts.find(id)?.read();
    ctx.artifacts.find("plan")?.disableTool("progress");
    const questionnaire = ctx.artifacts.find("questionnaire");
    if (!questionnaire) return;
    questionnaire.disableWriteTools();
    for (const tool of [
      "create_requirement", "update_requirement", "remove_requirement",
      "create_open_decision", "update_open_decision", "remove_open_decision",
      "reaffirm_open_decision", "record_owner_answer", "propose_resolution",
      "request_consultation", "reopen_open_decision", "set_approval",
    ]) questionnaire.enableTool(tool);
  }
}
