import { Step, TextPrompt, type Context, type StepContext, type ToolContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";

export class Requirements extends Step {
  readonly name = "Architectural user requirements";
  readonly description = "Record each explicit owner request separately, with evidence. Preserve ambiguities for Open Decisions.";
  readonly routingId = "lightweight@1/requirements";
  readonly guidance = new TextPrompt(
    `Read the owner's instructions and foreman_questionnaire_read first. Use foreman_questionnaire_create_requirement once per independently satisfiable owner commitment, including explicit technical constraints. Split independent commitments. Preserve vague wording: "secure passwords" does not specify a length or policy. Do not turn context, suggestions, research, assumed defaults or best practices into requests.
Use one statement (250 characters maximum). Cite exact words from a single user message on this session branch, the absolute path of an owner-provided document and an exact passage, or the question and explicit owner selection. Foreman checks quotes and passages on creation and correction, ignoring only whitespace differences. A matching quotation is not enough: it must actually instruct you to do this. Foreman assigns the ID. Correct existing records by ID rather than duplicating them. Leave missing specifications for Open Decisions.`,
  ).register("lightweight.requirements.guidance");
  readonly settings = {
    planningTools: { label: "Planning tools", initial: ["read", "grep", "find", "ls", "codemode"], tools: true as const },
  };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: { scopes: ["READ"] }, prd: { scopes: ["READ"] },
  };
  private readonly start = new TextPrompt(
    "Carry out the current assignment now. When the work is complete, call foreman_advance.",
  ).register("lightweight.requirements.start");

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
      "create_requirement", "update_requirement", "remove_requirement",
    ]) questionnaire.enableTool(tool);
  }
}
