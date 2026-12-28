import { OwnerAction, Step, TextPrompt, type Context, type StepContext, type Usage } from "../../../../api.ts";
import type { ImplementationPlan } from "../artifacts/plan.ts";

class AcceptDeliverables extends OwnerAction {
  readonly label = "Advance";
  override readonly announceMessage = true;

  async run(ctx: StepContext) {
    const plan: ImplementationPlan = ctx.artifacts.get("plan");
    const issues = await plan.issues();
    if (issues.length) {
      return "FOREMAN — Cannot advance\n\n" + issues.join("\n") + "\n\nResolve the outstanding issues or select Amend.";
    }
    ctx.complete();
    ctx.logging.task.log("Completed Deliverables Review");
  }
}

class Amend extends OwnerAction {
  readonly label = "Amend";
  run(ctx: StepContext) { ctx.routeTo!("full@1/prd", true); }
}

export class DeliverablesReview extends Step {
  readonly name = "Deliverables Review";
  readonly description = "Discuss and amend the PRD and implementation plan with the owner before leaving Planning.";
  readonly routes = true;
  readonly actions = { advance: new AcceptDeliverables(), amend: new Amend() };
  readonly routingId = "full@1/deliverables-review";
  readonly guidance = new TextPrompt(
    `Read the PRD and implementation plan and approved Questionnaire with foreman_questionnaire_read, foreman_plan_read and foreman_prd_read. Invite the owner in chat to review and discuss the PRD and implementation plan. Revise the documents in place as directed, preserving unaffected steps and IDs. The Questionnaire is locked. Do not expand scope or start implementation.
Only the owner can end this discussion through /foreman: Advance validates the deliverables and goes to the Planning boundary; Amend revisits PRD generation with the existing work.`,
  ).register({ key: "full.deliverables-review.guidance", name: "Deliverables Review Guidance", group: "Planning" });
  readonly settings = {
    planningTools: {
      name: "Deliverables Review Tools",
      description: "Choose the default tools for the agent and its delegated workers when reviewing the planning deliverables with the owner.",
      initial: ["read", "grep", "find", "ls", "codemode"],
      tools: true as const,
    },
  };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: {}, prd: {},
  };

  enter(ctx: StepContext) {
    ctx.logging.task.log("Entering Deliverables Review");
    ctx.free();
  }
  resume(ctx: StepContext) {
    ctx.logging.task.log("Resuming Deliverables Review");
    ctx.free();
  }

  status() { return "Review and discuss the PRD and plan here. Use /foreman to Advance or Amend."; }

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
    ctx.artifacts.find("questionnaire")?.disableWriteTools();
  }
}
