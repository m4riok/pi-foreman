import { OwnerAction, Step, TextPrompt, type Context, type StepContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";

class FinishScope extends OwnerAction {
  readonly label = "Finish scope review";
  override readonly announceMessage = true;

  async run(ctx: StepContext) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    const issues = await questionnaire.reviewIssues();
    if (issues.length) return "FOREMAN — Cannot advance\n\n" + issues.join("\n");
    ctx.complete();
    ctx.logging.task.log("Completed Scope Review");
  }
}

export class ScopeReview extends Step {
  readonly name = "Scope Review";
  readonly description = "Review requirements and open decisions with the owner. Only the owner can finish this discussion.";
  readonly actions = { finish: new FinishScope() };
  readonly routingId = "lightweight@1/scope-review";
  readonly guidance = new TextPrompt(
    `Read foreman_questionnaire_read. Briefly present the recorded requirements and open decisions by ID, including each question's origin, and invite corrections. The owner can inspect the evidence in View Current Task → Questionnaire. Discuss what was actually requested and what remains unclear, not proposed architecture.
Apply owner corrections directly, one record at a time. Use foreman_questionnaire_record_owner_answer only for explicit answers with evidence. After changing a requirement, check every affected question: correct it, remove it if no longer applicable or reaffirm it with a specific reason. Removing a requirement also removes its questions and unsupported downstream records. Inspect shared survivors and reassess their meaning. Do not invent replacements or treat silence as consent.
Use foreman_questionnaire_set_approval separately for each requirement and Open Decision the owner accepts. Every one needs APPROVED before leaving. Approval of an unanswered question accepts the question, not a resolution. Changes invalidate affected approvals; review them again. Unanswered questions may remain open. Stay in conversation until the owner selects Finish scope review in F10 or /foreman. This does not authorize implementation.`,
  ).register({ key: "lightweight.scope-review.guidance", name: "Scope Review Guidance", group: "Planning" });
  readonly settings = {
    planningTools: {
      name: "Scope Review Tools",
      description: "Choose the default tools for the agent and its delegated workers when reviewing the scope with the owner.",
      initial: ["read", "grep", "find", "ls", "codemode"],
      tools: true as const,
    },
  };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: { scopes: ["READ"] }, prd: { scopes: ["READ"] },
  };

  enter(ctx: StepContext) {
    ctx.logging.task.log("Entering Scope Review");
    ctx.free();
  }
  resume(ctx: StepContext) {
    ctx.logging.task.log("Resuming Scope Review");
    ctx.free();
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
      "create_open_decision", "update_open_decision", "remove_open_decision",
      "reaffirm_open_decision", "record_owner_answer", "propose_resolution",
      "request_consultation", "reopen_open_decision", "set_approval",
    ]) questionnaire.enableTool(tool);
  }
}
