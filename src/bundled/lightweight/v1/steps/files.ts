import { Type } from "typebox";
import { ModelTool, Step, TextPrompt, type Context, type StepContext, type ToolContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";
import { architectureGuidance, architectureTools } from "./architecture.ts";

class ReadArchitectureGuidance extends ModelTool {
  readonly parameters = Type.Object({}, { additionalProperties: false });
  readonly description = new TextPrompt(
    "Read the architectural declaration and amendment rules for Files before changing decisions or their contributions.",
  ).register("lightweight.files.read_architecture_guidance");
  private readonly guidance = new TextPrompt(architectureGuidance).register("lightweight.files.architecture_guidance");

  run(ctx: ToolContext) { return ctx.render(this.guidance); }
}

export class Files extends Step {
  readonly name = "Files";
  readonly description = "Declare exact file operations and explain each contribution. Every active architectural decision needs a linked file operation.";
  readonly routingId = "lightweight@1/files";
  readonly tools = { foreman_questionnaire_read_architecture_guidance: new ReadArchitectureGuidance() };
  readonly guidance = new TextPrompt(
    `### Purpose

Read foreman_questionnaire_read first. Translate the proposed architecture into the exact file operations needed to implement it. Inspect the relevant repository files, integration points and existing conventions before deciding what must change.

The owner must be able to understand the complete proposed architecture from the Architectural Decisions alone, without discovering additional machinery by reading the file operations. The file declarations must then make it clear where and how each decision will be implemented.

### Architectural completeness

Do not declare a file operation that introduces a mechanism, system or subsystem not already exposed by an Architectural Decision. This applies equally to new files and to behavior added inside existing files, components or callbacks. A link to a broadly related decision is not a substitute for declaring the mechanism.

If investigating the files reveals missing or inaccurately described architecture:

1. Determine whether the machinery is needed to satisfy an owner requirement or only to support a particular design choice. Do not invent a requirement to justify it.
2. Before creating, revising or removing an Architectural Decision or any of its contributions, call foreman_questionnaire_read_architecture_guidance if available to retrieve a fresh copy. Apply its definitions, disclosure requirements and contribution rules to the amendment.
3. If you intend to propose a distinct mechanism, declare it separately and record its actual contributions before declaring the file operations that implement it. If an existing decision inaccurately describes the same mechanism, correct it. Do not broaden an existing decision to hide an independently challengeable responsibility.
4. Reconcile the affected file operations and their contributions with the revised architecture. If you cannot declare the missing mechanism, explain the gap to the owner rather than hiding it in a file operation.

For example, suppose the architecture declares a downloader and a parser. While identifying the files, you propose caching downloaded files between parser passes. Neither creating CacheManager.php nor adding caching inside the downloader is an ordinary implementation detail. First declare the cache as a separate Architectural Decision and link it to the parser it supports. Then declare the actual file changes.

Do not turn every file, helper function, repeated application of a mechanism or verification activity into another Architectural Decision. The distinction is the responsibility introduced, not the physical location of the code.

### Declaring the implementation footprint

Account for every proposed file operation, including changes to existing consumers, integration points and tests where the proposed design requires them. Do not add speculative work. When reusing existing code unchanged, declare the actual integration site, not a fictional edit to the reused code.

Describe what each operation will add, change, move or remove. Identify the relevant components and behavior rather than repeating the file name or the desired outcome. If one file implements several decisions, make each contribution explicit. If several files implement one decision, explain the distinct part each supplies.

Use foreman_questionnaire_create_file_operation once per file operation. Supply:

- path — One repository-relative file path, not a directory or wildcard.
- operation — create for an absent file, modify or delete for an existing file, or rename for a move from an existing path.
- destination — The new, unoccupied path for a rename. Omit it otherwise.
- change (1000 characters maximum) — The exact proposed change to this file.

Use foreman_questionnaire_add_file_contribution separately for each relationship. Supply the file_id and a link containing one active decision_id and its specific contribution (500 characters maximum). Link files only to Architectural Decisions, never directly to requirements or Open Decisions. File Examination will compare the declared change and its contributions with the linked architecture. Describe the proposed work, not a defense of it.

Correct an existing declaration with foreman_questionnaire_update_file_operation using its file_id and revised fields. Edit or remove individual contributions by contribution_id. Remove obsolete declarations with foreman_questionnaire_remove_file_operation, not by deleting files. On repeat, preserve operations already carried out if they still apply.

### Before advancing

Read the updated Questionnaire and check both directions:

- Does every proposed mechanism appear in the architecture, including those discovered during file investigation?
- Does every Architectural Decision have a contribution that ultimately traces to an owner requirement or Open Decision? Are all requirements and Open Decisions still covered?
- Does every Architectural Decision, including each supporting mechanism, have at least one linked file operation? Do those operations together implement the decision as described?
- Does every file operation have at least one genuine architectural contribution? Does any part of the change introduce behavior that its linked decisions do not disclose?

Correct missing declarations and inaccurate links before advancing. Never invent work or relationships to satisfy a coverage check. Passing structural validation does not establish necessity or owner approval.`,
  ).register("lightweight.files.guidance");
  readonly settings = {
    planningTools: { label: "Planning tools", initial: ["read", "grep", "find", "ls", "codemode"], tools: true as const },
  };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: { scopes: ["READ"] }, prd: { scopes: ["READ"] },
  };
  private readonly start = new TextPrompt(
    "Carry out the current assignment now. When the work is complete, call foreman_advance.",
  ).register("lightweight.files.start");

  async enter(ctx: StepContext) { await ctx.controlled().send(this.start); }
  resume(ctx: StepContext) { ctx.free(); }

  advance(ctx: ToolContext) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    const issues = [...questionnaire.architectureIssues(), ...questionnaire.fileIssues()];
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
      "create_file_operation", "update_file_operation", "remove_file_operation",
      "add_file_contribution", "update_file_contribution", "remove_file_contribution",
      ...architectureTools,
    ]) questionnaire.enableTool(tool);
  }
}
