# Pi Foreman

Foreman runs configurable workflows inside the [Pi coding agent](https://pi.dev/). It keeps the task, workflow position and contributed records across sessions. The two included coding workflows let you inspect **how** the agent proposes to change your project before you authorize implementation. Other workflows can define their own activities, tools and decision rules.

## Try it locally

This is a private development package. Use Node.js 22.19 or newer, npm and Pi. On Linux the embedded store uses `flock`. From this checkout:

```sh
npm ci
npx --no-install pi -e .
```

Open **`/foreman`** or press **F10**. A fresh session starts outside Foreman. Choose **Start task**, select an active workflow, and enter a title and description. No model tool can browse, start or pick up tasks.

- **Lightweight** includes a shared Markdown scratchpad, a questionnaire and an implementation plan.
- **Full** adds a product requirements document (PRD) before the plan. It is part of the same approval, not a separate sign-off.

The footer shows the mode. The compact widget shows the task, current step and applicable progress or warnings. **Inspect task** opens the same panel used for formal decisions. Use Left/Right for sections, Up/Down or Page Up/Page Down to scroll, Tab to select a decision, Enter to submit it and Esc to dismiss without deciding.

## Work through a coding task

1. Discuss the change. The agent records explicit requirements with quotations or document references. Confirm them together. Later additions, withdrawals and changes need your approval. Requirement confirmation does not authorize implementation.
2. The agent records open choices, proposed mechanisms and file operations. It examines mechanisms first, then files, one at a time. Discuss unresolved choices in chat. Changes can send affected items back through examination. Scratchpad notes are not approved scope.
3. Foreman checks plan references and coverage and presents the proposal from recorded answers. Inspect the mechanisms, supporting decisions, linked files, plan and applicable PRD. **Approve** freezes the proposal and enters implementation. **Request changes** returns to discussion. **Reject** shelves the proposal and exits this session's participation. Pick it up later to revise or request unchanged resubmission; approval is still required.
4. The agent reports progress against the approved steps in any order. If the approved scope needs to change, only you can **Activate Amendment Mode**. Implementation is suspended task-wide. Review the impact on completed work before approving. Abandoning the amendment leaves prior work intact. Approved revisions remain available in the panel.
5. Implementation completion requires all steps reported done and any required deviation responses. It starts **Foreman Review** by default. You can also launch review manually from the implementation menu. Review checks adherence to the current approved work, including extras inside a declared file. It is not a general code review or proof of correctness.
6. Review uses the selected Pi model in separate SDK sessions. The default is one sequential loop (files first, then requirements and decisions). Alternatives are one free-order loop, separate targeted loops, or independent free and targeted reviews. Both sets must finish in combined mode. A stopped loop with missing results remains incomplete; use **Continue review**. Foreman displays the recorded findings, including disagreements. The agent can retrieve them without re-running review. No automatic fixes or task closure follow.

**Mark complete** is separate and permanent. The agent also has a completion tool with instructions to use it only at your direction. **Manage tasks** lets you filter the project tree, inspect retained records without joining, see relationships, abandon work as `INCOMPLETE`, mark it complete or delete it. There is no automatic expiration. For related work, identify the other task by ID so the agent can link it.

## Participation and storage

**Pick up task** joins an existing resumable task or switches this session to a different one. **Disable Foreman** restores the original general tool selection without changing the task. Reopening a participating Pi session restores its association and checks the current shared state. Multiple sessions can participate; coordinate changes yourself, especially during planning. There is no exclusive task owner or takeover protocol.

Foreman stores shared records locally in embedded SurrealDB/SurrealKV at `~/.pi/foreman/db/`. Each operation locks, opens, uses and closes the store, then releases the lock. Pi session entries keep participation and the original selection, not another task database. A `.pi/foreman-id` marker and recognized Git origins identify projects. Linked working trees use the main checkout for project identity but have separate observation baselines. Foreman does not require Smart Mem or a database service.

## Configure behavior

- **Settings** shows controls from the selected workflow's enabled contributions. **Model prompts** lets you edit or restore each instruction independently. Overrides are stored by key; workflows using the same key share the preference. Changing guidance does not bypass a coded gate.
- **Workflows** lets you create, copy, arrange, replace, disable and route steps and groups. Save incomplete drafts or validate and activate. Deeper grouping requires enabling multi-level nesting. Validation checks bindings and destinations, not whether the design makes sense.
- Shipped definitions and user configurations associated with tasks cannot be structurally edited in place. Use **Save as copy** and choose new references for future tasks. Deactivation only stops new starts. A missing contribution prevents resumption until restored. **Deleting** a user workflow permanently retires its associated tasks; their history and links remain.
- Shipped references include a version. Existing tasks and custom references use their original versions, not an automatic upgrade. The menu reports new bundled workflows and older versions in use. The initial package contains `coding@1`; subsequent versions must retain referenced code and compatible storage migrations.

## What enforcement covers

Planning and amendment have independent general tool selections, initially `read`, `grep`, `find` and `ls`. Existing delegation controls are separate. Enabling Bash for investigation does not authorize implementation. Foreman checks direct and nested Pi tool calls against current task policy. Calls already cleared by Pi can still execute after a restriction changes, including multiple prepared parallel calls. This is workflow enforcement, not a sandbox.

Git monitoring defaults to every 60 seconds in Git working trees, plus an extra check on implementation completion requests. It compares current paths and operations against approved declarations, accounting for pre-existing dirty, staged and untracked content. It does not reconstruct history, attribute changes or catch work committed entirely between checks. Keep review changes distinguishable from unrelated work.

While deviation responses are pending, new implementation calls, writes, Bash as a whole and implementation completion are blocked. Read-only investigation and communication remain available. The participating agent answers for its workers with an explanation and intended action, or a basis for `NOT_MINE`. The final response restores the otherwise applicable policy immediately, not when the file becomes clean. A response is not approval. An observed clearance followed by recurrence requires another response.

With optional `pi-subagents` 0.90.0, newly launched workers receive a session capability ceiling during planning, amendment and pending responses. It includes `subagent` to support nested investigation. A profile omitting its tool list can consequently gain nesting even without a previous nesting grant. Explicit tool lists still intersect with the ceiling. Running workers keep their launch-time restrictions. The main agent supplies context, coordinates suspension and communicates approved changes; workers do not automatically join Foreman.

## Write a contribution

Place a TypeScript file or a directory containing `index.ts` in `~/.pi/foreman/contributions/`. Export a default registration function. Use Node-compatible erasable TypeScript, explicit relative import extensions and unique IDs. No separate Pi extension registration, build or npm publication is needed. Contributions execute as local code. Reload Pi after adding one.

For example, `~/.pi/foreman/contributions/exhibit.ts` can register a non-coding workflow:

```ts
export default function register(api) {
  api.type("exhibit", { name: "Exhibition", initial: () => ({}) });
  api.phase("curation", { name: "Curation" });
  api.step("caption", {
    name: "Discuss the caption", phase: "curation", outcomes: ["ready"],
    prompts: { caption: "Discuss the caption with the curator before advancing." },
    guidance: ctx => ctx.prompt("caption"),
    advance: () => ({ outcome: "ready" }),
  });
  api.workflow({
    id: "poster", name: "Poster", type: "exhibit",
    entries: [{ id: "discuss", step: "caption", bindings: { ready: { action: "end" } } }],
  });
}
```

Activate **Poster** under **Workflows** before starting it. In this example a model advance request ends the flow without marking the task complete. A step reports an outcome; its container decides where to go. Groups return explicit outcomes, not an aggregate of child statuses. When replacing a step, configure incoming and outgoing routes as well as its settings. For example, a replacement for the bundled reviewer can receive the implementation step's `continue` outcome when the bundled automatic handoff is absent.

See [`src/api.ts`](src/api.ts) for `Registration`, `Context`, `Features`, steps, guides, agent requests, groups and schema contracts. Type, phase and step contributions can supply actions, tools, settings, prompts and panel sections. Store task data in `ctx.state`. A feature's `storage` declaration assigns selected keys to its own schema's `task_data.payload` object. Provide creation SQL and migrations keyed by destination version. Keep schemas compatible with older executable contributions. The [bundled providers](src/bundled/v1/) use these same contracts.

## Development and verification

```sh
npm ci
npm run check
npm test
npm pack --dry-run
```

Tests use disposable workspaces and stores, simulated model responses and Pi SDK sessions. Optional integration tests require `FOREMAN_TEST_SUBAGENTS` to point to a local `pi-subagents` 0.90.0 `bundle/index.js`. These tests use isolated child sessions and fixture providers, not live model calls. CI is configured for Node 22 on Linux, macOS and Windows.

[MIT](LICENSE)
