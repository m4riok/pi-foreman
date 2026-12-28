import { Step, TextPrompt, type Context, type StepContext, type ToolContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";

export class ArchitecturalExamination extends Step {
  readonly name = "Architectural Examination";
  readonly description = "Check each decision's alignment and dependencies. Flag potential duplication or unnecessary mechanisms for owner review.";
  readonly routingId = "lightweight@1/decisions";
  readonly guidance = new TextPrompt(
    "Identify what the owner may want to challenge, not reasons to defend your design. Examine only the assigned Architectural Decision. Mark it examined with foreman_questionnaire_finish_decision even if there are no new flags. Do not revise the proposal or interrupt for consultation. If the owner intervenes, including during a pause, use foreman_questionnaire_set_decision_flag only at their direction to mark a specific flag addressed or unaddressed, even on a previously examined decision. This does not complete the current examination. If another decision remains, end your reply and wait for its assignment. When none remain, call foreman_advance. Examination is not approval.",
  ).register({ key: "lightweight.decisions.guidance", name: "Architectural Examination Guidance", group: "Planning" });
  readonly settings = {
    planningTools: {
      name: "Architectural Examination Tools",
      description: "Choose the default tools for the agent and its delegated workers when examining architectural decisions.",
      initial: ["read", "grep", "find", "ls", "codemode"],
      tools: true as const,
    },
  };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: { scopes: ["READ"] }, prd: { scopes: ["READ"] },
  };
  private readonly start = new TextPrompt(
    "Carry out the current assignment now. When the work is complete, call foreman_advance.",
  ).register({ key: "lightweight.decisions.start", name: "Architectural Examination Start", group: "Planning" });
  private readonly examination = new TextPrompt(
    `Examine the assigned decision at the level of a system or subsystem: a coherent responsibility the owner could challenge, reject or replace separately, even inside another component. Do not audit file coverage, CSS classes, helper functions or coding techniques.

### Recheck the contributions

Compare the declaration and its links with the actual requirements, owner evidence, Open Decisions and answers. Consult foreman_questionnaire_read for related decisions or other owner evidence when needed.

- REQUIREMENT_ALIGNMENT: Does the mechanism actually contribute what it claims? A link alone does not establish that it addresses the requirement or question. Several decisions can contribute to one outcome.
- DEPENDENCY_CLASSIFICATION: Check both directions. Is a claimed direct contribution really needed only because of another design choice? Is a supporting mechanism actually fulfilling an owner requirement directly? Both relationships can be genuine. Flag misclassification, not the mere existence of dependencies.

### Investigate the responsibility

- EXISTING_FUNCTIONALITY: Check the relevant repository, framework and platform for an existing system with substantially the same responsibility. Flag a proposed separate implementation when you find concrete overlap. If the platform provides caching and the proposal builds another cache, name the existing facility. Do not require feature parity, prove it can replace the proposal or dismiss the overlap because you prefer your implementation. Using the existing facility is not duplication.
- NECESSITY: What owner need calls for this responsibility? Look for enhancements the owner never chose and interpretations of the owner's words that appear in the design but not in the recorded requirements. For example, a requirement to write data does not by itself call for automatic replay of failed writes. Flag the discrepancy rather than deciding what the owner meant. Follow support links: a cache may be needed only because a proposed parser makes multiple passes. Consider the machinery the design introduces, not just whether its parts fit together. A mechanism need not have been requested by name to be necessary.

Reuse relevant evidence. Investigate enough to identify concrete concerns, not to justify your proposal, design alternatives or prove redundancy. Leave judgment to the owner, normally in Proposal Review.

### Mark this decision examined

Check the existing flags supplied with this decision. Compare the underlying issue, not just its wording. Never flag it again: an addressed concern records the owner's decision and an unaddressed one is already awaiting attention. Re-examination does not clear or reopen either.

Call foreman_questionnaire_finish_decision with decision_id. Append only genuinely new concerns in flags, one per issue, each with a category above and a brief reason (500 characters maximum). If nothing is new, send just the ID. Do not record successful checks, an investigation log or a defense of the mechanism.`,
  ).register({ key: "lightweight.decisions.examine", name: "Architectural Examination Assignment", group: "Planning" });
  private readonly followUp = new TextPrompt(
    "This decision is still awaiting explicit completion. Continue the examination and call foreman_questionnaire_finish_decision for the following ID, with flags only for genuinely new concerns.",
  ).register({ key: "lightweight.decisions.followUp", name: "Architectural Examination Follow-Up", group: "Planning" });

  async enter(ctx: StepContext) {
    ctx.logging.task.log("Entering Architectural Examination");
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

  resume(ctx: StepContext) {
    ctx.logging.task.log("Resuming Architectural Examination");
    ctx.free();
  }

  advance(ctx: ToolContext) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    const decision = questionnaire.nextDecision;
    if (decision) return decision.id + ": finish the examination before advancing";
    ctx.complete();
    ctx.logging.task.log("Completed Architectural Examination");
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
    questionnaire.enableTool("finish_decision");
    questionnaire.enableTool("set_decision_flag");
  }
}
