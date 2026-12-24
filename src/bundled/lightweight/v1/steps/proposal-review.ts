import { OwnerAction, Step, type Context, type StepContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";
import { Coding } from "../identity.ts";
import { Instruction } from "../prompts/instruction.ts";
import { PlanningText } from "../prompts/planning.ts";
import { ReturnTo, Tools } from "./controls.ts";

class ApproveProposal extends OwnerAction {
  readonly label = "Advance";
  override readonly announceMessage = true;

  async run(ctx: StepContext) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    const issues = await questionnaire.deficiencies();
    if (issues.length) {
      return "FOREMAN — Cannot advance\n\n" + issues.join("\n") + "\n\nResolve the outstanding issues or select Amend.";
    }
    ctx.complete();
  }
}

export class ProposalReview extends Step {
  readonly name = "Proposal Review";
  readonly description = "Report the proposal and outstanding concerns. Review and approve individual records with the owner before drafting.";
  readonly routes = true;
  readonly actions = { advance: new ApproveProposal(), amend: new ReturnTo("requirements", "Amend") };
  readonly routingId = Coding.ref("proposal-review");
  readonly guidance = new Instruction("proposal-review.guidance", PlanningText.proposalReview);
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
    ctx.artifacts.find("questionnaire")?.enableWriteTools();
  }
}
