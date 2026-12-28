import { Step, TextPrompt, type Context, type StepContext, type ToolContext, type Usage } from "../../../../api.ts";
import type { Questionnaire } from "../artifacts/questionnaire.ts";

export class OpenDecisions extends Step {
  readonly name = "Open Decisions";
  readonly description = "Identify consequential product and implementation choices left open by the requirements as a whole.";
  readonly routingId = "lightweight@1/open-decisions";
  readonly guidance = new TextPrompt(
    `### Purpose

Read foreman_questionnaire_read and consider the owner's requirements collectively.

Your assignment is to identify consequential product and architectural choices that the owner has left unresolved.

**Open Decisions are not a record of what you need to know in order to design the product. They are a record of decisions that belong to the owner and have not yet been made.**

Whether you can independently design a satisfactory solution is irrelevant. Your ability to solve a problem does not give you the authority to decide how it should be solved.

Your preferences, assumptions, engineering standards and any design you may already have formulated do not constitute owner requirements or decisions.

### What constitutes an Open Decision

An Open Decision must originate from the owner's actual requirements for the product, including any explicitly imposed technical constraints. It must not originate from your preferred implementation or the way you intend to carry out the work.

There are two distinct reasons for recording an Open Decision.

#### 1. Ambiguity of intent

The owner has not sufficiently specified what the product must accomplish. Different reasonable interpretations of the requirement would produce materially different outcomes.

Identify the ambiguity in the owner's requirement itself. Do not substitute questions about possible implementations for a question about what the owner actually means.

For example, the owner specifies:

> The login form must be secure.

The owner has not established what constitutes sufficient security. You may have your own standards for a secure login form and a technically sound design that satisfies those standards. Neither establishes what the owner requires.

The Open Decision is:

> What constitutes a secure login form by the owner's standards?

It is NOT:

- Should we introduce two-factor authentication?
- Should we implement rate limiting?
- Should we introduce a new session management system?

These questions already impose your interpretation of the requirement and introduce specific mechanisms before the desired outcome has been established.

Record the ambiguity in its general form.

#### 2. Freedom of architectural choice

The owner has sufficiently specified the desired outcome but has not specified how that outcome is to be achieved, and fundamentally different implementations could satisfy the requirement.

**An unambiguous requirement can still produce architectural Open Decisions.**

For example, the owner specifies:

> The dashboard must automatically display changes to order statuses within five seconds, without requiring the user to refresh the page.

The desired behavior is clear. However, the requirement could be satisfied through periodic polling, server-sent events, WebSockets or other applicable mechanisms.

These approaches introduce fundamentally different machinery, dependencies, communication patterns and implementation obligations.

The Open Decision is:

> How should order status changes be communicated to the dashboard?

The fact that you have identified a preferred approach, that one approach is easier to implement, or that you are confident you can deliver the requested behavior does not settle this choice.

Record the Open Decision.

### Identifying architectural choices

Inspect the relevant existing code, platform capabilities and established contracts. Understand how the requested product could operate end to end.

Consider the requirements together, not merely as isolated statements. Identify the consequential choices involved in:

- How the product represents, obtains, processes and maintains its data.
- Which existing capabilities can satisfy the requirements.
- Whether fundamentally different architectural approaches could satisfy the owner's explicitly stated requirements, without treating requirements, dependencies or constraints introduced by your own proposed design as part of the owner's requirements.
- Which components would be responsible for the requested behavior.
- How those components would interact.
- What triggers the requested behavior and how it is carried out.

These are areas to investigate, not a mandatory list of questions to generate.

Start from the owner's requirements, not from an architecture you have already imagined. Consider fundamentally different ways of satisfying those requirements before concluding that there is no architectural choice to make.

Do not restrict your investigation to alternative implementations within a design you have already selected.

### Do not presuppose an architecture

When an apparent Open Decision depends on an architectural choice that has not yet been made, identify the underlying choice instead.

For example, the owner specifies:

> Generate a report every morning and email it to the administrator.

You may imagine a background processing subsystem with a scheduler, job queue and dedicated workers.

This does not establish that the product requires a job queue or dedicated workers.

Questions such as:

- Which queue provider should be used?
- How many workers should process reports?
- How should failed jobs be retried?

presuppose an architecture the owner has not selected.

The underlying architectural choice is how scheduled report generation and delivery should be accomplished. Existing scheduling capabilities, direct execution of a scheduled command and background job processing may represent fundamentally different approaches.

Do not generate subsidiary questions whose existence depends exclusively on an unselected architecture.

**Requirements introduced by your proposed solution are not owner requirements. Complications introduced by your proposed solution are not ambiguities in the owner's requirements.**

### Technical preference does not establish authority

Do not eliminate an architectural choice because you consider an alternative:

- Technically inferior.
- Less secure.
- Less elegant.
- Less maintainable.
- Less extensible.
- Less performant.
- Contrary to your preferred engineering practices.

Evaluate whether an alternative satisfies the owner's actual requirements and applicable established constraints, not additional requirements you believe the owner should have imposed.

An alternative is not disqualified because it would fail to provide capabilities that the owner never requested, or because it would not reproduce intermediate mechanisms or responsibilities introduced by your preferred design.

An alternative that demonstrably cannot satisfy an explicit requirement or applicable established constraint is not a viable alternative.

**Technical superiority is not owner authorization. Your ability to recommend one solution over another does not mean that the choice has been made.**

### Significance

Not every unspecified detail warrants an Open Decision.

Record a choice when different answers would materially change the product's behavior, architectural structure, responsibilities, dependencies, data representation or underlying machinery.

Routine implementation decisions remain your responsibility.

For example, the owner specifies:

> Download a remote file.

The precise name of a local variable, whether to extract a helper function and the internal organization of the download routine are ordinary implementation details.

The absence of an explicit request for integrity verification does not, by itself, justify asking whether to introduce an integrity verification subsystem.

If the owner's instructions or the established product context leave it genuinely unclear whether downloading the file alone satisfies the intended outcome, identify that ambiguity:

> Is downloading the file sufficient, or must the product establish anything further about the downloaded file?

Do not introduce a particular validation mechanism as though its necessity had already been established.

The absence of a prohibition is not ambiguity about whether a feature is required.

### What an Open Decision is NOT

Do not record an Open Decision for:

- **Routine implementation details.** Naming, local code organization, helper functions, ordinary programming techniques and similar choices that do not establish consequential behavior or architecture.
- **Development workflow decisions.** How you research, organize, implement, test, delegate or track your work.
- **Research questions.** Facts that can be established by inspecting the existing code, platform, documentation or applicable contracts. Investigate them yourself.
- **Unrequested functionality.** Additional capabilities, safeguards, convenience features or speculative future needs that do not originate from an owner requirement.
- **Consequences of an assumed architecture.** Choices arising exclusively from a solution that has not been selected.
- **Already settled choices.** Decisions explicitly made by the owner or dictated by applicable established contracts. An existing convention or common practice is not necessarily a binding constraint.
- **Architecturally inevitable choices.** Where there is genuinely only one way to satisfy the stated requirements and established constraints.

The fact that you have identified only one solution does not establish that only one solution exists.

### Recording Open Decisions

Use foreman_questionnaire_create_open_decision once per distinct Open Decision.

Provide:

- requirement_id — The owner's requirement from which the Open Decision originates.
- question — A concise, neutral formulation of the unresolved choice. Maximum 200 characters.
- ambiguity — Explain what the owner has not established, why the distinction is consequential and what would materially differ between reasonable interpretations or architectural approaches. Maximum 300 characters.

A requirement may produce several Open Decisions or none. A choice affecting multiple requirements should not be duplicated for each requirement.

Do not phrase questions in a way that presupposes a particular answer, presents your preferred solution as an established necessity or restricts the owner's choices to variations of your preferred architecture.

Record only explicit owner answers. Choose evidence that explains the answer on its own. If the owner accepts or modifies a model proposal, include the relevant model_quote alongside their response when needed to establish what they agreed to.

Leave unanswered questions open for Scope Review.

For each question marked for reassessment following a requirement change, correct it, remove it if obsolete or reaffirm it with a specific reason.

### Before advancing

Review the requirements and the Open Decisions you have recorded. Ask yourself:

- Have I silently selected an architecture because I already know how to implement it?
- Have I treated my preferred solution as the only solution?
- Have I excluded an alternative because it fails my own standards rather than the owner's requirements?
- Have I mistaken an unresolved architectural choice for a routine implementation detail?
- Have I generated questions about mechanisms that the owner never requested and that exist only in my imagined solution?
- Have I identified genuine ambiguities in the owner's intent without imposing my own interpretation?

**Your assignment is to establish what has not been decided, not to demonstrate your ability to decide it.**`,
  ).register({ key: "lightweight.open-decisions.guidance", name: "Open Decisions Guidance", group: "Planning" });
  readonly settings = {
    planningTools: {
      name: "Open Decisions Tools",
      description: "Choose the default tools for the agent and its delegated workers when identifying unresolved decisions.",
      initial: ["read", "grep", "find", "ls", "codemode"],
      tools: true as const,
    },
  };
  readonly usage: Usage = {
    questionnaire: {}, scratchpad: {}, plan: { scopes: ["READ"] }, prd: { scopes: ["READ"] },
  };
  private readonly start = new TextPrompt(
    "Carry out the current assignment now. When the work is complete, call foreman_advance.",
  ).register({ key: "lightweight.open-decisions.start", name: "Open Decisions Start", group: "Planning" });

  async enter(ctx: StepContext) {
    ctx.logging.task.log("Entering Open Decisions");
    await ctx.controlled().send(this.start);
  }
  resume(ctx: StepContext) {
    ctx.logging.task.log("Resuming Open Decisions");
    ctx.free();
  }

  advance(ctx: ToolContext) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    const issues = questionnaire.scopeIssues();
    if (issues.length) return issues.join("\n");
    ctx.complete();
    ctx.logging.task.log("Completed Open Decisions");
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
      "create_open_decision", "update_open_decision", "remove_open_decision",
      "reaffirm_open_decision", "record_owner_answer", "propose_resolution",
      "request_consultation", "reopen_open_decision",
    ]) questionnaire.enableTool(tool);
  }
}
