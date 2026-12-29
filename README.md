![Pi Foreman](./pi-foreman.png)

<div align="center">

# 👷 Pi Foreman

**A workflow engine for Pi that lets you build custom workflows with rules enforced by code, not prompts.**

</div>

---

## What is Pi Foreman?

Pi Foreman is a pluggable, composable workflow engine for the [Pi coding agent](https://pi.dev/) designed to help you keep the model within the scope of the work you requested and verify its work through deterministic checks written in code.

A workflow can guide the model as it works, check whether the work is complete and meets your standards, give you visibility into what the model is building, or do all three. What makes those checks repeatable is that the rules are written in TypeScript. You don’t have to rely on the model to remember a rule, interpret it the same way every time and decide for itself whether it has complied.

Foreman loads installable packages that provide workflows and the building blocks you can use to compose your own. A workflow divides the work into phases, and each phase consists of individual steps. Developers define in TypeScript what happens during each step and how to verify that it’s complete.

Foreman ships with two optional packages for software development, Lightweight and Full. Neither package is installed by default. You choose which packages to install and which of their workflows to activate. Both packages organize the work into three phases: planning, implementation and review. The packages define that process, not Foreman. A package for research, for instance, could organize the work around gathering sources, evaluating evidence and writing a report.

Suppose you’re designing a workflow that splits implementation into two steps: building a prototype and developing the production version. You decide how much of the process to automate. The first step could run a set of tests against the prototype and advance automatically when they pass. If you want to try the prototype yourself first, you can make your approval a requirement as well.

What if the prototype passes every test but trying it reveals a flaw in the design? The workflow can give you the option to return to planning, revise the design and repeat the prototyping step before proceeding.

You can compose workflows directly in Pi’s terminal interface without writing TypeScript yourself. A task type is a definition supplied by a package that describes a kind of work and sets out the phases it goes through, in order. In the workflow editor, you can build several workflows for that same task type by choosing different steps from any installed package and arranging them within each phase.

Foreman provides a common API for steps to share their work through artifacts. For example, a planning step from one package might produce an implementation plan as a JSON document. An implementation step written by another developer can read that plan and record progress against it, provided both steps agree on how to identify the artifact, how the plan is structured and which operations it supports.

When you use a workflow for a specific job, Foreman creates a task. A task is an individual instance of a workflow, whether you composed it yourself or installed it as part of a package. Each task belongs to a project and has its own state, its own position in the workflow and its own set of artifacts. Two tasks can follow the same workflow while keeping their plans, progress and review findings entirely separate.

## Contents

- [What is Pi Foreman?](#what-is-pi-foreman)
- [Installation and Quick Start](#installation-and-quick-start)
- [Working with Foreman](#working-with-foreman)
- [Bundled Workflows](#bundled-workflows)
- [Composing Your Own Workflows](#composing-your-own-workflows)
- [Configuring Foreman](#configuring-foreman)
- [Package Management](#package-management)
- [Developing Foreman Packages](#developing-foreman-packages)
- [Storage and Logs](#storage-and-logs)
- [Contributing](#contributing)

## Installation and Quick Start

```sh
pi install npm:@m4riok/pi-foreman
```

### Start your first task

If you want to use one of the bundled workflows, follow the steps below to start your first task with Lightweight.

If you'd rather create your own workflow in Pi using steps from installed packages, see [Composing Your Own Workflows](#composing-your-own-workflows). To write your own steps or build a complete workflow in TypeScript, see [Developing Foreman Packages](#developing-foreman-packages).

Open Pi in the project you want to work on. You can use Pi while `Foreman: Initializing…` is visible. Wait for it to disappear before using Foreman. If the session has a selected task, Pi waits for Foreman to restore it.

1. Run `/foreman-settings`, open **Packages**, select **Lightweight** and choose **Install**. This makes its steps and workflow available in the editor.
2. Press **Esc** to return to Settings. Open **Workflows**, select **Lightweight** and press **Enter**. Switch to **Actions** with **Tab** and choose **Activate**. The workflow is now available for new tasks.
3. Close Settings. Press **F10**, choose **Create Task**, select **Lightweight** and enter a title and description.
4. The first step is **Discussion**. Describe the change in chat and work through the details with the model. When you're ready for the model to record your requirements, press **F10** and choose **Finish discussion**.

![Workflow list with Lightweight active and Full inactive](./assets/screenshots/workflows.png)

## Working with Foreman

| Command or key | What it opens |
| --- | --- |
| `/foreman` or **F10** | The command palette, including the actions available at your current step |
| **F9** | Shows or hides additional details in the task status panel |
| `/foreman-settings` | Task and workflow browsers, packages, prompts, settings, logging and CLI setup |

The status panel shows where you are in the workflow. Some steps start work automatically. Others wait for you to discuss the result, answer a question or choose an action. Open **F10** to see your options.

![Foreman status panel showing Lightweight in Implementation with one of three plan steps complete](./assets/screenshots/status-panel.png)

### Find and inspect work

Choose **Browse Tasks** in the palette or **Tasks** in Settings. Both show tasks for the current project without switching your session to another task. Use **1**, **2** and **3** to filter open, completed and abandoned tasks. Press **→** to expand related tasks and **←** to collapse them or go back.

![Project tasks grouped by status filters, with a description of the selected task](./assets/screenshots/tasks.png)

Press **Enter** on a task or choose **View Current Task** from the palette to go directly to the task you're working on. Use **Tab** to switch between **Artifacts**, **Task Management** and, when provided by the workflow, **Inspection Pages**.

![Task View showing the package catalog task and its artifacts](./assets/screenshots/task-view.png)

Select a populated artifact and press **Enter** to read it. **R** switches between formatted and raw content, **F** toggles full width for easier copying, and **Esc** returns to the list. Inspection pages show additional information supplied by the workflow, such as a history of changes outside the approved plan.

To connect two tasks, open **Task Management → Link Task** and select the related task. For example, link the catalog task to a separate task for generating release notes. Under **Manage Links**, press **Space** to mark links for removal and **Enter** to save. Removing a link leaves both tasks intact.

### Leave, resume or finish a task

- **Exit Task** leaves the task open and restores your Pi tools. Use **Resume Task** to pick it up again, including from another Pi session in the same project.
- **Abandon Task** sets work aside. **Reopen Task** in Task Management returns it to the open list without starting it in your session.
- **Mark Task Complete** becomes available when the workflow has ended. In the bundled workflows, finishing the last review and marking the task complete are separate actions.
- **Delete Task** permanently removes the task, its data and its links. It doesn't delete related tasks.

Pi remembers which task a session was working on. You can also ask the model to look up another task or read one of its exposed artifacts without resuming it, provided the current step allows the inspection tools.

## Bundled Workflows

The bundled workflows aim to bring discipline, traceability and transparency to architectural design and implementation. They address a common problem: the model presents you with one solution, then builds something different, solves a related problem instead or adds features you never asked for. By recording what you approved, monitoring file changes during implementation and reviewing the result against the approved design, both workflows make it harder for the model to stray from that design unnoticed.

Both workflows let you check what the model intends to build, why it proposes each change and which files it will touch before it starts coding. The planning steps require the model to fill out a structured **Questionnaire** that separates your requirements from open decisions, proposed architectural decisions and planned file changes. The workflow asks the model to analyze your requirements and identify open decisions: questions about what you mean or how to achieve it when fundamentally different approaches could satisfy your requirements. For example, you might require a dashboard to automatically display order status changes within five seconds. The requirement is perfectly clear, but periodic polling, server-sent events and WebSockets could all satisfy it through fundamentally different architectures. How those changes should be communicated to the dashboard is an open decision. For each requirement, the model must provide evidence of what you asked for, such as a direct quote from your messages, a passage from a document or an option you selected. It must link each architectural decision back to a requirement or open decision and identify which decisions each file change supports. These links let you trace a proposed edit back to your original request and challenge it if the model has gone beyond what you asked for. The workflow checks for missing evidence and links and blocks progress until the model supplies them.

Choose **Lightweight** if an implementation plan and a single review are enough. Choose **Full** if you also want a separate product requirements document (PRD) and a second review that examines each decision in a fresh conversation.

| | Lightweight | Full |
| --- | --- | --- |
| Planning | Questionnaire, Scratchpad and Implementation Plan | The same artifacts plus a PRD before the plan |
| Implementation | Progress by plan step and optional Git checks\* | Same checks, with the PRD available for reference |
| Automated review | Free Review, in any order | Sequential Review, then Targeted Review |
| Final discussion | Review Assessment | Review Assessment |

\* Both bundled workflows monitor the Git working tree during implementation by default. If a file changes outside the approved scope, Foreman shows an **Unauthorized edits detected** warning in the status panel and asks the model to explain the edit. The model must describe how it intends to correct the change or explain why it believes neither it nor its workers made it. Press **F9** to see the affected file and the model's response.

![Unauthorized edits warning and the model's response](./assets/screenshots/unauthorized-edits.png)

### Planning

After **Discussion**, the model records your requirements and the evidence for each one in the **Questionnaire**. It also records open decisions: questions where different answers would change what gets built. During **Scope Review**, inspect those records, correct misunderstandings in chat and tell the model which items you approve. Approving an open decision means you agree that the question needs to be addressed. It can remain unanswered during Scope Review, but every open decision must be resolved before you can advance past Proposal Review.

Choose **Finish scope review** to move on. The model proposes how to meet the requirements and declares the individual files it intends to create, modify, delete or rename. Separate examination steps check the proposed decisions and file operations and record concerns for you to discuss.

![Questionnaire showing owner evidence and the decisions that satisfy each requirement](./assets/screenshots/questionnaire.png)

In **Proposal Review**, resolve outstanding concerns and review the approvals. **Advance** checks the records and reports what's still missing. **Amend** takes you back to revise the proposal.

The model then drafts the PRD in Full and the implementation plan in both workflows. Each plan step identifies the requirements, decisions and files it covers and describes how to verify the result. Inspect the documents during **Deliverables Review**. At the end of Planning, choose whether to repeat the phase or advance to Implementation.

![Implementation Plan for the package catalog, with verification instructions for each step](./assets/screenshots/implementation-plan.png)

### Implementation

The model follows the approved plan and records progress against each step. If the design needs to change, choose **Return to Planning**. You revisit the existing records rather than starting over. Changes can invalidate affected approvals or completed plan steps without discarding unrelated work.

In a Git working tree, both packages check changes against the declared file operations during implementation and again when you choose **Advance**. If the monitor finds a deviation, the model must explain it and its intended correction, or explain why the change wasn't its work. Incomplete plan steps, missing file operations and pending responses prevent advancement when the corresponding checks apply.

### Review

Both bundled workflows review adherence to the approved scope and implementation plan rather than general code quality. Did the model build what you agreed on, follow the approved design and stay within the scope of your request?

Reviewers compare the implementation with the architectural decisions across the files involved. **Free Review** lets one reviewer group related decisions. **Sequential Review** works through them in order in one conversation. **Targeted Review** starts a separate conversation for each decision. Both packages supply all three steps, so you can change the combination in a custom workflow.

Reviews run in the background. You can ask about progress in chat, inspect the **Review Report**, or use **Pause Automation** and **Resume Automation** in the palette. The report keeps each reviewer's findings separate. During **Review Assessment**, discuss the findings and choose **Return to Planning**, **Return to Implementation** or **Advance** to finish the review.

## Composing Your Own Workflows

Suppose you want Lightweight's planning process but a second review pass. Open `/foreman-settings → Workflows`, select **Lightweight** and look at **Structure**. Select a step to see its description, where it comes from and whether it can send the task to another step.

![Lightweight workflow with Proposal Review selected and a warning about routing](./assets/screenshots/lightweight.png)

1. Under **Actions**, choose **Save as copy** and name the new workflow. Foreman saves an inactive copy and opens it for editing.
2. On **Structure**, select **Foreman Review**, press **Enter** and choose **Add step**. Select **Targeted Review** from Lightweight.
3. Highlight the new step and use **PgUp** or **PgDn** to place it between **Free Review** and **Review Assessment**. To remove a step, press **Enter** on it and choose **Remove step**.
4. Choose **Actions → Save**. Reopen the saved workflow and choose **Actions → Activate**.

To start from scratch, press **N** in the workflow list, enter a name and choose a task type. Its phases appear in order, initially empty. You can add steps from any installed package, use a step more than once and reorder steps within a phase. Foreman skips empty phases.

![New custom workflow using the Full task type with Discussion added to Planning](./assets/screenshots/custom-workflow.png)

The **Issues** tab lists structural problems. For example, you can save an empty draft, but you need at least one step to activate it. Foreman can check that the steps exist, but it can't tell whether one developer's plan contains the information another developer's implementation step expects. Check the artifact contracts and the destinations required by steps marked for routing. The outline also marks steps from other packages.

Package workflows and workflows with associated tasks require **Save as copy** for structural changes. You can still change their models and tools in place. **Deactivate** stops new tasks from using a workflow. **Delete workflow** permanently makes existing tasks read-only and is available only for custom workflows.

### Models and tools

Set workflow defaults under **Actions**. For a phase or an individual occurrence of a step, press **Enter** on it in **Structure**.

- **Model:** Choose a model and use **Tab** or **Shift+Tab** to cycle through its supported reasoning levels. The most specific selection wins: step, phase, workflow, then Pi. Clearing a selection restores the inherited pair. A background reviewer can use a different model and reasoning level from your foreground chat.
- **Tools:** Press **Space** to toggle a tool and **Enter** to apply. Workflow and phase selections add tools to all steps in their scope. A step can override its own defaults but can't turn off a tool added by the workflow or phase.

## Configuring Foreman

Open `/foreman-settings` to change how Foreman and installed packages behave. Press **Esc** to return from a browser to Settings.

![Foreman Settings menu](./assets/screenshots/settings.png)

**Package Settings** lists the options supplied by each package, with descriptions and defaults. For example, select Lightweight to change **Discussion Tools**, turn **Git Deviation Monitoring** on or off, or change **Git Check Interval** in seconds. These settings belong to the package. To change tool access for just one use of a step, use the workflow editor instead.

**Prompts** lets you select Foreman or a package, expand a group and preview its instructions. Press **Enter** to edit, **Shift+Enter** for a new line, **Enter** to apply or **Esc** to cancel. You edit the instructions, not the task data supplied at runtime. Changing the wording of a prompt doesn't change the checks implemented in TypeScript.

Edited settings and prompts are marked **Custom**. Select one and choose **Reset to Default** to remove that override. **Logging** controls the [diagnostic logs](#storage-and-logs).

## Package Management

Installing the Pi extension gives you the engine. Installing a package in **Foreman Settings → Packages** makes its contributions available. Activating a workflow determines whether you can select it when creating a task. A package that supplies only steps has no workflow to activate.

### Get packages from npm or Git

The optional **Install CLI** action in `/foreman-settings` creates a launcher in `~/.pi/foreman/bin/` and adds that directory to your user PATH. Open a new terminal and make sure `node` is on PATH. You can now download packages without running Pi. Use the actual npm name or Git repository in place of these examples:

```sh
foreman install npm:some-package
foreman install git:gitlab.com/team/workflows
```

The `git:host/owner/repository` form uses HTTPS. To use SSH instead, prefix the repository's SSH clone address with `git:`. Git uses your existing SSH configuration and keys.

```sh
foreman install git:git@gitlab.com:team/workflows.git
```

Use the same source string for `foreman upgrade` and `foreman remove`.

The CLI downloads the source and installs its production dependencies. Run `/reload` in Pi, then open `/foreman-settings` → **Packages**. Foreman loads uninstalled CLI downloads the first time you open this screen and shows the current source and progress. Choose **Install** for the package you want, then activate any workflows you want to use.

Installed CLI packages, bundled packages and manual contributions still load at startup. Reopening **Packages** uses the packages already loaded until the next restart or `/reload`.

### Update a package

```sh
foreman upgrade npm:some-package
foreman upgrade git:gitlab.com/team/workflows
foreman upgrade
```

The first two commands update one source. The last updates all CLI-managed sources. For npm packages, the CLI downloads the latest release. For Git packages, it fetches the tracked upstream branch. If the commit has changed, Foreman resets the managed checkout to that commit, **discarding local edits and removing untracked and ignored files** before reinstalling dependencies. Use a separate checkout for development.

Reload Pi to pick up the changes. Code changes within the same Foreman release take effect on reload. If the author supplied a newer Foreman release, choose **Upgrade** in **Packages** to run its migrations and install it. Existing tasks use the archived implementations of the versions they were created with.

### Remove a package

**Uninstalling a package permanently deletes its database across all projects.** This includes the artifacts it stores, even for tasks that use another package's task type.

For example, suppose you use a custom Lightweight workflow with a third-party step that supplies the implementation plan. If you uninstall that third-party package, the task survives but its saved plan is lost. Reinstalling the package won't restore the plan.

Foreman also deletes every task whose task type belongs to the uninstalled package, including its history and artifacts stored by other packages. Surviving workflows lose the steps they imported from the removed package and are deactivated. Before reactivating them, check whether the remaining steps still have the artifacts they need.

Uninstalling leaves the source files in place. To delete a CLI-managed download and stop tracking it, use the matching command below. The CLI refuses to remove an installed package.

```sh
foreman remove npm:some-package
foreman remove git:gitlab.com/team/workflows
```

## Developing Foreman Packages

You don't need to design a whole workflow to contribute a step. Suppose you want to try a prototype yourself before the model proceeds. The package below adds a **Prototype Check** step that you can insert into an existing workflow. It leaves the conversation open and only finishes when you choose **Accept prototype** in the command palette.

### Set up a TypeScript package

In a new directory, run:

```sh
npm init -y
npm pkg set type=module
npm install -D typescript @types/node @m4riok/pi-foreman
npm pkg set 'peerDependencies.@m4riok/pi-foreman=*'
```

The `@m4riok/pi-foreman` development dependency gives your editor and TypeScript the API definitions. At runtime, Foreman supplies the API. Keep `@m4riok/pi-foreman` as a peer dependency with version `*`, not a production dependency or a bundled copy. Install other runtime libraries as ordinary dependencies.

### Write the step

Create `steps/prototype-check.ts`:

```ts
import { OwnerAction, Step, TextPrompt, type StepContext } from "@m4riok/pi-foreman";

class AcceptPrototype extends OwnerAction {
  readonly label = "Accept prototype";

  run(ctx: StepContext) {
    ctx.complete();
  }
}

export class PrototypeCheck extends Step {
  readonly name = "Prototype Check";
  readonly description = "Let the owner try the prototype before continuing.";
  readonly actions = { accept: new AcceptPrototype() };
  readonly guidance = new TextPrompt(
    "Discuss the prototype and help the owner try it. Wait for their decision."
  ).register({ key: "prototype.check", name: "Prototype Check", group: "Testing" });

  enter(ctx: StepContext) {
    ctx.free();
  }

  resume(ctx: StepContext) {
    ctx.free();
  }
}
```

The prompt tells the model how to help. The code determines who can finish the step. Both `enter` and `resume` leave it to you to start the conversation. Neither calls `ctx.complete()`, and the step doesn't offer the model an `advance` method. Only the owner action completes it.

### Register and try the package

Create `index.ts` at the package root:

```ts
import type { Package } from "@m4riok/pi-foreman";
import { PrototypeCheck } from "./steps/prototype-check.ts";

export default {
  id: "prototype",
  name: "Prototype Tools",
  description: "Add a hands-on prototype check to a workflow.",
  version: 1,
  register(api) {
    api.step("prototype@1/check", PrototypeCheck);
  }
} satisfies Package;
```

Check the example without generating JavaScript:

```sh
npx tsc --noEmit --strict --module NodeNext --allowImportingTsExtensions --skipLibCheck index.ts
```

Place the directory or a symlink to it under `~/.pi/foreman/contributions/`. Reload Pi and install **Prototype Tools** in **Packages**. To test it on its own, create a workflow using an installed task type, add **Prototype Check** as its only step, save and activate it. Start a task, exit and resume it, then use **F10 → Accept prototype**. You can now mark the task complete.

### Build a workflow around your steps

A package exports one `Package` from its root `index.ts`. It can register several task types, workflows and steps. Its internal `id` is independent of its npm name or Git address. See [Full's registration](./src/bundled/full/v1/index.ts) for a complete example and [the Public API Reference](./documentation/api.md) for the available classes and types.

- **Task types and phases:** Extend `TaskType` and list the phase IDs in order. Register the type with `api.type` and each `Phase` with `api.phase`. Use `api.workflow` to supply a starting arrangement of steps, with one list per phase. A type can initialize a task before its first step. A phase can implement `end` to examine deliverables, ask a question, repeat or advance.
- **Conversations:** `ctx.controlled()` uses Pi's current conversation. `ctx.isolated()` starts a separate history, useful for an independent reviewer. `await conversation.send(prompt)` waits for Pi to finish responding. Your code decides whether to send another assignment, wait for the owner or complete the step. Compare [Implementation](./src/bundled/full/v1/steps/implementation.ts) with [Targeted Review](./src/bundled/full/v1/steps/targeted-review.ts).
- **Artifacts:** Extend `Artifact` and declare it in a phase or step's `artifacts` map. The first declaration of an ID in workflow order supplies the implementation for the whole task. Declare `usage` separately to access it. For example, `readonly usage = { plan: { scopes: ["READ"] } } as const` exposes read tools for the plan. These scopes control model tools, not calls to the artifact's methods. Retrieve the instance with `ctx.artifacts.get("plan")`, or `find` if it's optional. Agree on IDs, data and methods with other authors before mixing steps.
- **Persistence and tools:** An artifact owns its validation, storage, presentation and deletion. Implement `delete()` for task cleanup. Use `ArtifactTool` for operations on an artifact and `ModelTool` for step-specific operations. Foreman names artifact tools `foreman_<artifact ID>_<operation>`. See the [Scratchpad](./src/bundled/lightweight/v1/artifacts/scratchpad.ts) for a small example. For package state shared across steps, the package's `data` contract defines initialization, reading, writing and deletion; contributors access that state through `ctx.state`.
- **Prompts and settings:** Register prompts with a stable key, display name and group during loading or registration, as in the example. Only the static instructions are editable. A task type, phase or step can declare settings with a name, description and initial value. Supported values are booleans, numbers and tool lists. See [Discussion](./src/bundled/lightweight/v1/steps/discussion.ts) for a configurable tool list.

### Organizing your package

For packages that evolve over time, we recommend keeping each Foreman release in its own directory. The bundled [Lightweight](./src/bundled/lightweight/) and [Full](./src/bundled/full/) packages follow this convention. Here's how the layout looks after a second release:

```text
my-package/
├── index.ts
├── package.json
├── v1/
│   ├── index.ts
│   ├── artifacts/
│   ├── phases/
│   └── steps/
└── v2/
    ├── index.ts
    ├── artifacts/
    ├── phases/
    └── steps/
```

The root `index.ts` exports the current release:

```ts
export { default } from "./v2/index.ts";
```

In `v2/index.ts`, use the `archives` property to declare version 1 as an executable archived release:

```ts
archives: [() => import("../v1/index.ts")]
```

This lets existing tasks continue running the version they started with while new tasks can use the latest release.

We also recommend keeping each step and artifact in its own file so developers can understand, reuse and modify individual contributions independently.

### Distribute and upgrade

You can keep a package entirely local without publishing it to npm or hosting it in a Git repository. Place its directory under `~/.pi/foreman/contributions/` and reload Pi. Foreman discovers the package and lists it under **`/foreman-settings` → Packages**, where you can choose **Install**.

To share the package, publish it to npm or make it available in a Git repository. Include `index.ts`, all imported sources and the dependencies needed to run them. Users can then [download and install it](#get-packages-from-npm-or-git). No separate SDK, loader configuration or compilation step is required.

Your npm version or Git revision identifies the download. The numeric `Package.version` identifies the Foreman release. When you introduce a new release, include the archived releases and their dependencies in the distribution and supply any required schema migrations in `schema.migrations`. Test both a fresh install and an upgrade with an existing task.

## Storage and Logs

Foreman keeps its data under `~/.pi/foreman/`:

| Path | Contents |
| --- | --- |
| `db/` | Embedded SurrealDB database with tasks, workflow definitions, package data and settings |
| `contributions/` | Manually placed packages and links to development checkouts |
| `packages/` | CLI-managed downloads and their `sources.json` registry |
| `bin/` | Optional CLI launcher |
| `logs/` | Rotating diagnostic logs |

Foreman uses the Git origin and a local `.pi/foreman-id` marker to identify projects. Linked Git worktrees share the main checkout's project, but implementation checks examine the working tree you're using. Outside Git, Foreman uses the directory where you opened Pi as the project root.

Under **Settings → Logging**, set **Engine**, **General** and **Task Execution** independently to **OFF**, **NORMAL** or **DEBUG**. All three default to **NORMAL**. The files rotate independently, with a shared default limit of 5 MiB per file and three archived files each.

- `engine.log` records engine errors and stack traces at **DEBUG**.
- `general.log` receives messages written by packages through `ctx.logging.general.log(...)`.
- `task.log` combines messages from all tasks, identified by task ID. Both bundled workflows log step entry, resumption and completion through `ctx.logging.task.log(...)`.

Timestamps are in UTC. Packages can check `isDebugOn()` on either logger before producing extra detail. These files are for diagnostics, not a permanent task history.

## Contributing

Small fixes can go straight to a pull request. For new features or changes to Foreman's architecture or behavior, [open an issue](https://github.com/m4riok/pi-foreman/issues/new) first so we can agree on the intended behavior and approach before you start work.

**AI-assisted contributions:** You're welcome to use AI tools. However, you must understand the architecture of your proposed solution, the changes it introduces to Foreman and the reasoning behind them. When discussing your contribution, I'd like to have a conversation with you, not indirectly prompt your AI agent through GitHub comments.

To work on Foreman itself, clone the repository and run the same checks as CI from the repository root:

```sh
npm ci
npm run check
npm test
```

`npm run check` type-checks the project without emitting build output. `npm test` runs the Node.js test suite. Use isolated fixtures for extension tests. The [external package test](./test/contributions.test.mjs) shows how to load a linked checkout, and the [Pi integration tests](./test/bundled-pi.test.mjs) exercise workflows in offline sessions.

Foreman is licensed under the [MIT License](./LICENSE).
