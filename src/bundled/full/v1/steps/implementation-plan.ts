import { Step, TextPrompt, type Context, type StepContext, type ToolContext, type Usage } from "../../../../api.ts";
import { ImplementationPlan } from "../artifacts/plan.ts";

export class DraftPlan extends Step {
  readonly name = "Implementation plan";
  readonly description = "Organize the approved work into coherent steps with detailed instructions, verification and complete Questionnaire links.";
  readonly artifacts = { plan: ImplementationPlan };
  readonly routingId = "full@1/plan";
  readonly guidance = new TextPrompt(
    `Read the complete approved Questionnaire, PRD and scratchpad with foreman_questionnaire_read, foreman_prd_read and foreman_scratchpad_read. Use them and the conversation to write a coherent implementation strategy, not a file edit list. Stay within the approved scope.
Use foreman_plan_set_overview for the Markdown overview:
# Implementation plan
## Objective
## Proposed architecture and integration with the existing system
## Constraints and behavior to preserve
## Overall verification strategy
Choose the sequence and grouping of work. For each coherent step, give a title, detailed Markdown instructions explaining how to implement and integrate it, behavior to preserve and how to verify the result. Work may span multiple files.
Use foreman_plan_create_step for the title, instructions and verification of each new step. Foreman assigns IDs. Add each reference separately with foreman_plan_add_reference using the step_id and reference ID. Link one or more file operations and exactly all their upstream decisions, Open Decisions and requirements, including question origins. When amending, use foreman_plan_edit_overview or foreman_plan_edit_step to replace an exact, unique passage. Remove obsolete links with foreman_plan_remove_reference and obsolete steps with foreman_plan_remove_step. Keep links separate from prose. Cover the entire approved Questionnaire, then call foreman_advance.
Preserve section order, heading hierarchy, formatting, terminology and requirement IDs. Be concise and unambiguous. Avoid unnecessary jargon and repetition, omit genuinely inapplicable sections and leave no placeholders.`,
  ).register({ key: "full.plan.guidance", name: "Implementation Plan Guidance", group: "Planning" });
  readonly settings = {
    planningTools: {
      name: "Implementation Plan Tools",
      description: "Choose the default tools for the agent and its delegated workers when drafting the implementation plan.",
      initial: ["read", "grep", "find", "ls", "codemode"],
      tools: true as const,
    },
  };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: {}, prd: { scopes: ["READ"] },
  };
  private readonly start = new TextPrompt(
    "Carry out the current assignment now. When the work is complete, call foreman_advance.",
  ).register({ key: "full.plan.start", name: "Implementation Plan Start", group: "Planning" });

  async enter(ctx: StepContext) {
    ctx.logging.task.log("Entering Implementation plan");
    await ctx.controlled().send(this.start);
  }
  resume(ctx: StepContext) {
    ctx.logging.task.log("Resuming Implementation plan");
    ctx.free();
  }

  advance(ctx: ToolContext) {
    const plan: ImplementationPlan = ctx.artifacts.get("plan");
    const issues = plan.issues();
    if (issues.length) return issues.join("\n");
    ctx.complete();
    ctx.logging.task.log("Completed Implementation plan");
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
    ctx.artifacts.find("questionnaire")?.disableWriteTools();
  }
}
