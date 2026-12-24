import { Step, type Context, type StepContext, type ToolContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";
import { Prd } from "../artifacts/prd.ts";
import { Coding } from "../identity.ts";
import { Instruction } from "../prompts/instruction.ts";
import { PlanningText } from "../prompts/planning.ts";
import { Tools } from "./controls.ts";

export class ProductRequirements extends Step {
  readonly name = "Product requirements";
  readonly description = "Translate the approved Questionnaire into a Markdown PRD with observable behavior and acceptance criteria.";
  readonly artifacts = { prd: Prd };
  readonly routingId = Coding.ref("prd");
  readonly guidance = new Instruction("prd.guidance", PlanningText.prd);
  readonly settings = { planningTools: { label: "Planning tools", initial: [...Tools.reading], tools: true as const } };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: { scopes: ["READ"] }, prd: {},
  };
  private readonly start = new Instruction("prd.start", PlanningText.start);

  async enter(ctx: StepContext) { await ctx.controlled().send(this.start); }
  resume(ctx: StepContext) { ctx.free(); }

  advance(ctx: ToolContext) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    if (!questionnaire.complete()) return "Complete and approve the Questionnaire before drafting the PRD.";
    const prd: Prd = ctx.artifacts.get("prd");
    if (!prd.complete()) return "Missing PRD";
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
    ctx.artifacts.find("questionnaire")?.disableWriteTools();
  }
}
