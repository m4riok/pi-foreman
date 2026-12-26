import { Step, TextPrompt, type Context, type StepContext, type ToolContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";

export class ArchitecturalJustification extends Step {
  readonly name = "Architectural justification";
  readonly description = "Examine each mechanism against owner evidence, existing capabilities, alternatives, scope and file operations. Distinguish proposal defects from choices requiring owner judgment.";
  readonly routingId = "lightweight@1/decisions";
  readonly guidance = new TextPrompt(
    "Examine only the assigned item. Finish it explicitly. If another examination remains, end your reply and wait for its assignment. When none remain, call foreman_advance. Do not revise the proposal or start owner consultation.",
  ).register("lightweight.decisions.guidance");
  readonly settings = {
    planningTools: { label: "Planning tools", initial: ["read", "grep", "find", "ls", "codemode"], tools: true as const },
  };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: { scopes: ["READ"] }, prd: { scopes: ["READ"] },
  };
  private readonly start = new TextPrompt(
    "Carry out the current assignment now. When the work is complete, call foreman_advance.",
  ).register("lightweight.decisions.start");
  private readonly examination = new TextPrompt(
    `Critically examine the current mechanism against the supplied owner evidence, Open Decisions and resolutions, and applicable owner, global and project guidance. Do not defend the proposal by default. Use foreman_questionnaire_set_decision_finding for the current decision_id, one dimension per call, including a separate attention_required call. Call foreman_questionnaire_finish_decision when complete and correct any reported issues before finishing again.
Necessity: describe exactly what would go unfulfilled without this mechanism and why. Add affected requirements individually with foreman_questionnaire_add_affected_requirement, including origins of linked Open Decisions. Use foreman_questionnaire_remove_affected_requirement for obsolete references. If none would be affected, leave the list empty and flag the lack of necessity. Good practice or a problem introduced by the proposal is not an owner requirement.
Existing capabilities: investigate the relevant platform, framework and repository. Describe what you checked, what is available and any specific limitation. If nothing applies, set available and limitation to null. If the capability suffices, use null for limitation.
Simpler alternative: investigate whether less machinery could meet the requirement. Describe what you checked. Give the alternative and assess its trade-offs, or set both to null if none was found.
Complete both investigations at a depth proportionate to the decision. For straightforward reuse, briefly identify the existing contract and why it fits. Investigate further where behavior, dependencies or trade-offs are consequential or uncertain. Reuse relevant findings with a brief explanation instead of repeating the investigation. Never invent findings.
Scope compliance: identify additional behavior and assumptions beyond the owner's instructions. Use null separately for each absent finding.
Implementation coverage: assess whether the linked file operations implement the entire mechanism. Identify missing work by file and decision ID.
Undeclared mechanisms: check for distinct capabilities or behavior beyond the decisions sharing those files. Routine implementation details and repeated applications of a declared design are not missing decisions.
An examination may uncover substantial useful information and still conclude that the decision is sound. Findings that clarify how to carry out the work do not by themselves warrant escalation.
Use attention_required only for a concrete proposal defect or an unresolved choice requiring owner judgment. Distinguish the two: if requirements, owner answers, standing instructions or existing contracts settle the issue, state the necessary correction, not a question. Flag unsupported scope, unnecessary mechanisms and real coverage gaps.
Keep routine engineering observations in the relevant finding. Do not escalate routine coding or testing details, settled choices the proposal respects, or speculative edge cases. If several records share a problem, reference the underlying issue by ID and note only this decision's specific impact. Use null when no action is needed. Do not reject, repair or pause for individual consultation. Examination is not approval.`,
  ).register("lightweight.decisions.examine");
  private readonly followUp = new TextPrompt(
    "The following examination is unfinished. Continue your existing work, correct outstanding issues and call the corresponding finish tool.",
  ).register("lightweight.decisions.followUp");

  async enter(ctx: StepContext) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    const conversation = ctx.controlled();
    let decision = questionnaire.nextDecision;
    if (!decision) {
      await conversation.send(this.start);
      return;
    }

    while (decision) {
      this.examination.dynamic = JSON.stringify(questionnaire.decisionEvidence(decision), null, 2);
      await conversation.send(this.examination);
      while (questionnaire.nextDecision?.id === decision.id) {
        this.followUp.dynamic = decision.id;
        await conversation.send(this.followUp);
      }
      decision = questionnaire.nextDecision;
    }
  }

  resume(ctx: StepContext) { ctx.free(); }

  advance(ctx: ToolContext) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    const decision = questionnaire.nextDecision;
    if (decision) return decision.id + ": finish the examination before advancing";
    ctx.complete();
  }

  status(ctx: Context) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.nextDecision?.id ?? "";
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
      "set_decision_finding", "add_affected_requirement", "remove_affected_requirement",
      "finish_decision",
    ]) questionnaire.enableTool(tool);
  }
}
