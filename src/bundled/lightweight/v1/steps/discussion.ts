import { OwnerAction, Step, TextPrompt, type Context, type StepContext, type Usage } from "../../../../api.ts";

class FinishDiscussion extends OwnerAction {
  readonly label = "Finish discussion";
  run(ctx: StepContext) {
    ctx.complete();
    ctx.logging.task.log("Completed Discussion");
  }
}

export class Discussion extends Step {
  readonly name = "Discussion";
  readonly description = "Clarify the request with the owner. Only the owner can finish the discussion and advance.";
  readonly actions = { finish: new FinishDiscussion() };
  readonly routingId = "lightweight@1/discussion";
  readonly guidance = new TextPrompt(
    `Discuss the owner's request, investigate relevant existing functionality, clarify ambiguities and explore possible approaches with the owner. The objective is mutual understanding, not producing formal deliverables or obtaining implementation approval.

Use the scratchpad exclusively to preserve relevant investigation findings, technical references and working observations. Do not use it to draft deliverables or track implementation progress.

Remain in discussion until the owner selects Finish discussion in /foreman.`,
  ).register({ key: "lightweight.discussion.guidance", name: "Discussion Guidance", group: "Planning" });
  readonly settings = {
    planningTools: {
      name: "Discussion Tools",
      description: "Choose the default tools for the agent and its delegated workers when discussing the task with the owner.",
      initial: ["read", "grep", "find", "ls", "codemode"],
      tools: true as const,
    },
  };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: { scopes: ["READ"] }, prd: { scopes: ["READ"] },
  };

  enter(ctx: StepContext) {
    ctx.logging.task.log("Entering Discussion");
    ctx.free();
  }
  resume(ctx: StepContext) {
    ctx.logging.task.log("Resuming Discussion");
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
    if (!ctx.repeating) return;
    for (const tool of [
      "create_requirement", "update_requirement", "remove_requirement",
      "create_open_decision", "update_open_decision", "remove_open_decision",
      "reaffirm_open_decision", "record_owner_answer", "propose_resolution",
      "request_consultation", "reopen_open_decision",
    ]) questionnaire.enableTool(tool);
  }
}
