import { Step, TextPrompt, type Context, type StepContext, type ToolContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";

export class OpenDecisions extends Step {
  readonly name = "Open Decisions";
  readonly description = "Identify material gaps in specific requirements. Each question must explain what the owner left unspecified.";
  readonly routingId = "lightweight@1/open-decisions";
  readonly guidance = new TextPrompt(
    `Read foreman_questionnaire_read. For each requirement, identify missing specifications that materially change how it can be fulfilled. Record the questions here; do not ask the owner to answer them in this step. Use foreman_questionnaire_create_open_decision once per genuine gap: give the originating requirement_id, one question (200 characters maximum) and the precise ambiguity (300 maximum). A requirement can have several questions or none.
Work from the requirement, never from a preferred solution. Do not ask research questions, invent features or add speculative safeguards. A question about password policy can arise from "secure passwords"; it does not authorize any particular policy. Record only answers the owner has already given, with evidence. Leave unanswered questions open for Scope Review.
For each question marked for reassessment after a requirement change, correct it, remove it if obsolete or reaffirm it with a specific reason.`,
  ).register("lightweight.open-decisions.guidance");
  readonly settings = {
    planningTools: { label: "Planning tools", initial: ["read", "grep", "find", "ls", "codemode"], tools: true as const },
  };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: { scopes: ["READ"] }, prd: { scopes: ["READ"] },
  };
  private readonly start = new TextPrompt(
    "Carry out the current assignment now. When the work is complete, call foreman_advance.",
  ).register("lightweight.open-decisions.start");

  async enter(ctx: StepContext) { await ctx.controlled().send(this.start); }
  resume(ctx: StepContext) { ctx.free(); }

  advance(ctx: ToolContext) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    const issues = questionnaire.scopeIssues();
    if (issues.length) return issues.join("\n");
    ctx.complete();
  }

  selection(ctx: Context, original: string[]) {
    const configured = ctx.settings.planningTools as string[];
    const available = [...original, ...ctx.activeTools].filter(name => [
      "subagent_agents", "subagent_status", "subagent_steer", "subagent_stop", "subagent_wait", "subagent_reply",
      "subagent", "subagent_workflow", "subagent_resume", "intercom",
    ].includes(name));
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
      "create_open_decision", "update_open_decision", "remove_open_decision",
      "reaffirm_open_decision", "record_owner_answer", "propose_resolution",
      "request_consultation", "reopen_open_decision",
    ]) questionnaire.enableTool(tool);
  }
}
