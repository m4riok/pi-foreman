import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Prompt, PromptScope, Step, TextPrompt } from "@m4riok/pi-foreman";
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
    import type { Package } from "@m4riok/pi-foreman";
    export default {
      id: "sample", name: "Sample", description: "Example", version: 2,
      archives: [() => import("./v1.ts")],
      register(api) { api.step("sample@2/check", MyStep); }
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
  await writeFile(join(repo, "index.ts"), source.replace("Sample", "Edited"));
  assert.equal((await PackageDirectory.catalog(home)).packages.get("sample").name, "Edited");
});
