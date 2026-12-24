import { Step, type Context, type StepContext, type ToolContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";
import { Coding } from "../identity.ts";
import { Instruction } from "../prompts/instruction.ts";
import { PlanningText } from "../prompts/planning.ts";
import { Tools } from "./controls.ts";

export class FileJustification extends Step {
  readonly name = "File justification";
  readonly description = "Assess every declared contribution, then examine placement, proportionality, scope and impact on existing functionality. Flag concerns for owner review.";
  readonly routingId = Coding.ref("declarations");
  readonly guidance = new Instruction("declarations.guidance", PlanningText.justification);
  readonly settings = { planningTools: { label: "Planning tools", initial: [...Tools.reading], tools: true as const } };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: { scopes: ["READ"] }, prd: { scopes: ["READ"] },
  };
  private readonly start = new Instruction("declarations.start", PlanningText.start);
  private readonly examination = new Instruction("declarations.examine", PlanningText.declarations);
  private readonly followUp = new Instruction("declarations.followUp", PlanningText.followUp);

  async enter(ctx: StepContext) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    const conversation = ctx.controlled();
    let file = questionnaire.nextFile;
    if (!file) {
      await conversation.send(this.start);
      return;
    }

    while (file) {
      this.examination.dynamic = JSON.stringify(questionnaire.fileEvidence(file), null, 2);
      await conversation.send(this.examination);
      while (questionnaire.nextFile?.id === file.id) {
        this.followUp.dynamic = file.id;
        await conversation.send(this.followUp);
      }
      file = questionnaire.nextFile;
    }
  }

  resume(ctx: StepContext) { ctx.free(); }

  advance(ctx: ToolContext) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    const decision = questionnaire.nextDecision;
    if (decision) return decision.id + ": architectural examination required before file justification";
    const file = questionnaire.nextFile;
    if (file) return file.id + ": finish the examination before advancing";
    ctx.complete();
  }

  status(ctx: Context) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.nextFile?.id ?? "";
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
      "set_file_finding", "assess_file_contribution", "finish_file",
    ]) questionnaire.enableTool(tool);
  }
}
