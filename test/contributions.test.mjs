import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Artifact, ArtifactTool, Phase, Prompt, PromptScope, Step, TaskType, TextPrompt, Workflow } from "@m4riok/pi-foreman";
import { TaskArtifacts } from "../src/engine/artifacts.ts";
import { Catalog } from "../src/engine/catalog.ts";
import { WorkflowExecution } from "../src/engine/execution.ts";
import { PackageManager } from "../src/engine/packages.ts";
import { Position } from "../src/engine/position.ts";
import { Task } from "../src/engine/task.ts";
import { Settings } from "../src/settings.ts";
import { Database } from "../src/storage/database.ts";
import { PackageDirectory } from "../src/engine/discovery.ts";

const run = promisify(execFile);
const root = fileURLToPath(new URL("../", import.meta.url));

test("standalone step tests can register and validate real prompts through the public API", () => {
  class Review extends Step {
    guidance = new TextPrompt("Review the changes.").register({ key: "sample.review", name: "Review", group: "Test" });
  }

  const scope = new PromptScope("standalone");
  const step = scope.build(() => new Review());
  assert.equal(Prompt.address(step.guidance).scope, "standalone");
  assert.equal(scope.entries.get("sample.review"), step.guidance);
  assert.throws(() => scope.build(() => new Review()), /Duplicate prompt key/);
  assert.throws(() => new Review(), /Define and register prompts/);
});

test("registration rejects unregistered step and contributed prompts", () => {
  for (const field of ["guidance", "repeatPrompt"]) {
    for (const target of ["native", "phases", "steps"]) {
      class Invalid extends Step {
        constructor() {
          super();
          const prompt = new TextPrompt("Not registered");
          if (target === "native") this[field] = prompt;
          else this.contributions = { [target]: { work: { [field]: prompt } } };
        }
      }
      const catalog = new Catalog();
      catalog.discover({ id: "sample", version: 1, register(api) { api.step("sample/check", Invalid); } }, []);
      assert.throws(() => catalog.resolve(new Map([["sample", 1]])), /Expected a registered Prompt/);
    }
  }
});

test("steps extend phase and step guidance and artifact access only in workflows that include them", async t => {
  const home = await mkdtemp(join(tmpdir(), "foreman-targets-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const db = new Database(home);
  const catalog = new Catalog();
  const prompt = key => new TextPrompt(key).register({ key, name: key, group: "Test" });
  class Work extends TaskType { phases = ["work", "review"]; }
  class WorkPhase extends Phase {
    guidance = prompt("phase");
    repeatPrompt = prompt("phase-repeat");
  }
  class ReviewPhase extends Phase { name = "Review"; }
  class Implement extends Step {
    routingId = "return-to-work";
    guidance = prompt("step");
    repeatPrompt = prompt("step-repeat");
    enter(ctx) { assert.equal(ctx.artifacts.get("report").id, "report"); }
  }
  class Verify extends Step {}
  catalog.discover({ id: "host", version: 1, register(api) {
    api.type("task", Work);
    api.phase("work", WorkPhase);
    api.phase("review", ReviewPhase);
    api.step("work", Implement);
    api.step("verify", Verify);
  } }, []);

  class ReadReport extends ArtifactTool {
    scope = "READ";
    description = prompt("read-report");
    run(ctx) { return ctx.artifacts.get("report").id; }
  }
  class WriteReport extends ArtifactTool {
    scope = "WRITE";
    description = prompt("write-report");
  }
  class Report extends Artifact {
    static tools() { return { read: new ReadReport(), write: new WriteReport() }; }
  }
  class Review extends Step {
    routes = true;
    artifacts = { report: Report };
    contributions = {
      phases: { work: { guidance: prompt("extra-phase"), repeatPrompt: prompt("extra-phase-repeat"),
        usage: { report: { scopes: ["READ"] } } } },
      steps: {
        work: { guidance: prompt("extra-step"), repeatPrompt: prompt("extra-step-repeat"),
          usage: { report: { scopes: ["WRITE"] } } },
        verify: { repeatPrompt: prompt("repeat-only") },
        "return-to-work": { guidance: prompt("not-a-registration") },
      },
    };
    enter(ctx) { ctx.routeTo("return-to-work", true); }
  }
  class SecondReview extends Step {
    contributions = { steps: { work: { guidance: prompt("second-review"), usage: { report: { scopes: ["READ"] } } } } };
  }
  catalog.discover({ id: "addon", version: 1, register(api) {
    api.step("review", Review);
    api.step("second", SecondReview);
  } }, []);

  await db.access(async conn => {
    const manager = new PackageManager(catalog);
    for (const pkg of catalog.packages.values()) await manager.install(conn, pkg);
    const settings = await Settings.load(conn, catalog);
    const env = { settings, logging: () => ({}) };
    const start = reviews => {
      const workflow = Workflow.compose(catalog, { type: "task", name: "Work", id: "sample",
        steps: [["work", "verify", "work"], reviews] });
      const task = Task.create(catalog, workflow, "project", "Work", "");
      return new Position({ catalog, task, env, artifacts: new TaskArtifacts(catalog, task, db.query) }, workflow);
    };
    const controls = settings.controls();
    const extra = catalog.steps.get("review").value.contributions.steps.work.repeatPrompt;
    const id = catalog.prompts.id(extra);
    assert.equal(controls.get("addon").prompts[id], extra);
    assert.equal(controls.get("host").prompts[id], undefined);
    await settings.set(conn, "prompts", id, "owner override");

    const initial = start(["review", "review", "second"]);
    assert.equal(initial.guidance(), "## Phase guidance\nphase\n\nextra-phase\n\n## Step guidance\nstep\n\nextra-step\n\nsecond-review");
    assert.equal(initial.phaseContext.artifacts.get("report"), initial.context.artifacts.get("report"));
    assert.deepEqual([...initial.tools().keys()], ["foreman_report_read", "foreman_report_write"]);
    const run = new WorkflowExecution(initial);
    await run.enter({});
    await run.tool({ name: "foreman_report_read", input: {} });
    assert.equal(run.message, "report");

    const { task, workflow } = initial;
    task.move(workflow.start("work"), false);
    const review = new WorkflowExecution(new Position(initial, workflow));
    await review.enter({});
    const repeated = review.destination;
    assert.equal(repeated.guidance({ step_guidance: false }),
      "## Phase guidance\nphase\n\nextra-phase\n\n## Repeat guidance\nphase-repeat\n\nextra-phase-repeat");
    assert.equal(repeated.guidance({ phase_guidance: false }),
      "## Step guidance\nstep\n\nextra-step\n\nsecond-review\n\n## Step repeat guidance\nstep-repeat\n\nowner override");

    const [, verify, again] = workflow.phases[0].steps;
    task.move(["work", verify.id], true);
    const bare = new Position(initial, workflow);
    assert.equal(bare.guidance({ phase_guidance: false }), "## Step repeat guidance\nrepeat-only");
    assert.deepEqual([...bare.tools().keys()], ["foreman_report_read"]);
    bare.context.artifacts.get("report").disableReadTools();
    assert.equal(bare.tools().size, 0);
    assert(bare.tools("declared").has("foreman_report_read"));
    task.move(["work", again.id], false);
    assert.equal(new Position(initial, workflow).guidance(), initial.guidance());

    const standalone = start([]);
    assert.equal(standalone.guidance(), "## Phase guidance\nphase\n\n## Step guidance\nstep");
    assert.equal(standalone.context.artifacts.find("report"), undefined);
    assert.equal(standalone.tools().size, 0);
  });
});

test("a linked TypeScript checkout sees the public API, local dependencies and host prompt scopes across reloads", async t => {
  const home = await mkdtemp(join(tmpdir(), "foreman-contribution-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const repo = join(home, "my-steps");
  await mkdir(join(repo, "node_modules", "@m4riok"), { recursive: true });
  await symlink(root, join(repo, "node_modules", "@m4riok/pi-foreman"), "junction");
  await mkdir(join(home, "contributions"));
  await symlink(repo, join(home, "contributions", "linked"), "junction");
  await writeFile(join(repo, "package.json"), JSON.stringify({ type: "module" }));
  const helper = join(repo, "node_modules", "my-helper");
  await mkdir(helper);
  await writeFile(join(helper, "package.json"), JSON.stringify({ name: "my-helper", main: "index.js" }));
  await writeFile(join(helper, "index.js"), 'exports.name = "My Step";');
  await writeFile(join(helper, "index.d.ts"), 'export declare const name: string;');
  await writeFile(join(repo, "step.ts"), `
    import { Step, TextPrompt, type StepContext } from "@m4riok/pi-foreman";
    import { name } from "my-helper";
    export class MyStep extends Step {
      name = name;
      description = "Example";
      guidance = new TextPrompt("Check").register({ key: "sample.check", name: "Check", group: "Test" });
      enter(ctx: StepContext) { ctx.free(); }
      resume(ctx: StepContext) { ctx.free(); }
    }`);
  await writeFile(join(repo, "v1.ts"), `
    import { MyStep } from "./step.ts";
    import type { Release } from "@m4riok/pi-foreman";
    export default {version: 1, register(api) { api.step("sample@1/check", MyStep); }} satisfies Release;`);
  const source = `
    import { MyStep } from "./step.ts";
    import { TextPrompt, type Package, type StepContributions, type ObservationContext, type Observation,
      type StepContext, type Conversations, type ControlledConversation, type IsolatedConversation } from "@m4riok/pi-foreman";
    // Existing package tests implement these contracts without message inspection or steering.
    const controlled: ControlledConversation = { async send() { return { turns: [], reply: undefined }; } };
    const isolated: IsolatedConversation = { ...controlled, async dispose() {} };
    const legacy: Conversations = { free() {}, controlled: () => controlled, isolated: () => isolated };
    class Review extends MyStep {
      async observe(ctx: ObservationContext, event: Observation) {
        if (event === "tick") {
          const reviewer = ctx.conversations.quality;
          if (reviewer?.messages.some(m => m.role === "toolResult")) await reviewer.steer(this.guidance);
        }
      }
      async enter(ctx: StepContext) {
        ctx.free({ name: "chat" });
        const main = ctx.controlled({ name: "main" });
        const reviewer = ctx.isolated({ name: "quality", tools: ["read"], phase_guidance: false });
        if (main.messages?.length) await reviewer.steer!(this.guidance);
        await reviewer.dispose();
      }
      readonly repeatPrompt = new TextPrompt("Recheck").register({ key: "sample.repeat", name: "Recheck", group: "Test" });
      readonly contributions = {
        phases: { "other@1/work": { usage: { report: { scopes: ["READ"] } } } },
        steps: { "other@1/work": { repeatPrompt: this.repeatPrompt } },
      } satisfies StepContributions;
    }
    export default {
      id: "sample", name: "Sample", description: "Example", version: 2,
      archives: [() => import("./v1.ts")],
      register(api) { api.step("sample@2/check", Review); }
    } satisfies Package;`;
  await writeFile(join(repo, "index.ts"), source);
  await run(process.execPath, [join(root, "node_modules/typescript/bin/tsc"), "--noEmit", "--strict",
    "--module", "NodeNext", "--allowImportingTsExtensions", "--skipLibCheck", "index.ts"], { cwd: repo })
    .catch(error => assert.fail(error.stdout || error.message));
  const catalog = await PackageDirectory.catalog(home);
  catalog.resolve(new Map([["sample", 2]]));
  for (const [id, source] of [["sample@1/check", "archive"], ["sample@2/check", "current"]]) {
    const step = catalog.steps.get(id);
    assert.equal(step.source, source);
    assert(step.value instanceof Step);
    assert.equal(step.value.name, "My Step");
    assert.equal(Prompt.address(step.value.guidance).key, "sample.check");
  }
  const current = catalog.steps.get("sample@2/check").value;
  assert.equal(current.contributions.steps["other@1/work"].repeatPrompt, current.repeatPrompt);
  await writeFile(join(repo, "index.ts"), source.replace("Sample", "Edited"));
  assert.equal((await PackageDirectory.catalog(home)).packages.get("sample").name, "Edited");
});
