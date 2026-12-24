import { Step, TextPrompt, type Context, type StepContext, type ToolContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";

export class Files extends Step {
  readonly name = "Files";
  readonly description = "Declare exact file operations and explain each contribution. Every active architectural decision needs a linked file operation.";
  readonly routingId = "lightweight@1/files";
  readonly guidance = new TextPrompt(
    `Read foreman_questionnaire_read first. Use foreman_questionnaire_create_file_operation once per file operation. Supply a single repository-relative file path, no directories or wildcards. Use create for an absent file and modify or delete for an existing file. For rename, supply the existing path and a new destination; omit destination otherwise.
Describe the exact change (1000 characters maximum). Add each link separately with foreman_questionnaire_add_file_contribution. Each names one active decision_id and explains its specific contribution (500 characters maximum). Link only to architectural decisions, never directly to requirements or Open Decisions. Leave justification for File Justification.
Cover every active architectural decision. When reusing existing code, declare the actual integration site, not a fictional edit to the reused code. Correct an existing operation with foreman_questionnaire_update_file_operation using its file_id and revised fields. Edit or remove individual contributions by contribution_id. Remove obsolete declarations with foreman_questionnaire_remove_file_operation, not by deleting files. On repeat, preserve operations already carried out if they still apply.`,
  ).register("lightweight.files.guidance");
  readonly settings = {
    planningTools: { label: "Planning tools", initial: ["read", "grep", "find", "ls", "codemode"], tools: true as const },
  };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: { scopes: ["READ"] }, prd: { scopes: ["READ"] },
  };
  private readonly start = new TextPrompt(
    "Carry out the current assignment now. When the work is complete, call foreman_advance.",
  ).register("lightweight.files.start");

  async enter(ctx: StepContext) { await ctx.controlled().send(this.start); }
  resume(ctx: StepContext) { ctx.free(); }

  advance(ctx: ToolContext) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    const issues = questionnaire.fileIssues();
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
      "create_file_operation", "update_file_operation", "remove_file_operation",
      "add_file_contribution", "update_file_contribution", "remove_file_contribution",
      "record_owner_answer", "propose_resolution", "request_consultation",
      "reopen_open_decision",
    ]) questionnaire.enableTool(tool);
  }
}
