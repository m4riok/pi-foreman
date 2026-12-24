import { Step, type Context, type StepContext, type ToolContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";
import { Coding } from "../identity.ts";
import { Instruction } from "../prompts/instruction.ts";
import { PlanningText } from "../prompts/planning.ts";
import { Tools } from "./controls.ts";

export class ArchitecturalJustification extends Step {
  readonly name = "Architectural justification";
  readonly description = "Examine each mechanism against owner evidence, existing capabilities, alternatives, scope and file operations. Flag concerns for owner review.";
  readonly routingId = Coding.ref("decisions");
  readonly guidance = new Instruction("decisions.guidance", PlanningText.justification);
  readonly settings = { planningTools: { label: "Planning tools", initial: [...Tools.reading], tools: true as const } };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: { scopes: ["READ"] }, prd: { scopes: ["READ"] },
  };
  private readonly start = new Instruction("decisions.start", PlanningText.start);
  private readonly examination = new Instruction("decisions.examine", PlanningText.decisions);
  private readonly followUp = new Instruction("decisions.followUp", PlanningText.followUp);

  async enter(ctx: StepContext) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    const conversation = ctx.controlled();
    let decision = questionnaire.nextDecision;
    if (!decision) {
      await conversation.send(this.start);
      return;
    }

    while (decision) {
      this.examination.dynamic = JSON.stringify(questionnaire.decisionEvidence(decision), null, 2);
      await conversation.send(this.examination);
      while (questionnaire.nextDecision?.id === decision.id) {
        this.followUp.dynamic = decision.id;
        await conversation.send(this.followUp);
      }
      decision = questionnaire.nextDecision;
    }
  }

  resume(ctx: StepContext) { ctx.free(); }

  advance(ctx: ToolContext) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    const decision = questionnaire.nextDecision;
    if (decision) return decision.id + ": finish the examination before advancing";
    ctx.complete();
  }

  status(ctx: Context) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.nextDecision?.id ?? "";
  }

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
      "set_decision_finding", "add_affected_requirement", "remove_affected_requirement",
      "finish_decision",
    ]) questionnaire.enableTool(tool);
  }
}
