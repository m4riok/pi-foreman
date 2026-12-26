import { Step, TextPrompt, type Context, type StepContext, type ToolContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";

export class FileJustification extends Step {
  readonly name = "File justification";
  readonly description = "Assess every declared contribution, then examine placement, proportionality, scope and impact on existing functionality. Identify material corrections and unresolved choices.";
  readonly routingId = "lightweight@1/declarations";
  readonly guidance = new TextPrompt(
    "Examine only the assigned item. Finish it explicitly. If another examination remains, end your reply and wait for its assignment. When none remain, call foreman_advance. Do not revise the proposal or start owner consultation.",
  ).register("lightweight.declarations.guidance");
  readonly settings = {
    planningTools: { label: "Planning tools", initial: ["read", "grep", "find", "ls", "codemode"], tools: true as const },
  };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: { scopes: ["READ"] }, prd: { scopes: ["READ"] },
  };
  private readonly start = new TextPrompt(
    "Carry out the current assignment now. When the work is complete, call foreman_advance.",
  ).register("lightweight.declarations.start");
  private readonly examination = new TextPrompt(
    `Examine the current file operation against the supplied architectural decisions, their examinations and concerns, Open Decisions and owner evidence. Use foreman_questionnaire_set_file_finding for this file_id, one dimension per call, including a separate attention_required call. Call foreman_questionnaire_finish_file when complete and correct any reported issues before finishing again. Limit each text field to 750 characters and use null for absent findings.
Contributions: assess each link separately with foreman_questionnaire_assess_file_contribution using its contribution_id (C...), including repeated decision IDs. Check whether the described change really fulfills that specific claim; identify missing work or unsupported relationships in discrepancies. Do not merely repeat the claim.
Placement: explain how the location and organizational boundary fit the responsibility, cohesion and repository conventions. Do not require a separate file to be indispensable.
Proportionality: investigate whether the implementation adds more machinery, abstraction or behavior than warranted by these contributions. Explain what you investigated, any excess and any simpler alternative that preserves code quality. Fewer files, lines or components do not by themselves mean simpler code.
Scope compliance: independently identify changes beyond the linked architecture, including unrelated refactoring.
Existing functionality: investigate actual consumers, contracts and dependencies. Explain what you checked, who is affected, behavior to preserve and credible potential regressions. Do not speculate about hypothetical callers.
Complete both investigations. Keep routine edits brief: cite the relevant evidence and result. Give more detail where shared behavior, dependencies or credible regressions are involved. Do not demand a separate mechanism or a line-by-line implementation plan for ordinary edits.
Use attention_required only when a file operation needs a concrete correction or an unresolved choice requires owner judgment. State the correction when existing instructions or contracts settle it. Routine coding and testing notes belong in the findings, not the attention summary. If a linked decision already identifies the issue, cite its ID and explain any distinct file impact rather than raising the same question again. Use null when no action is needed. Do not reject, revise or interrupt for individual consultation. Examination is not approval.`,
  ).register("lightweight.declarations.examine");
  private readonly followUp = new TextPrompt(
    "The following examination is unfinished. Continue your existing work, correct outstanding issues and call the corresponding finish tool.",
  ).register("lightweight.declarations.followUp");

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
      "set_file_finding", "assess_file_contribution", "finish_file",
    ]) questionnaire.enableTool(tool);
  }
}
