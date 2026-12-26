import { Step, TextPrompt, type Context, type StepContext, type ToolContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";

export class Architecture extends Step {
  readonly name = "Architecture";
  readonly description = "Describe the design mechanisms and their effects. Link each to the requirements and Open Decisions it addresses.";
  readonly routingId = "lightweight@1/architecture";
  readonly guidance = new TextPrompt(
    `Read foreman_questionnaire_read first. An architectural decision explains how the system fulfills a responsibility: what provides the capability, how the parts interact, or what behavior or data contract they establish. Judge the choice by its effect on the design, not by whether it uses new or existing code. Reusing a table component to render records is a design decision: describe how the records reach it and which behavior it supplies. Applying an existing rule to make text bold is a styling detail, not another decision.
Use foreman_questionnaire_create_architectural_decision once per distinct mechanism. Separate mechanisms that can be challenged, rejected or replaced independently, even inside a component or callback. An independently editable requirement, file or content item is not itself a mechanism. Describe the common mechanism once, link each requirement it serves, and leave individual instances and routine edits to file operations. Split an instance out only if it introduces a distinct mechanism or behavior.
Expose assumptions and additional behavior even when the code change is small. Leave necessity, alternatives and trade-offs for Architectural Justification.
Provide mechanism (300 characters), operation (750; what is reused, added or changed, what triggers it and in what order), effects (500; what changes as a result). Add each link separately with foreman_questionnaire_add_decision_contribution. Each link names one requirement_id or open_decision_id and explains its specific contribution (400). Repeat the explanation on each link even when identical. Topical similarity is not a dependency.
Cover every requirement and every Open Decision, including answered questions. A link to an Open Decision also covers its originating requirement. Coverage is not justification, resolution or approval. For a negative constraint, link the mechanism it actually constrains and explain how it respects the boundary. A single mechanism can satisfy a positive requirement and respect a negative constraint. Distinguish an exclusion satisfied by omission from a prohibition that requires changing existing behavior. Do not invent mechanisms, links or file operations just to satisfy coverage.
To revise a decision use foreman_questionnaire_update_architectural_decision with its decision_id and revised fields. Edit or remove individual contributions by contribution_id. Remove obsolete decisions explicitly.`,
  ).register("lightweight.architecture.guidance");
  readonly settings = {
    planningTools: { label: "Planning tools", initial: ["read", "grep", "find", "ls", "codemode"], tools: true as const },
  };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: { scopes: ["READ"] }, prd: { scopes: ["READ"] },
  };
  private readonly start = new TextPrompt(
    "Carry out the current assignment now. When the work is complete, call foreman_advance.",
  ).register("lightweight.architecture.start");

  async enter(ctx: StepContext) { await ctx.controlled().send(this.start); }
  resume(ctx: StepContext) { ctx.free(); }

  advance(ctx: ToolContext) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    const issues = questionnaire.architectureIssues();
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
      "create_architectural_decision", "update_architectural_decision", "remove_architectural_decision",
      "add_decision_contribution", "update_decision_contribution", "remove_decision_contribution",
      "record_owner_answer", "propose_resolution", "request_consultation",
      "reopen_open_decision",
    ]) questionnaire.enableTool(tool);
  }
}
