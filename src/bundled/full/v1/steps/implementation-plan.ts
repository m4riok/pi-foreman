import { Step, type Context, type StepContext, type ToolContext, type Usage } from "../../../../api.ts";
import { ImplementationPlan } from "../artifacts/plan.ts";
import { Coding } from "../identity.ts";
import { Instruction } from "../prompts/instruction.ts";
import { PlanningText } from "../prompts/planning.ts";
import { Tools } from "./controls.ts";

export class DraftPlan extends Step {
  readonly name = "Implementation plan";
  readonly description = "Organize the approved work into coherent steps with detailed instructions, verification and complete Questionnaire links.";
  readonly artifacts = { plan: ImplementationPlan };
  readonly routingId = Coding.ref("plan");
  readonly guidance = new Instruction("plan.guidance", PlanningText.plan);
  readonly settings = { planningTools: { label: "Planning tools", initial: [...Tools.reading], tools: true as const } };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: {}, prd: { scopes: ["READ"] },
  };
  private readonly start = new Instruction("plan.start", PlanningText.start);

  async enter(ctx: StepContext) { await ctx.controlled().send(this.start); }
  resume(ctx: StepContext) { ctx.free(); }

  advance(ctx: ToolContext) {
    const plan: ImplementationPlan = ctx.artifacts.get("plan");
    const issues = plan.issues();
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
    ctx.artifacts.find("questionnaire")?.disableWriteTools();
  }
}
