import { Step, TextPrompt, type Context, type StepContext, type ToolContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";

export class FileExamination extends Step {
  readonly name = "File Examination";
  readonly description = "Compare each proposed file operation with its linked architecture. Flag work outside that scope or contributions the change does not support.";
  readonly routingId = "lightweight@1/declarations";
  readonly guidance = new TextPrompt(
    "Examine only the assigned file operation. Mark it examined with foreman_questionnaire_finish_file even if there are no new flags. Do not revise the proposal or interrupt for consultation. If the owner intervenes, including during a pause, use foreman_questionnaire_set_file_flag only at their direction to mark a specific file flag addressed or unaddressed, even on a previously examined operation. This does not complete the current examination. If another file remains, end your reply and wait for its assignment. When none remain, call foreman_advance. Examination is not approval.",
  ).register({ key: "lightweight.declarations.guidance", name: "File Examination Guidance", group: "Planning" });
  readonly settings = {
    planningTools: {
      name: "File Examination Tools",
      description: "Choose the default tools for the agent and its delegated workers when examining file operations.",
      initial: ["read", "grep", "find", "ls", "codemode"],
      tools: true as const,
    },
  };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: { scopes: ["READ"] }, prd: { scopes: ["READ"] },
  };
  private readonly start = new TextPrompt(
    "Carry out the current assignment now. When the work is complete, call foreman_advance.",
  ).register({ key: "lightweight.declarations.start", name: "File Examination Start", group: "Planning" });
  private readonly examination = new TextPrompt(
    `Compare declarations, not code. Examine what the proposed file operation actually says it will do against the linked Architectural Decisions. Ask only these two questions:

1. SCOPE_COMPLIANCE: Is every part of the declared change within the scope of its linked decisions? Flag unrelated work or an undisclosed system or subsystem: a coherent responsibility the owner could challenge, reject or replace separately, even inside an existing component. For example, a downloader declaration does not cover adding a persistent queue for failed downloads. Ordinary implementation details are not separate responsibilities.

2. CONTRIBUTION_VALIDITY: Does the declared change actually contribute what each link claims? Check each contribution, even when several link to the same decision. A file need only supply its stated part. Displaying download statistics does not implement downloading a file just because both concern downloads. Identify the affected contribution and decision by ID when flagging a mismatch.

Do not speculate about code that has not been proposed. A declaration to support XML import is not evidence of inefficient memory use, poor error handling or unnecessary helpers. Do not investigate repository placement, alternatives, consumers or hypothetical regressions. Do not reopen the merits of the architecture.

Check existing file and architectural flags. Never repeat an issue already addressed or still outstanding, even in different words. Flag only distinct file concerns. Leave judgment to the owner.

Call foreman_questionnaire_finish_file with file_id. Append only genuinely new concerns in flags, one per issue, each with a category above and a brief reason (500 characters maximum). If nothing is new, send just the ID. Do not record successful checks or a justification for each contribution.`,
  ).register({ key: "lightweight.declarations.examine", name: "File Examination Assignment", group: "Planning" });
  private readonly followUp = new TextPrompt(
    "This file operation is still awaiting explicit completion. Continue the examination and call foreman_questionnaire_finish_file for the following ID, with flags only for genuinely new concerns.",
  ).register({ key: "lightweight.declarations.followUp", name: "File Examination Follow-Up", group: "Planning" });

  async enter(ctx: StepContext) {
    ctx.logging.task.log("Entering File Examination");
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

  resume(ctx: StepContext) {
    ctx.logging.task.log("Resuming File Examination");
    ctx.free();
  }

  advance(ctx: ToolContext) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    const decision = questionnaire.nextDecision;
    if (decision) return decision.id + ": architectural examination required before file examination";
    const file = questionnaire.nextFile;
    if (file) return file.id + ": finish the examination before advancing";
    ctx.complete();
    ctx.logging.task.log("Completed File Examination");
  }

  status(ctx: Context) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.nextFile?.id ?? "";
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
    questionnaire.enableTool("finish_file");
    questionnaire.enableTool("set_file_flag");
  }
}
