import { Step, TextPrompt, type Context, type StepContext, type ToolContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";
import { Prd } from "../artifacts/prd.ts";

export class ProductRequirements extends Step {
  readonly name = "Product requirements";
  readonly description = "Translate the approved Questionnaire into a Markdown PRD with observable behavior and acceptance criteria.";
  readonly artifacts = { prd: Prd };
  readonly routingId = "full@1/prd";
  readonly guidance = new TextPrompt(
    `Read the complete approved Questionnaire and scratchpad with foreman_questionnaire_read and foreman_scratchpad_read. Use them and the conversation to write one free-form Markdown PRD. Describe observable, testable behavior for a reader unfamiliar with the architecture. Preserve requirement IDs. Derive acceptance criteria without expanding scope. Technical constraints only if the owner required them. Do not invent assumptions, exclusions, restrictions, defaults, validation, security or performance targets, failure behavior or enhancements. Draft with foreman_prd_write. When revisiting, use foreman_prd_edit to replace an exact, unique passage. Then call foreman_advance.
# Product Requirements Document: [Task title]
## Overview: purpose, relevant current behavior and expected outcome
## Scope: inclusions, explicit exclusions and existing behavior to preserve
## Functional requirements: ID, title, description, expected behavior and acceptance criteria per requirement; condition or trigger and observable response where appropriate
## User workflows: preconditions, flow and expected result
## Business rules and constraints: established rules governing product behavior
## Non-functional requirements: only those explicitly established
## Acceptance scenarios: reference requirement IDs and use Given/When/Then where helpful
Preserve section order, heading hierarchy, formatting, terminology and requirement IDs. Be concise and unambiguous. Avoid unnecessary jargon and repetition, omit genuinely inapplicable sections and leave no placeholders.`,
  ).register({ key: "full.prd.guidance", name: "Product Requirements Guidance", group: "Planning" });
  readonly settings = {
    planningTools: {
      name: "Product Requirements Tools",
      description: "Choose the default tools for the agent and its delegated workers when drafting the product requirements document.",
      initial: ["read", "grep", "find", "ls", "codemode"],
      tools: true as const,
    },
  };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: { scopes: ["READ"] }, prd: {},
  };
  private readonly start = new TextPrompt(
    "Carry out the current assignment now. When the work is complete, call foreman_advance.",
  ).register({ key: "full.prd.start", name: "Product Requirements Start", group: "Planning" });

  async enter(ctx: StepContext) {
    ctx.logging.task.log("Entering Product requirements");
    await ctx.controlled().send(this.start);
  }
  resume(ctx: StepContext) {
    ctx.logging.task.log("Resuming Product requirements");
    ctx.free();
  }

  advance(ctx: ToolContext) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    if (!questionnaire.complete()) return "Complete and approve the Questionnaire before drafting the PRD.";
    const prd: Prd = ctx.artifacts.get("prd");
    if (!prd.complete()) return "Missing PRD";
    ctx.complete();
    ctx.logging.task.log("Completed Product requirements");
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
