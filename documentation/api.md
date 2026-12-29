# Pi Foreman Public API Reference

[README](../README.md) · [Package setup](../README.md#developing-foreman-packages) · [Public exports](../src/api.ts)

Use this reference when writing a package for Foreman. If you want to assemble a workflow from existing steps without writing TypeScript, see [Composing Your Own Workflows](../README.md#composing-your-own-workflows).

1. [API overview](#api-overview)
2. [Packages and registration](#packages-and-registration)
3. [Task types](#task-types)
4. [Phases](#phases)
5. [Steps](#steps)
6. [Execution contexts](#execution-contexts)
7. [Conversations](#conversations)
8. [Artifacts](#artifacts)
9. [Tools and owner actions](#tools-and-owner-actions)
10. [Prompts](#prompts)
11. [Settings](#settings)
12. [Logging](#logging)
13. [Workflow definitions](#workflow-definitions)

## API overview

A package supplies classes that Foreman registers and calls as a task progresses. Foreman tracks the task's position. Your step decides what work to do, what evidence to check and when to move on. Pi handles the model conversation and tool calls.

For example, a research workflow might require a question before collecting evidence. A prompt can tell the model to record the question. A TypeScript check can prevent the workflow from proceeding until the question has actually been recorded. The choice of what constitutes sufficient evidence belongs to the package.

Import runtime classes and types from `@m4riok/pi-foreman`. The host supplies the running API. The [README example](../README.md#write-the-step) shows a standalone step. The example below adds a task type, a phase and a workflow so you can start a task with the package alone.

### A complete package

Save this as `index.ts` in a [TypeScript package](../README.md#set-up-a-typescript-package). It uses the owner's task description as the research question. After you install the package and activate **Research Brief**, create a task with a question in the description. Discuss it in chat and choose **F10 → Accept question**. If the description is blank, the action reports why it can't proceed.

```ts
import {
  OwnerAction, Phase, Step, TaskType, TextPrompt,
  type Package, type StepContext,
} from "@m4riok/pi-foreman";

class Research extends TaskType {
  readonly name = "Research";
  readonly phases = ["research@1/brief"];
}

class Brief extends Phase {
  readonly name = "Brief";
}

class AcceptQuestion extends OwnerAction {
  readonly label = "Accept question";
  override readonly announceMessage = true;

  run(ctx: StepContext) {
    if (!ctx.task.description.trim()) {
      return "Create a task with the research question in its description.";
    }
    ctx.complete();
  }
}

class DiscussQuestion extends Step {
  readonly name = "Discuss Question";
  readonly description = "Discuss the research question before accepting it.";
  readonly actions = { accept: new AcceptQuestion() };
  readonly guidance = new TextPrompt(
    "Discuss the research question in the task description with the owner."
  ).register({ key: "research.discuss", name: "Discuss Question", group: "Brief" });

  enter(ctx: StepContext) { ctx.free(); }
  resume(ctx: StepContext) { ctx.free(); }
}

export default {
  id: "research",
  name: "Research Tools",
  description: "Agree on a research question before gathering evidence.",
  version: 1,
  register(api) {
    api.type("research@1/research", Research);
    api.phase("research@1/brief", Brief);
    api.step("research@1/discuss", DiscussQuestion);
    api.workflow({
      id: "research@1/briefing",
      name: "Research Brief",
      type: "research@1/research",
      steps: [["research@1/discuss"]],
    });
  },
} satisfies Package;
```

The check establishes that a description exists. The owner judges whether it's a useful question. Since this is the only step, accepting it ends the workflow and makes **Mark Task Complete** available.

The remaining examples are individual declarations or excerpts. For larger packages, see the independent [Lightweight](../src/bundled/lightweight/v1/) and [Full](../src/bundled/full/v1/) implementations.

## Packages and registration

[Package contracts](../src/engine/contributors.ts) · [Full registration and storage](../src/bundled/full/v1/index.ts)

The default export of the package entry point is a `Package`. Its `id` identifies the package across releases. `name` and `description` appear in the package browser. A package can supply only steps, or several task types and workflows installed together.

```ts
interface Release {
  version: number;
  register?(api: Registration): void;
}

interface Package extends Release {
  id: string;
  name: string;
  description: string;
  archives?: Array<() => Promise<{ default: Release }>>;
  schema?: { create: string; migrations: Record<number, string> };
  data?: TaskData<unknown>;
  fixtures?: { install: string; remove: string };
}

interface Registration {
  type<S>(id: string, type: new () => TaskType<S>): void;
  phase<S>(id: string, phase: new () => Phase<S>): void;
  step<S>(id: string, step: new () => Step<S>): void;
  workflow(template: WorkflowTemplate): void;
}
```

Pass constructors to `type`, `phase` and `step`. Foreman constructs the contributors during registration, before there's a task. Keep task-specific values in `ctx.state` or an artifact rather than on a shared step instance. Pass a [template](#workflow-definitions) to `workflow`.

Use distinct IDs within each kind of contribution. The bundled packages use `package@version/name`, for example `full@1/discussion`. This lets several releases register different implementations of the same logical step. A workflow refers to those IDs, not display names.

### Installation and releases

| Operation | What Foreman does |
| --- | --- |
| Discover | Loads bundled packages, manual contributions and installed CLI packages at startup. Uninstalled CLI downloads load when the user opens **Packages**. Discovery does not install a package. |
| Install | Runs `schema.create` and `fixtures.install` when supplied, enrolls prompts and saves workflow templates as inactive workflows. |
| Upgrade | Runs schema migrations in ascending order, updates the installed release and registers its prompts and workflows. |
| Uninstall | Deletes tasks of the package's task types across projects, removes imported steps from surviving workflows, runs fixture removal and deletes the package database, including [artifacts used by other packages](#storage-ownership-and-uninstallation). |

Supply `fixtures.install` and `fixtures.remove` for package-owned setup and teardown statements.

### Package Upgrades and Database Migrations

Foreman uses the same upgrade process for local, npm and Git packages. It compares the numeric `Package.version` in the discovered code with the version installed in its database. The npm version or Git revision identifies the download, not the Foreman release.

Suppose v1 of your package stores documents and v2 adds a separate table for reviews. Keep the same package `id`, export v2 from the root `index.ts` and include these fields in the package definition in `v2/index.ts`:

```ts
version: 2,
archives: [() => import("../v1/index.ts")],
schema: {
  create: `
    DEFINE TABLE documents SCHEMALESS;
    DEFINE TABLE reviews SCHEMALESS;
  `,
  migrations: {
    2: `DEFINE TABLE reviews SCHEMALESS;`,
  },
},
```

When you update the files under `~/.pi/foreman/contributions/` and reload Pi, **Packages** shows **v1 → v2**. The archived v1 implementation remains in use until the user chooses **Upgrade**. Foreman then runs the migration and saves the installed version, prompt registrations and new workflow templates in one transaction.

| Starting point | What runs |
| --- | --- |
| Fresh v2 installation | `schema.create` creates both tables. |
| Upgrade from v1 to v2 | `schema.migrations[2]` adds `reviews` and leaves existing documents in place. |
| Upgrade from v1 to v4 | Foreman runs `migrations[2]`, `migrations[3]` and `migrations[4]` in order. |

Each migration key is the **destination version**. If your package declares a schema, supply a SurrealQL entry for every version the upgrade crosses. A missing entry stops the upgrade. Keep `create` up to date so a fresh install produces the same schema as an upgrade.

**Existing tasks keep their workflow definitions.** The migration changes the package database, so archived steps and artifacts must still work with the migrated data. In this example, v1 tasks can continue reading `documents` while v2 also uses `reviews`. If you change how documents are stored, test that a v1 task can still resume, read and update its documents after the upgrade.

Ship each earlier release as an executable module whose default export is a `Release`. Preserve its contribution IDs, artifact class names and dependencies. Foreman loads the archives you supply. See [Organizing your package](../README.md#organizing-your-package) for the directory layout.

### TaskData

Use `Package.data` for package-owned state shared by contributors in a task. `S` is the state type used by your classes and contexts. Foreman binds `$task` to the task ID and `$data` to the state being written. The first result of `read` should be the state value itself.

```ts
interface TaskData<S> {
  initial(task: TaskInfo): S;
  read: string;
  write: string;
  delete: string;
}
```

For example, to remember which sources the owner accepted, add the following fields to your package definition:

```ts
schema: {
  create: "DEFINE TABLE research_work SCHEMALESS;",
  migrations: {},
},
data: {
  initial(): { accepted: string[] } { return { accepted: [] }; },
  read: "SELECT VALUE work FROM ONLY type::record('research_work', $task);",
  write: "UPSERT type::record('research_work', $task) SET work = $data;",
  delete: "DELETE type::record('research_work', $task);",
},
```

A `Step<{ accepted: string[] }>` from this package can then update `ctx.state.accepted`. An imported step sees its own package's state. Use [artifacts](#artifacts) to exchange work across packages.

## Task types

[TaskType and Initializer](../src/engine/contributors.ts) · [Bundled coding task](../src/bundled/lightweight/v1/index.ts)

Extend `TaskType<S>` to define a kind of work. Supply `name: string` and `phases: string[]`. Each phase ID must refer to a phase from the task type's package. All workflows for this type use that phase order, even when some phases are empty.

| Member | When to use it |
| --- | --- |
| `initialization?: Initializer<S>` | Run setup when a task is created, before the first step. |
| `join?(ctx, host)` | Run participation-specific logic when a session joins the task. |
| `after: Record<string, OwnerAction<S>>` | Offer actions after the workflow ends, while the task is still open. |

### Initialization and participation

```ts
abstract class Initializer<S = unknown> {
  abstract run(ctx: InitializationContext<S>, answer?: string):
    Interaction | void | Promise<Interaction | void>;
}
```

Return an `Interaction` to ask the owner a question. Foreman calls `run` again with the selected **key**, not the displayed label. Returning without a question starts the first nonempty phase. For example, in a package with the corresponding `TaskData`:

```ts
class ChooseAudience extends Initializer<{ audience: string }> {
  run(ctx: InitializationContext<{ audience: string }>, answer?: string) {
    if (answer === undefined) {
      return {
        title: "Audience",
        text: "Who will read the report?",
        choices: { team: "Project team", public: "General public" },
      };
    }
    ctx.state.audience = answer;
  }
}
```

Assign `readonly initialization = new ChooseAudience()` on the task type. `join` is separate from initialization. It receives a narrower context and the session host:

```ts
join?(
  ctx: Pick<Context<S>, "task" | "state" | "cwd" | "tree" | "settings" | "logging">,
  host: SessionHost
): void | Promise<void>;

interface SessionHost {
  id: string;
  toolSource(name: string): string | undefined;
}
```

### Shared contributor hooks

Task types, phases and steps can each provide [settings](#settings), `status?(ctx: Context<S>): string` for the status panel and `pages?(ctx: Context<S>): Page[] | Promise<Page[]>` for Task View. An inspection page presents additional task information independently of phase deliverables. For example, [Implementation](../src/bundled/full/v1/steps/implementation.ts) supplies a page for [Deviation History](../src/bundled/full/v1/artifacts/deviation-history.ts).

```ts
interface Page {
  label: string;
  description: string;
  content?: string | object;
  render?(theme: Theme): Component;
}
```

`Theme` and `Component` are Pi's theme and TUI component types. Pages can be requested while browsing a task without joining it, so read the data the page needs in the inspection path.

## Phases

[Phase contract](../src/engine/contributors.ts) · [Planning, Implementation and Foreman Review](../src/bundled/full/v1/phases/coding.ts)

Extend `Phase<S>` and provide a `name`. Declare shared `artifacts` and `usage` here when they apply across several steps. A phase can supply three registered [prompts](#prompts): `entryMessage` announces the phase, `guidance` instructs its steps and `repeatPrompt` describes what to do when revisiting it. Foreman supplies default repeat instructions if you omit them.

### PhaseEnd and PhaseResult

After the final step in a phase, Foreman calls the optional `end` hook. It receives the exposed artifacts first declared in that phase and the aggregate result of their `complete()` checks. The package decides what that result means for advancement.

```ts
interface PhaseEnd {
  artifacts: Deliverable[];
  complete: boolean;
  answer?: string;
}

type PhaseResult = "advance" | "repeat" | "complete" | Interaction | void;

// Optional method on Phase<S>
end?(ctx: PhaseContext<S>, phase: PhaseEnd): PhaseResult | Promise<PhaseResult>;
```

| Result | Effect |
| --- | --- |
| `"advance"` | Start the next nonempty phase, or end the workflow if none remains. |
| `"repeat"` | Re-enter the first step of this phase with repeat guidance. |
| `"complete"` | Mark the task complete. |
| `Interaction` | Ask the owner, then call `end` again with the selected key in `phase.answer`. |
| No result | Offer **Advance** or **Repeat** if another nonempty phase follows. Otherwise end the workflow and leave the task open. |

You can also call `ctx.routeTo(id, repeat?)` to select a specific destination. For a phase whose deliverables must be ready before it can advance, a simple policy is:

```ts
end(_ctx: PhaseContext, phase: PhaseEnd): PhaseResult {
  if (phase.complete) return "advance";
  if (phase.answer === "revise") return "repeat";
  return {
    title: "Incomplete brief",
    text: "The brief is missing required information.",
    choices: { revise: "Revise brief" },
  };
}
```

## Steps

[Step contract](../src/engine/contributors.ts) · [Discussion](../src/bundled/lightweight/v1/steps/discussion.ts) · [Implementation](../src/bundled/full/v1/steps/implementation.ts)

A `Step<S>` requires a `name`, a `description` for the workflow editor and two lifecycle methods. `enter` starts an occurrence. `resume` picks up an already entered step when participation resumes. Use stored progress to decide what remains to be done.

```ts
abstract enter(ctx: StepContext<S>): void | Promise<void>;
abstract resume(ctx: StepContext<S>): void | Promise<void>;
advance?(ctx: ToolContext<S>): Reply | Promise<Reply>;
decision?(ctx: Context<S>): Interaction | undefined;
```

On entry, Foreman calls `observe(ctx, "entry")` before `enter`. On resumption it calls `observe(ctx, "refresh")` before `resume`. Returning from either lifecycle method leaves the task at its current position unless your code requested a transition.

### Step guidance and repeat guidance

A step can declare two optional [registered prompts](#prompts). `guidance` applies on ordinary and repeat entries. `repeatPrompt` adds instructions only when `ctx.repeating` is true, for example after `ctx.routeTo!("research@1/discuss", true)`. Unlike a phase, a step has no default repeat prompt.

```ts
readonly guidance = new TextPrompt("Agree on the research question with the owner.")
  .register({ key: "research.discuss.guidance", name: "Question Guidance", group: "Research" });

readonly repeatPrompt = new TextPrompt("Start with the existing question and identify what needs to change.")
  .register({ key: "research.discuss.repeat", name: "Question Repeat Instructions", group: "Research" });
```

Foreman delivers these as conversation guidance. They do not start a model run, change what `enter` or `resume` does, or modify assignments passed to `send()`.

### Contributing to phases and steps

A review step can give another package's Implementation step access to its report and tell the model how to use it. The receiving package need not know about the review step. Declare `readonly contributions` on the **contributing step**. Its optional `phases` and `steps` maps are keyed by **registration ID**, not by routing ID or occurrence UUID. Full uses `full@1/implementation` for both a phase and a step; the two maps address them independently.

For example, suppose your review step already [declares](#phase-and-step-declarations) an artifact named `quality-report`. Import `TextPrompt` and `type StepContributions` from `@m4riok/pi-foreman` and add this field to that step:

```ts
readonly contributions = {
  phases: {
    "full@1/implementation": {
      repeatPrompt: new TextPrompt("Revisit the quality findings agreed upon with the owner.")
        .register({ key: "quality.full.phase.repeat", name: "Implementation Phase Repeat", group: "Full" }),
    },
  },
  steps: {
    "full@1/implementation": {
      guidance: new TextPrompt("Consult the quality report when available.")
        .register({ key: "quality.full.guidance", name: "Implementation Guidance", group: "Full" }),
      repeatPrompt: new TextPrompt("Check the revised implementation against the agreed findings.")
        .register({ key: "quality.full.repeat", name: "Implementation Repeat", group: "Full" }),
      usage: { "quality-report": { scopes: ["READ"] } },
    },
    "lightweight@1/implementation": {
      guidance: new TextPrompt("Consult the quality report when available.")
        .register({ key: "quality.lightweight.guidance", name: "Implementation Guidance", group: "Lightweight" }),
      usage: { "quality-report": { scopes: ["READ"] } },
    },
  },
} satisfies StepContributions;
```

Foreman resolves contributions from the steps in the composed workflow. Installing the contributor's package alone has no effect on other workflows. The contributor can come **after** its targets. Each contributing registration supplies its declarations once, in workflow order, and every matching occurrence receives them. A missing target is silently ignored. In a Lightweight-only workflow, only the Lightweight entry above applies.

Each map entry is a `TargetContribution` with three optional fields:

| Field | Effect |
| --- | --- |
| `guidance?: Prompt` | Append instructions after the target's ordinary guidance. |
| `repeatPrompt?: Prompt` | Append instructions after the target's repeat guidance in repeat mode. This works even if the step has no repeat prompt of its own. |
| `usage?: Usage` | Grant access through `ctx.artifacts` and expose the artifact's enabled tools in the specified scopes. This does not declare or replace the artifact. |

Foreman assembles phase guidance, phase repeat guidance, step guidance and step repeat guidance in that order, omitting repeat sections outside repeat mode. Each section includes its contributions even when the target supplies no text. The [isolated conversation options](#conversations) `phase_guidance` and `step_guidance` apply to the corresponding contributions too.

At each target, contributed scopes for the same artifact add to existing scopes. As with ordinary [artifact usage](#retrieving-artifacts-across-packages), a step's own usage entry replaces the inherited phase entry for that ID before step contributions are added. Tool availability still applies.

Register contributed prompts in the contributing package. Users edit them under that package in **Prompts**, not under the target package. For an existing installation, enroll new keys through a [package upgrade](#installation-and-releases); reloading code alone does not enroll them.

### Who decides when to advance?

- **Your code:** Call `ctx.complete()` once your checks pass. With the default `advancement = "automatic"`, Foreman proceeds to the next step or phase boundary. Set `readonly advancement = "manual"` to require the owner's **Advance** after completion.
- **The model requests it:** Implement `advance` to expose `foreman_advance`. Return a message explaining what remains, or call `ctx.complete()` when the request passes your checks. See [Files](../src/bundled/full/v1/steps/files.ts).
- **The owner decides:** Add an [OwnerAction](#owner-actions) to `actions`. The action can check the work, complete the step or send the task back for revision. See [Proposal Review](../src/bundled/full/v1/steps/proposal-review.ts).

For example, a step consuming a source list can require at least one entry before the model can advance:

```ts
readonly usage = { sources: { scopes: ["READ"] } } as const;

async advance(ctx: ToolContext) {
  const sources: { read(): Promise<void>; content: string[] } = ctx.artifacts.get("sources");
  await sources.read();
  if (!sources.content.length) return "Record at least one source first.";
  ctx.complete();
}
```

### Routing

`routingId` makes an occurrence a destination. `routes = true` gives a step the ability to initiate a jump. These are independent. In a step that can send the task back to the discussion, declare `readonly routes = true` and call `ctx.routeTo!("research@1/discuss", true)`. The destination step must declare `readonly routingId = "research@1/discuss"` and have an occurrence with that routing ID in the workflow. The second argument requests repeat behavior.

A route is resolved when called. If the workflow lacks that destination, Foreman reports a missing routing destination. Document required destinations for people composing workflows with your steps. See [Review Assessment](../src/bundled/full/v1/steps/review-assessment.ts).

### Observation and tool selection

```ts
type Observation = "entry" | "tick" | "refresh" | ToolCall;
interface ToolCall { name: string; input: Record<string, unknown> }

observe?(ctx: Context<S>, event: Observation): void | Promise<void>;
intervalMs?(ctx: Context<S>): number | undefined;
selection?(ctx: Context<S>, original: string[], call?: ToolCall): string[] | undefined;
deny?(ctx: Context<S>, call: ToolCall): string | undefined;
workerTools?(ctx: Context<S>): string[] | undefined;
```

Use `observe` to refresh artifact data, update tool availability or inspect changes. `intervalMs` supplies the interval for periodic `"tick"` observations in milliseconds. A tool observation includes the tool name and input. For access to the step's live conversations, type the first parameter as `ObservationContext<S>` (see [Inspecting and steering conversations](#inspecting-and-steering-conversations)). Existing observers typed with `Context<S>` continue to work.

`selection` chooses ordinary Pi tools from the session's original selection and other available tools. Return `undefined` for unrestricted selection or an array of names for an explicit list. Foreman applies [workflow overrides](#models-and-tools) separately. `deny` returns a reason to block a particular call. `workerTools` supplies the tool ceiling for delegated workers; when the method is absent Foreman uses the step's selection policy. The bundled [Implementation monitor](../src/bundled/lightweight/v1/steps/implementation.ts) combines these hooks to investigate unexpected changes.

## Execution contexts

[Context contracts](../src/engine/contracts.ts) · [Context construction](../src/engine/context.ts)

The context passed to a method determines what it can do. `S` is your package's state type and defaults to `unknown`.

| Context | Capabilities | Typical caller |
| --- | --- | --- |
| `Context<S>` | Task, state, settings, artifacts, session information, prompts and logging | Observation, status, pages, availability checks |
| `ObservationContext<S>` | `Context` plus the current step's `conversations` for inspection and steering | `Step.observe` |
| `InitializationContext<S>` | `Context` plus `Conversations` | `Initializer.run` |
| `PhaseContext<S>` | `Context` plus `routeTo` | `Phase.end` |
| `ToolContext<S>` | `Context` plus transition and interaction methods | Model tools, artifact tools, `Step.advance` |
| `StepContext<S>` | `ToolContext` plus `Conversations` | `enter`, `resume`, owner actions |

### Context and TaskInfo

```ts
interface TaskInfo {
  id: string;
  title: string;
  description: string;
  workflow: string;
  type: string;
  position: string[];
}
```

| Member | Meaning |
| --- | --- |
| `task: Readonly<TaskInfo>` | The task, its workflow and task type IDs, and current position. |
| `phase?: string`, `step?: string` | Registration IDs for the current phase and step. `task.position` uses the occurrence ID instead of the step registration ID. |
| `repeating: boolean` | Whether the current work is being revisited in repeat mode. |
| `state: S` | The current contributor's package state for this task. Mutate its fields rather than replacing the context property. |
| `artifacts: ArtifactAccess` | Artifacts available through the effective usage declarations. |
| `cwd: string`, `tree?: string` | Session working directory and Git working tree root, when present. |
| `activeTools: readonly string[]` | Active tool names supplied by the session. |
| `toolSource(name: string): string \| undefined` | Source of a registered tool, when available. |
| `settings`, `phaseSettings`, `typeSettings` | Effective values for this contributor, its phase and the task type. |
| `userMessages(): Iterable<string>` | Owner messages available from the session. |
| `hasAssistantQuote(quote: string): boolean` | Whether the quote occurs within one assistant reply on the current branch, ignoring whitespace differences. |
| `render(prompt: Prompt): string` | Render registered instructions, the user's override if present and dynamic content. |
| `logging.general`, `logging.task` | General and task-bound [loggers](#logging). |

When Foreman sends step guidance to the foreground conversation, it includes the task title, `Task ID: <uuid>` and description. The model can use that ID with `foreman_inspect_task` to discover exposed artifacts. In package code, use `ctx.task.id` directly.

For example, `ctx.task.position` is `[phaseId, occurrenceId]` during a step, `[phaseId]` at a phase boundary and `[]` outside the workflow. Two uses of the same step have different occurrence IDs.

### ToolContext and StepContext

```ts
complete(): void;
repeat(): void;
wait(): void;
completeTask(): void;
interact(request: Interaction): void;
routeTo?(id: string, repeat?: boolean): void;
```

Foreman applies the requested transition when the method returns. `complete()` finishes the current step. `repeat()` re-enters the current occurrence, preserving the existing repeat flag. `wait()` explicitly hands advancement to the owner. `completeTask()` marks the entire task complete. `routeTo` is available to steps that enable [routing](#routing).

### Interaction

```ts
interface Interaction {
  title: string;
  text: string;
  choices: Record<string, string>;
}
```

`choices` maps stable keys to button labels. Initializers and phase-end hooks receive the selected key as an answer. For a step, use action IDs as keys: selecting a button runs the matching owner action. Call `ctx.interact(request)` to present a decision or implement `decision(ctx)` to derive a pending decision from state.

## Conversations

[Conversation contracts](../src/engine/contracts.ts) · [Free Review](../src/bundled/full/v1/steps/free-review.ts) · [Targeted Review](../src/bundled/full/v1/steps/targeted-review.ts)

```ts
interface ConversationOptions {
  name?: string;
}

interface Conversations {
  free(options?: ConversationOptions): void;
  controlled(options?: ConversationOptions): ControlledConversation;
  isolated(options?: IsolatedOptions): IsolatedConversation;
}

interface ConversationView {
  readonly messages: Readonly<SessionProjection["messages"]>;
  steer(prompt: Prompt): Promise<void>;
}

interface ControlledConversation extends Partial<ConversationView> {
  send(prompt: Prompt): Promise<ConversationResult>;
}

interface IsolatedConversation extends ControlledConversation {
  dispose(): Promise<void>;
}

interface IsolatedOptions extends ConversationOptions {
  phase_guidance?: boolean;
  step_guidance?: boolean;
  tools?: string[];
}

interface ConversationResult {
  turns: Pick<TurnEndEvent, "message" | "toolResults">[];
  reply: AssistantMessage | undefined;
}
```

- `ctx.free()` leaves the next message to the owner. It doesn't start a model call.
- `ctx.controlled()` uses the existing Pi conversation. For example, `await ctx.controlled().send(this.assignment)` starts work with a registered prompt and the current chat history.
- `ctx.isolated()` creates a separate conversation. Reuse it for follow-up questions that need the same history, or create a fresh one for each independent assignment. The foreground chat can continue while an isolated reviewer works.

Phase and step guidance default to enabled. Use `phase_guidance: false` or `step_guidance: false` to omit the corresponding guidance from an isolated conversation. `tools` selects the tools to register there. If omitted, Foreman uses active ordinary tools and the declared Foreman tools for the position. A registered tool's current availability still applies.

For example, to ask a reviewer to read a brief without inheriting the foreground step's instructions:

```ts
private readonly assignment = new TextPrompt(
  "Read the brief in BRIEF.md and identify unanswered questions."
).register({ key: "research.review", name: "Review Brief", group: "Review" });

async enter(ctx: StepContext) {
  const reviewer = ctx.isolated({ tools: ["read"], step_guidance: false });
  try {
    const result = await reviewer.send(this.assignment);
    ctx.logging.task.log(`Review took ${result.turns.length} turns`);
  } finally {
    await reviewer.dispose();
  }
  ctx.free();
}
```

`send` resolves when Pi's run settles. Inspect the returned turns, the optional final assistant reply or the artifacts your tools updated to decide what happens next. Foreman leaves follow-up assignments and completion to your step. Model tools receive `ToolContext` because the current tool must return before Pi can settle the run.

### Inspecting and steering conversations

Give a conversation a name when you want to address it from `observe`. `ctx.free({ name: "chat" })` and `ctx.controlled({ name: "chat" })` both refer to the current foreground session. `ctx.isolated({ name: "review" })` creates a separate session. Omit `name` to use Pi's native session ID as the key. Iterate `Object.values(ctx.conversations)` to inspect named and unnamed conversations together.

The observer gets a `Readonly<Record<string, ConversationView>>` for the current step. Each view exposes `messages` and `steer`, not `send` or `dispose`. Check for the key when observing before the conversation is created (including `"entry"`). Disposing an isolated conversation removes it from the collection. The next step starts with a new collection.

For example, a step can run a reviewer and use a periodic check to pass along new information. `newFindings` below is the package's own analysis of Pi messages, not an engine hook.

```ts
private readonly warning = new TextPrompt("Consider these new findings before finishing the review.")
  .register({ key: "research.warning", name: "New Findings", group: "Review" });

intervalMs() { return 5000; }

async observe(ctx: ObservationContext, event: Observation) {
  if (event !== "tick") return;
  const reviewer = ctx.conversations["review"];
  if (!reviewer) return;
  const findings = this.newFindings(reviewer.messages);
  if (!findings.length) return;
  this.warning.dynamic = JSON.stringify(findings);
  await reviewer.steer(this.warning);
}
```

Read `messages` each time you want Pi's current conversation history, including user and assistant messages, tool calls and results, and custom messages such as guidance and assignments. It is not a stream of partially generated tokens. A tick runs once per interval, not once per conversation. Your code chooses which conversations to inspect and steer.

`steer` submits a [registered prompt](#prompts) to that conversation without waiting for the run to settle. Pi delivers feedback after the current turn's tool calls and before the next model request. If idle, Pi adds the message to history without starting a run. Feedback is an extension message, not an owner message.

Handles returned by `controlled()` and `isolated()` also supply `messages` and `steer`. Their TypeScript interfaces keep these two members optional so existing implementations such as test doubles still compile. On a Foreman-created handle you can use `await reviewer.steer!(this.warning)`. Observer views require both members.

## Artifacts

[Artifact contracts](../src/engine/artifact.ts) · [Scratchpad](../src/bundled/lightweight/v1/artifacts/scratchpad.ts) · [Implementation Plan](../src/bundled/full/v1/artifacts/plan.ts)

An artifact is a task-bound object that owns its data and the operations on it. For example, one phase can produce a list of sources, another step can evaluate them and Task View can display them. Agree on the artifact ID, content and public methods when sharing an artifact across packages.

### Phase and step declarations

You can attach an artifact declaration to a phase or to an individual step. Put it on a phase when every workflow using that phase should have the artifact. Put it on a step when the artifact should come with that step, including when someone adds the step to a workflow from another package.

For example, Lightweight's [Planning phase](../src/bundled/lightweight/v1/phases/coding.ts) declares the Questionnaire and Scratchpad:

```ts
readonly artifacts = { scratchpad: Scratchpad, questionnaire: Questionnaire };
```

Its [Implementation Plan step](../src/bundled/lightweight/v1/steps/implementation-plan.ts) declares the plan:

```ts
readonly artifacts = { plan: ImplementationPlan };
```

The declaration determines which implementation the task uses and which phase counts the artifact among its deliverables. The artifact belongs to the task, so other steps can keep using it after the declaring step or phase ends. Declare `usage` wherever you need access.

### Artifact identity and resolution

The key in `artifacts` is the ID other contributions use to retrieve the artifact. In `{ plan: ImplementationPlan }`, the ID is `"plan"`, not the class name, display label or package ID.

**The first declaration of an ID in workflow order wins for the entire task.** When Foreman creates a task, it inspects the first phase's declarations, then the declarations of its steps in order, then the next phase and its steps. It includes phase declarations even when the phase has no steps. Package installation order and the order in which the model executes steps have no bearing on the result.

Foreman records the winning package, release, artifact class and declaring phase. Later declarations of the same ID are ignored. Because Foreman resolves the whole workflow before execution, a step can access an artifact declared later in the workflow, even if nobody has populated it yet.

### Retrieving artifacts across packages

To consume another package's plan, declare `usage` without declaring a new implementation. For example, a step that only needs the plan's read tools can use:

```ts
readonly usage = { plan: { scopes: ["READ"] } } as const;
```

The `ctx.artifacts` lookup uses the same ID regardless of which package supplied the implementation:

```ts
type ToolScope = "READ" | "WRITE";
type Usage = Record<string, { scopes?: readonly ToolScope[] }>;

interface ArtifactAccess {
  get<T extends object = Artifact>(name: string): T;
  find<T extends object = Artifact>(name: string): T | undefined;
}
```

Phase usage applies throughout that phase. A step's entry for the same ID replaces the phase entry for that step. `{ sources: {} }` allows both tool scopes. `{ sources: { scopes: ["READ"] } }` allows read tools only. An absent ID grants no access through `ctx.artifacts`. Scopes select model tools; they don't restrict TypeScript method calls.

`get` throws if an artifact is unavailable. Use `find` for optional dependencies. A consumer can describe the operations it needs without importing another package's class:

```ts
interface SourceList {
  read(): Promise<void>;
  readonly content: string[];
}

async function sourceCount(ctx: Context) {
  const sources: SourceList = ctx.artifacts.get("sources");
  await sources.read();
  return sources.content.length;
}
```

### Replacing and extending an existing artifact

Suppose you want to add risk assessments to Lightweight's implementation plan. You can supply a compatible plan implementation from your own package and keep Lightweight's existing drafting, approval and implementation steps. The original package stays unchanged.

In your package, implement an `ExtendedPlan` artifact and declare it on a step that appears **before** Lightweight's Implementation Plan step. For example, a **Define Risk Criteria** step could let the owner establish which risks to assess. These fields on that step select your implementation and give the step access to it:

```ts
readonly artifacts = { plan: ExtendedPlan };
readonly usage = { plan: {} };
```

Add your steps to a copy of the Lightweight workflow in this order:

```text
Planning
├── …
├── Proposal Review
├── Define Risk Criteria    ← Your step declares plan: ExtendedPlan
├── Implementation Plan     ← Lightweight's declaration of plan is ignored
├── Assess Risks            ← Your step uses the extended plan
└── Deliverables Review     ← Lightweight checks the same plan
Implementation
└── Implementation          ← Lightweight records progress on the same plan
```

Lightweight's existing steps still retrieve the plan as written:

```ts
const plan: ImplementationPlan = ctx.artifacts.get("plan");
```

They receive your `ExtendedPlan` instance. The TypeScript annotation describes what the caller expects. It doesn't select an implementation or convert the object. Your artifact can implement the contract independently, without inheriting from Lightweight's class.

**Your implementation takes over the whole artifact.** Foreman doesn't merge the two classes or their tool maps. Preserve the data, methods and model tools the workflow uses. For example, [Deliverables Review](../src/bundled/lightweight/v1/steps/deliverables-review.ts) calls `plan.issues()`, [Implementation](../src/bundled/lightweight/v1/steps/implementation.ts) calls `plan.incomplete()` and enables the `progress` tool, and the Implementation phase reads `plan.progressLabel`. Use the [bundled plan implementation](../src/bundled/lightweight/v1/artifacts/plan.ts) to check the full contract. Your package also owns storage, rendering and deletion for the replacement.

### Complementing an existing workflow

The **Assess Risks** step can now use methods that only your extended plan provides. For example, suppose `unassessedSteps()` returns the IDs of plan steps that still need a risk assessment. Your step can check those IDs when the model asks to advance:

```ts
readonly usage = { plan: {} };

async advance(ctx: ToolContext) {
  const plan: ExtendedPlan = ctx.artifacts.get("plan");
  await plan.read();
  const pending = plan.unassessedSteps();
  if (pending.length) return `Assess risks for: ${pending.join(", ")}`;
  ctx.complete();
}
```

During the same participation, your steps and Lightweight's steps work with the same object. If a custom step only needs existing operations, such as reporting incomplete plan steps, it can use the bundled plan directly. In that case, declare `usage` and leave `artifacts` out.

**Where you can insert a replacement depends on where the original is declared.** The bundled `questionnaire` is declared by Planning, the first phase. Even the first step in Planning comes after that declaration. To supply your own Questionnaire, you could define a task type with your own Planning phase and import the compatible bundled steps. If the Questionnaire were declared by a step instead, an earlier step could replace it just like `plan` above.

| Bundled artifact ID | Declared by | Where an earlier step can supply a replacement |
| --- | --- | --- |
| `questionnaire`, `scratchpad` | Planning phase | No step precedes this phase in the bundled task types. |
| `prd` | Product requirements step (Full only) | Before Product requirements in Planning. |
| `plan` | Implementation Plan step | Before Implementation Plan in Planning. |
| `deviation-history` | Implementation step | In Planning or before the Implementation step in its phase. |
| `review` | Foreman Review phase | In Planning or Implementation, before the review phase begins. |

Moving a declaration to an earlier phase also moves an exposed artifact into that phase's deliverables. The step that supplies the replacement doesn't have to run first: its **position in the definition** is what matters.

### Implementing an artifact

`ArtifactClass` describes the constructor and static tool factory. Foreman supplies the `ArtifactRuntime` and creates one instance of each artifact for the current participation. Independent inspection and deletion can construct new instances.

```ts
type ArtifactTools = Readonly<Record<string, ArtifactTool>>;

interface ArtifactRuntime {
  id: string;
  task: string;
  artifacts: ArtifactAccess;
  tools: ArtifactTools;
  query<T extends unknown[]>(sql: string, params?: Record<string, unknown>): Promise<T>;
}

interface ArtifactClass {
  new(runtime: ArtifactRuntime): Deliverable | (Artifact & { readonly exposed: false });
  tools(): ArtifactTools;
}
```

Extend `Artifact` and implement `read(): Promise<void>`, `delete(): Promise<void>` and `content: string | object | undefined`. The base constructor exposes `id` and `tools`, plus protected `task` (the task ID), `artifacts` and `query`. `query` executes SurrealQL in the declaring package's database and returns the statement results. Your artifact implements its own writes.

An exposed artifact is a `Deliverable`. It also supplies `label`, `description`, `render(theme: Theme): Component` and `complete(): boolean | Promise<boolean>`. Foreman uses the renderer in Task View and checks completeness when a phase-end hook requests the phase's results. For an internal artifact, set `override readonly exposed = false`. It stays out of Task View's artifact list and phase deliverables, but can provide data to an inspection page.

Here's an internal artifact for remembering which sources have been checked. The package schema must create the `checks` table. The record key includes both the task ID and the artifact ID.

```ts
import { Artifact } from "@m4riok/pi-foreman";

class SourceChecks extends Artifact {
  override readonly exposed = false;
  content: string[] = [];

  async read() {
    const [ids] = await this.query<[string[] | undefined]>(
      "SELECT VALUE ids FROM ONLY type::record('checks', [$task, $name]);",
      { task: this.task, name: this.id }
    );
    this.content = ids ?? [];
  }

  async save(ids: string[]) {
    await this.query("UPSERT type::record('checks', [$task, $name]) SET ids = $ids;",
      { task: this.task, name: this.id, ids });
    this.content = ids;
  }

  async delete() {
    await this.query("DELETE type::record('checks', [$task, $name]);",
      { task: this.task, name: this.id });
  }
}
```

Implement `delete` so it works without a preceding `read`. Foreman invokes it for both exposed and internal artifacts during task cleanup. See [Deviation History](../src/bundled/full/v1/artifacts/deviation-history.ts) for an internal artifact with a model tool and an inspection page.

### Storage ownership and uninstallation

The package that wins the [artifact declaration](#artifact-identity-and-resolution) owns the artifact's storage. Foreman runs `this.query(...)` against that package's database regardless of which step calls the artifact's methods. Declaring `usage` gives a consumer access to the same instance, not a copy in the consumer's database.

In the `ExtendedPlan` example, your package stores the plan even when Lightweight's own tools or steps use it. Which package the user uninstalls determines what happens:

| Package removed | Effect on an existing task |
| --- | --- |
| Your package, which supplies `ExtendedPlan` | The Lightweight task survives. Foreman removes your steps, deactivates the affected workflow and drops your database, including the saved plan. The task retains its original artifact reference. Foreman doesn't rebind it to Lightweight's `ImplementationPlan`. |
| Lightweight, which supplies the task type | Foreman deletes the task and invokes `delete()` on its artifacts, including your `ExtendedPlan`. Your implementation must remove that task's plan from your database while preserving plans belonging to other tasks. |

The same dependency applies when your step consumes another package's artifact. If that package is uninstalled, `ctx.artifacts.get("plan")` throws and `ctx.artifacts.find("plan")` returns `undefined` for the unavailable implementation. Document which artifacts your steps require so workflow authors know which packages must remain installed. Reinstalling a package doesn't recover deleted records.

### Tool availability

Override `static tools(): ArtifactTools` to return a map of local operation names to `ArtifactTool` instances. For `sources` and `add`, the model sees `foreman_sources_add`. Use the local name with `enabled(name)`, `enableTool(name)` and `disableTool(name)`. You can also call `enableReadTools()`, `disableReadTools()`, `enableWriteTools()`, `disableWriteTools()` and `resetTools()`.

Foreman resets these switches on transitions. For example, [Implementation](../src/bundled/full/v1/steps/implementation.ts) disables plan write tools, then enables only `progress` so the model can update progress without editing the plan.

## Tools and owner actions

[Command contracts](../src/engine/commands.ts) · [Files and its model tool](../src/bundled/full/v1/steps/files.ts) · [Deliverables Review actions](../src/bundled/full/v1/steps/deliverables-review.ts)

### ModelTool and ArtifactTool

Model tools are operations the model can request. Use a TypeBox schema for `parameters` and a registered prompt for the description. `Static<Schema>` is the input type inferred from the schema. `Reply` is `string | void`.

```ts
abstract class ModelTool<S = unknown, Schema extends TSchema = TSchema> {
  abstract readonly description: Prompt;
  abstract readonly parameters: Schema;
  readonly agentOnly: boolean = false;
  available(_ctx: Context<S>): boolean { return true; }
  abstract run(ctx: ToolContext<S>, input: Static<Schema>): Reply | Promise<Reply>;
}

abstract class ArtifactTool<Schema extends TSchema = TSchema>
  extends ModelTool<unknown, Schema> {
  abstract readonly scope: ToolScope;
}
```

The keys of `Step.tools` are the actual tool names. For an artifact, Foreman prefixes the keys returned by the class's `tools()` method. `available(ctx)` can limit either kind of tool based on current state. Set `override readonly agentOnly = true` for a tool intended only for isolated conversations.

For example, this tool reads the task description from the research example. Add `readonly tools = { research_read_question: new ReadQuestion() }` to `DiscussQuestion`.

```ts
import { ModelTool, TextPrompt, type ToolContext } from "@m4riok/pi-foreman";
import { Type } from "typebox";

const parameters = Type.Object({});

class ReadQuestion extends ModelTool<unknown, typeof parameters> {
  readonly parameters = parameters;
  readonly description = new TextPrompt("Read the owner's research question.")
    .register({ key: "research.read", name: "Read Question", group: "Brief" });

  run(ctx: ToolContext) { return ctx.task.description; }
}
```

### Owner actions

An `OwnerAction` appears in the command palette with its `label`. Its key in `Step.actions` or `TaskType.after` is the action ID. Use `available` to decide when to offer it, `panelOnly` to reserve it for a decision dialog and `announceMessage` to display a returned message in chat. Both flags default to `false`.

```ts
abstract class OwnerAction<S = unknown> {
  abstract readonly label: string;
  readonly panelOnly: boolean = false;
  readonly announceMessage: boolean = false;
  available(_ctx: Context<S>): boolean { return true; }
  abstract run(ctx: StepContext<S>, input: Record<string, unknown>): Reply | Promise<Reply>;
}
```

See `AcceptQuestion` in the [complete package](#a-complete-package). The action returns a message when the check fails and explicitly completes the step when it passes. A return value alone doesn't advance the workflow.

## Prompts

[Prompt and TextPrompt](../src/engine/prompts.ts) · [Dynamic review assignments](../src/bundled/full/v1/steps/targeted-review.ts)

`TextPrompt` is a `Prompt` with static instructions supplied to the constructor. Register it while the package loads or while Foreman constructs a contribution or its tools. For example, declare this field on a step:

```ts
private readonly followUp = new TextPrompt("Review the following source IDs.")
  .register({ key: "research.follow-up", name: "Review Sources", group: "Evidence" });
```

| API | Purpose |
| --- | --- |
| `new TextPrompt(instructions: string)` | Supply the default instructions. You can also extend `Prompt` and set `static` before registration. |
| `register({ key, name, group }): this` | Enroll the prompt. All three fields and the static text must be nonblank strings. |
| `Prompt.address(prompt)` | Read the registered `scope`, `key`, `name` and `group`. |
| `static: string` | Instructions the user can override in **Prompts**. |
| `dynamic: string` | Content supplied at runtime, such as pending source IDs. |
| `ctx.render(prompt)` | Return the override or static default, followed by a blank line and dynamic content when present. |

Keep the key unique across packages and stable across releases. Matching keys retain the user's override. Without an override, each release uses its own default. Install or upgrade the package to enroll new prompt keys.

Set dynamic content before sending a registered prompt. For example, inside a step method with a `pending` list:

```ts
this.followUp.dynamic = JSON.stringify(pending);
await ctx.controlled().send(this.followUp);
```

### Standalone tests with PromptScope

Use `PromptScope` to construct steps with real registered prompts in tests without starting Pi. For example, to test the [Prototype Check step](../README.md#write-the-step) from a test file in your package root:

```ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { Prompt, PromptScope } from "@m4riok/pi-foreman";
import { PrototypeCheck } from "./steps/prototype-check.ts";

test("Prototype Check registers its guidance", () => {
  const scope = new PromptScope("test");
  const step = scope.build(() => new PrototypeCheck());
  assert.equal(Prompt.address(step.guidance).key, "prototype.check");
});
```

`build<T>(construct: () => T): T` runs the callback in the scope and returns its result. You can also wrap `pkg.register(api)` if your test registration object constructs the contributors. Each scope keeps its own `entries` map and rejects duplicate keys. If a module creates prompts at import time, use `await scope.build(() => import("./index.ts"))` so registration runs inside the scope.

## Settings

[Setting types](../src/engine/contracts.ts) · [Discussion tools](../src/bundled/lightweight/v1/steps/discussion.ts) · [Git monitoring settings](../src/bundled/full/v1/steps/implementation.ts)

Declare `settings` on a task type, phase or step. Foreman groups those settings by package in **Package Settings**. Each declaration needs a nonblank display name and description. Foreman identifies the setting by the contributor's scope and local key, so two contributors can use the same display name.

```ts
type SettingValue = boolean | number | string | string[];
type Setting = { name: string; description: string } & (
  | { initial: boolean | number }
  | { initial: string[]; tools: true }
);
```

For example, a step can let the owner choose how many sources to require and which ordinary tools to expose:

```ts
readonly settings: Record<string, Setting> = {
  minimum: {
    name: "Minimum Sources",
    description: "How many sources the brief must cite.",
    initial: 2,
  },
  researchTools: {
    name: "Research Tools",
    description: "Tools available while gathering sources.",
    initial: ["read", "grep", "find"],
    tools: true,
  },
};

selection(ctx: Context) {
  return ctx.settings.researchTools as string[];
}
```

Read `ctx.settings.minimum` in your advancement check. Each settings map is a `Readonly<Record<string, SettingValue>>` containing the override or the declared initial value. Use `ctx.phaseSettings` and `ctx.typeSettings` for the enclosing phase and task type. The supported editors are a boolean choice, a number and a tool list.

## Logging

[Logger contract](../src/engine/contracts.ts) · [Bundled logging example](../src/bundled/full/v1/steps/discussion.ts) · [Storage and rotation](../README.md#storage-and-logs)

```ts
interface Logger {
  log(message: string): void;
  isDebugOn(): boolean;
}
```

`ctx.logging.general` writes to `general.log`. `ctx.logging.task` writes to the shared `task.log` with the current task ID. Foreman adds a UTC timestamp. Include the step or operation name in your message when useful.

```ts
ctx.logging.general.log("Loading the source catalog");
ctx.logging.task.log("Entering source review");
if (ctx.logging.task.isDebugOn()) {
  ctx.logging.task.log(`Reviewing occurrence ${ctx.task.position[1]}`);
}
```

Each logger has its own level. `OFF` suppresses writes. `NORMAL` and `DEBUG` both write `log` messages. Only `DEBUG` makes `isDebugOn()` return true.

## Workflow definitions

[Workflow](../src/engine/workflow.ts) · [Entry types](../src/engine/contracts.ts) · [Lightweight template](../src/bundled/lightweight/v1/index.ts)

### WorkflowTemplate

Call `api.workflow(template)` during registration. The template supplies the workflow ID, name, task type ID, optional default model and one array of step IDs per phase. The type determines the phase order. For example, for a research type with two phases, Brief and Evidence:

```ts
api.workflow({
  id: "research@1/report",
  name: "Research Report",
  type: "research@1/reporting",
  steps: [
    ["research@1/discuss"],
    ["research@1/collect", "research@1/check", "research@1/check"],
  ],
});
```

Here the same check runs twice. Each occurrence gets its own ID, position and configuration. An empty array leaves that phase empty. Foreman skips empty phases when finding the next step. A workflow needs at least one step to be activated.

### Workflow, PhaseEntry and StepEntry

`Workflow` is the expanded definition. Its constructor accepts `{ id, name, type, phases, model?, tools? }`. The `id`, `name` and `type` fields are strings. `phases` contains the ordered entries:

```ts
interface PhaseEntry {
  phase: string;
  steps: StepEntry[];
  model?: ModelChoice;
  tools?: string[];
}

interface StepEntry {
  id: string;
  step: string;
  routingId?: string;
  model?: ModelChoice;
  toolOverrides?: Record<string, boolean>;
}
```

`StepEntry.step` identifies the registered class. `StepEntry.id` identifies this use of the class. The first occurrence of a step with a declared `routingId` receives it during composition. Repeating the same step doesn't give later occurrences the same routing ID. Copying a workflow preserves the existing occurrence and routing IDs.

| Workflow method | Result |
| --- | --- |
| `draft()` | Deep copy with the same workflow ID. |
| `copy(name)` | Deep copy with a new workflow ID and name. |
| `getPhase(id)`, `getStep(id)` | Look up a phase by phase ID or a step entry by occurrence ID. |
| `current(position)` | Step entry at the supplied position, if present. |
| `nextPhase(after?)`, `start(after?)` | Next nonempty phase or its starting position. Omit `after` to begin at the start. |
| `successor(position)` | Next occurrence within the same phase, if any. |
| `route(id)` | Position of the matching routing ID. Throws if the destination is missing. |

Foreman uses `Workflow.compose`, `occurrence`, `issues`, `activationIssues`, `requireActivation` and `removePackageSteps` with its internal catalog. Package authors use `Registration.workflow` to supply a template; they don't need to construct a catalog.

### Models and tools

```ts
interface ModelChoice {
  provider: string;
  id: string;
  thinking: ReturnType<ExtensionAPI["getThinkingLevel"]>;
}
```

`ExtensionAPI` is Pi's extension API. Foreman selects a model and thinking level together, in this order: occurrence, phase, workflow, then the active Pi selection. An isolated conversation can use the configured pair independently of the foreground chat.

Workflow and phase `tools` add ordinary tools throughout their scope. An occurrence's `toolOverrides` maps names to enabled or disabled states relative to the step's selection. Inherited additions take precedence. For example, if the phase adds `grep`, an occurrence can't remove it with `{ grep: false }`. Artifact tools are controlled separately through [usage](#retrieving-artifacts-across-packages) and [availability](#tool-availability).

[Back to the README](../README.md) · [Public exports](../src/api.ts)
