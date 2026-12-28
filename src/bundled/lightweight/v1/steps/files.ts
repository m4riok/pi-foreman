import { Type } from "typebox";
import { ModelTool, Step, TextPrompt, type Context, type StepContext, type ToolContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";

class ReadArchitectureGuidance extends ModelTool {
  readonly parameters = Type.Object({}, { additionalProperties: false });
  readonly description = new TextPrompt(
    "Read the architectural declaration and amendment rules for Files before changing decisions or their contributions.",
  ).register({ key: "lightweight.files.read_architecture_guidance", name: "Read Architecture Guidance Tool", group: "Planning" });
  private readonly guidance = new TextPrompt(
    `### Purpose

Read foreman_questionnaire_read first. Consider the owner's requirements, constraints, Open Decisions and recorded answers together. Describe HOW the proposed system will satisfy them. Make the design visible to the owner, including the machinery introduced by your own choices.

Distinguish what the owner has established from what you propose. Approval of an Open Decision as a question is not approval of an answer. Do not silently replace an owner answer with your preferred design.

### What constitutes an Architectural Decision

An Architectural Decision is a distinct, functionally coherent mechanism within the proposed implementation that contributes to satisfying one or more user requirements or resolving one or more Open Decisions, either wholly or partially. It may do so directly or by supporting another Architectural Decision.

The mechanism must constitute a system or subsystem with an identifiable responsibility of its own, rather than an implementation detail of another mechanism.

A mechanism does not have to operate independently to constitute a separate Architectural Decision. It must, however, be possible to meaningfully challenge its necessity, reject it or replace it independently of the mechanism it participates in.

The size of the implementation, the number of files involved, whether it introduces new code or reuses existing functionality, and whether it resides inside another component do not determine whether it constitutes an Architectural Decision.

For example, the owner requests:

> Parse an incoming XML feed.

You propose an implementation that parses incoming XML and validates its contents against a predefined schema.

This proposal contains two Architectural Decisions:

1. XML parser — Responsible for interpreting the incoming XML and making its contents available for processing.
2. XML validator — Responsible for determining whether the incoming data conforms to a predefined schema.

Although both mechanisms participate in the same processing flow, their responsibilities are distinct. The owner may accept the parser and reject the validator without rejecting the ability to parse XML. Declare them separately and describe their respective contributions. The request to parse XML does not itself require schema validation.

The internal organization of the parser, how it traverses XML nodes, how it handles ordinary parsing errors and how it distributes processing across helper functions are ordinarily implementation details. Automatically repairing malformed XML to recover otherwise unusable records would establish an additional responsibility, even if implemented entirely inside the parser.

**The boundary is the responsibility established by the mechanism, not the location or complexity of its implementation.**

### What must be declared

Every system or subsystem that forms part of your proposed implementation must be declared as an Architectural Decision, regardless of whether:

- The owner explicitly requested that particular mechanism.
- You consider it technically necessary.
- You consider it an established engineering practice.
- It is already available through an existing library, framework, platform or project component.
- It operates exclusively in support of another mechanism.
- Its presence is invisible to the end user.

Do not omit a mechanism because you believe its inclusion is self-evident or because you cannot imagine the owner objecting to it. Do not conceal additional functional responsibilities within the description of another Architectural Decision.

For example, the owner requests:

> Import product information from a remote supplier feed.

You propose an implementation that includes:

- A remote feed downloader.
- A feed parser.
- A data transformation system.
- A caching subsystem.
- A mechanism for detecting changes since the previous import.
- A mechanism for automatically retrying failed imports.

Each constitutes a distinct Architectural Decision, even though all participate in the same import process. Declaring a single Architectural Decision called "Supplier feed import system" and describing all six mechanisms within it is insufficient.

The owner must be able to examine and reject caching, change detection or automatic retries individually without rejecting the proposed import functionality as a whole. These are examples of choices to disclose if proposed, not features to add.

**Declaring a mechanism does not establish its necessity, authorize its inclusion or demonstrate that the owner requested it. It makes your proposal visible for examination.**

### Distinguishing user requirements from architectural dependencies

When declaring an Architectural Decision, distinguish between a mechanism that satisfies a user requirement and a mechanism that exists to support another Architectural Decision.

A mechanism may be necessary for your proposed implementation without being necessary to satisfy the owner's requirements. Your proposed architecture may introduce dependencies, complications, limitations or additional responsibilities that would not exist under a different architecture.

**Do not attribute requirements introduced by your own architectural choices to the owner.**

In the supplier feed example, suppose your proposed parser requires multiple passes over the incoming feed. To avoid repeatedly downloading the feed, you introduce a caching subsystem.

The parser contributes directly to the owner's requirement to import product information. The caching subsystem exists to accommodate the processing characteristics of your proposed parser. The owner did not request caching, establish a performance requirement or require a parser that makes multiple passes over the feed.

The caching subsystem is therefore an architectural dependency of the proposed parser. It is not a direct contribution to the owner's requirement.

Do not link the cache to the import requirement with the explanation:

> Enables efficient importing of product information from remote supplier feeds.

This invents an efficiency requirement and conceals the origin of the additional machinery.

Instead, link the cache to the parser and describe its actual purpose:

> Supports D002 by retaining the downloaded feed between the multiple processing passes required by the proposed parser, avoiding repeated downloads.

This distinction allows the owner to examine not only the necessity of the caching subsystem but also whether the proposed parser warrants the additional machinery it introduces.

A mechanism may simultaneously contribute directly to a user requirement and support other Architectural Decisions. Declare each relationship according to its actual purpose.

**The fact that a mechanism ultimately participates in delivering a requested feature does not establish that it contributes directly to the owner's requirements.**

### What is not a separate Architectural Decision

Do not mistake an independently editable requirement, deliverable, content item, file, routine implementation detail or verification activity for a separate mechanism. Declare a common mechanism once, link each requirement it serves and leave its individual instances and routine edits to file operations. Separate an instance only if it introduces a distinct responsibility or behavior.

For example, reusing an existing table component to present records is a design choice: describe how the records reach it and which behavior it supplies. Each record displayed is not a separate decision. Applying an existing rule to make text bold is a styling detail.

For a negative constraint, link the mechanism it actually constrains and explain how it respects the boundary. A single mechanism can satisfy a positive requirement and respect a negative constraint. Distinguish an exclusion satisfied by omission from a prohibition that requires changing existing behavior. Do not invent mechanisms, contributions or file operations to satisfy coverage.

### Recording Architectural Decisions

Use foreman_questionnaire_create_architectural_decision once per distinct mechanism. Provide:

- mechanism (300 characters maximum) — Identify the mechanism and its responsibility. Do not merely restate the desired outcome.
- operation (750 characters maximum) — Describe what is reused, added or changed, what triggers it, how the parts interact and in what order.
- effects (500 characters maximum) — Describe what changes as a result, including additional behavior beyond what the owner explicitly requested.

Expose assumptions even when the code change is small. Describe what you propose and how it works. Leave scrutiny of the contributions, possible duplication and necessity to Architectural Examination.

Use foreman_questionnaire_add_decision_contribution once per relationship. The outer decision_id identifies the mechanism making the contribution. In link, provide a specific contribution (400 characters maximum) and exactly one target:

- requirement_id — The owner requirement this mechanism directly helps satisfy.
- open_decision_id — The Open Decision this mechanism helps address, including an answered question.
- decision_id — Another Architectural Decision this mechanism supports. Explain what that design choice needs from this mechanism and why.

For example, if D003 is the cache and D002 is the parser, submit:

{"decision_id":"D003","link":{"decision_id":"D002","contribution":"Retains the downloaded feed between the multiple passes required by the proposed parser."}}

Use the IDs assigned by Foreman. Declare both decisions before linking them. Record each contribution separately, even when the explanation is identical. Topical similarity is not a dependency.

Every Architectural Decision needs at least one contribution. A supporting mechanism may link exclusively to other Architectural Decisions. Each decision must ultimately be traceable to an owner requirement or Open Decision. A group of mechanisms referring only to one another does not establish that traceability.

Cover every requirement and every Open Decision. A link to an Open Decision also covers its originating requirement. Never manufacture a direct contribution merely to satisfy coverage. Coverage is not justification, resolution or approval.

To propose an answer to an unresolved Open Decision, use foreman_questionnaire_propose_resolution with a decision already linked to that question. Do not record a proposal as an owner answer.

To revise a decision use foreman_questionnaire_update_architectural_decision with its decision_id and revised fields. Edit or remove individual contributions by contribution_id. Remove obsolete decisions explicitly.

### Before advancing

Review the proposed design as a whole:

- Could the owner reject a subsystem without rejecting the entire feature? Have you declared that subsystem separately?
- Have you described the actual machinery, or only repeated the owner's desired outcome?
- Have you attributed any obligation created by your design to the owner?
- Can the owner see which mechanisms would no longer be needed if a particular design choice changed?
- Have you multiplied decisions for routine applications of the same mechanism?

**Expose each consequential choice once, explain how it works and make the origin of its responsibilities explicit.**`,
  ).register({ key: "lightweight.files.architecture_guidance", name: "Architecture Guidance for Files", group: "Planning" });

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
  ).register({ key: "lightweight.files.guidance", name: "Files Guidance", group: "Planning" });
  readonly settings = {
    planningTools: {
      name: "File Declaration Tools",
      description: "Choose the default tools for the agent and its delegated workers when declaring file operations and their contributions.",
      initial: ["read", "grep", "find", "ls", "codemode"],
      tools: true as const,
    },
  };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: { scopes: ["READ"] }, prd: { scopes: ["READ"] },
  };
  private readonly start = new TextPrompt(
    "Carry out the current assignment now. When the work is complete, call foreman_advance.",
  ).register({ key: "lightweight.files.start", name: "Files Start", group: "Planning" });

  async enter(ctx: StepContext) {
    ctx.logging.task.log("Entering Files");
    await ctx.controlled().send(this.start);
  }
  resume(ctx: StepContext) {
    ctx.logging.task.log("Resuming Files");
    ctx.free();
  }

  advance(ctx: ToolContext) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    const issues = [...questionnaire.architectureIssues(), ...questionnaire.fileIssues()];
    if (issues.length) return issues.join("\n");
    ctx.complete();
    ctx.logging.task.log("Completed Files");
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
      "create_architectural_decision", "update_architectural_decision", "remove_architectural_decision",
      "add_decision_contribution", "update_decision_contribution", "remove_decision_contribution",
      "record_owner_answer", "propose_resolution", "request_consultation",
      "reopen_open_decision",
    ]) questionnaire.enableTool(tool);
  }
}
