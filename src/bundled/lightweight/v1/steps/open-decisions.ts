import { Step, TextPrompt, type Context, type StepContext, type ToolContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";

export class OpenDecisions extends Step {
  readonly name = "Open Decisions";
  readonly description = "Identify consequential product and implementation choices left open by the requirements as a whole.";
  readonly routingId = "lightweight@1/open-decisions";
  readonly guidance = new TextPrompt(
    `Read foreman_questionnaire_read and consider the requirements together. Start with the design of the system, not the presentation of a solution you have already imagined. Do not mine each requirement for missing details. Inspect the relevant code and host capabilities. Trace how the requested product would work end to end: what triggers it, how data flows and changes, and how the parts integrate. Distinguish what the owner and existing contracts already settle from what you would have to decide on the owner's behalf.
Identify unresolved design choices first: how the product represents its data, which components own which behavior, and how they interact. Do not assume those choices are settled and ask only what the user sees. If a question presupposes an unchosen design, examine the underlying choice instead.
Ask which unresolved choices would materially change the implementation or core product behavior. For each, explain what remains open and what would differ in the resulting code or behavior. Identify the choice without committing to a solution.
Do not turn routine details into Open Decisions just because the brief is silent. A question belongs here only if the requirements or existing system establish a concrete, consequential trade-off.
Exclude questions about how you organize, write or track the work, even if a workflow instruction was recorded as a requirement. Keep working notes in the Scratchpad if useful.
Use foreman_questionnaire_create_open_decision once per genuine gap: give the originating requirement_id, one question (200 characters maximum) and the precise ambiguity (300 maximum). A requirement can have several questions or none.
Do not ask research questions, invent features or add speculative safeguards. Record only explicit owner answers. Choose evidence that explains the answer on its own. If the owner accepts or modifies a model proposal, include the relevant model_quote alongside their response when needed to show what they agreed to. Leave unanswered questions open for Scope Review.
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
