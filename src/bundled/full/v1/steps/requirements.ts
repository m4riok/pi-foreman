import { Step, type Context, type StepContext, type ToolContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";
import { Coding } from "../identity.ts";
import { Instruction } from "../prompts/instruction.ts";
import { PlanningText } from "../prompts/planning.ts";
import { Tools } from "./controls.ts";

export class Requirements extends Step {
  readonly name = "Architectural user requirements";
  readonly description = "Record each explicit owner request separately, with evidence. Preserve ambiguities for Open Decisions.";
  readonly routingId = Coding.ref("requirements");
  readonly guidance = new Instruction("requirements.guidance", PlanningText.requirements);
  readonly settings = { planningTools: { label: "Planning tools", initial: [...Tools.reading], tools: true as const } };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: { scopes: ["READ"] }, prd: { scopes: ["READ"] },
  };
  private readonly start = new Instruction("requirements.start", PlanningText.start);

  async enter(ctx: StepContext) { await ctx.controlled().send(this.start); }
  resume(ctx: StepContext) { ctx.free(); }

  advance(ctx: ToolContext) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    const issues = questionnaire.requirementIssues();
    if (issues.length) return issues.join("\n");
    ctx.complete();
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
      "create_requirement", "update_requirement", "remove_requirement",
    ]) questionnaire.enableTool(tool);
  }
}
