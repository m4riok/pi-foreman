import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { Logging } from "../src/storage/logging.ts";
import { Settings } from "../src/settings.ts";

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), "foreman-logging-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const directory = join(home, "logs");
  const warnings = [];
  const logging = new Logging(home, message => warnings.push(message));
  const read = name => readFile(join(directory, name + ".log"), "utf8");
  return { home, directory, logging, read, warnings };
}

test("log levels apply independently to bound task loggers and engine exceptions", async t => {
  const { logging, directory, read, warnings } = await fixture(t);
  const first = logging.forTask("one");
  const second = logging.forTask("two");
  assert.deepEqual(Object.keys(first).sort(), ["general", "task"]);
  assert.equal(first.task.isDebugOn(), false);
  logging.error(new Error("not in NORMAL"));
  first.general.log("plain message");
  first.task.log("enter");
  second.task.log("resume");
  await logging.flush();
  assert.deepEqual(warnings, []);
  assert.equal((await readdir(directory)).includes("engine.log"), false);
  logging.configure({ ...Settings.defaultLogging, general: "OFF", task: "DEBUG", engine: "DEBUG" });
  assert.equal(first.general.isDebugOn(), false);
  assert.equal(first.task.isDebugOn(), true);
  first.general.log("not written");
  first.task.log("debug details");
  const failure = new Error("engine failure");
  logging.error(failure);
  logging.configure({ ...Settings.defaultLogging, general: "DEBUG", task: "OFF", engine: "OFF" });
  assert(first.general.isDebugOn());
  assert(!second.task.isDebugOn());
  second.task.log("not written");
  logging.error("not written");
  await logging.flush();
  const entries = async name => (await read(name)).trimEnd().split("\n").map(line => {
    assert.match(line, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d /);
    return line.slice(20);
  });
  assert.deepEqual(await entries("general"), ["plain message"]);
  assert.deepEqual(await entries("task"), ["[Task ID: one] enter", "[Task ID: two] resume", "[Task ID: one] debug details"]);
  assert.equal((await read("engine")).slice(20), failure.stack + "\n");
});

test("concurrent processes share rotation and preserve independent archive limits", async t => {
  const { home, directory, logging, read, warnings } = await fixture(t);
  await mkdir(directory);
  const file = join(directory, "task.log");
  await writeFile(file, "previous\n");
  await truncate(file, 5 * 1024 * 1024);
  const code = `
    import { Logging } from ${JSON.stringify(new URL("../src/storage/logging.ts", import.meta.url).href)};
    const logging = new Logging(process.argv[1], message => { throw new Error(message); });
    const { task } = logging.forTask(process.argv[2]);
    task.log("first");
    task.log("second");
    await logging.flush();`;
  const run = promisify(execFile);
  await Promise.all(["a", "b", "c"].map(id => run(process.execPath, ["--input-type=module", "-e", code, home, id])));
  const rows = (await read("task")).trim().split("\n");
  assert.equal(rows.length, 6);
  for (const id of ["a", "b", "c"]) {
    assert.deepEqual(rows.filter(line => line.includes(`[Task ID: ${id}]`)).map(line => line.split(" ").at(-1)),
      ["first", "second"]);
  }
  const { general, task } = logging.forTask("one");
  general.log("unrelated");
  for (let round = 1; round <= 3; round++) {
    await truncate(file, 5 * 1024 * 1024);
    task.log(`round ${round}`);
    await logging.flush();
  }
  const archives = async () => (await readdir(directory)).filter(name => /\.log\.\d+$/.test(name)).sort();
  assert.deepEqual(await archives(), ["task.log.1", "task.log.2", "task.log.3"]);
  logging.configure({ ...Settings.defaultLogging, maxMiB: 1, archives: 1 });
  await truncate(file, 1024 * 1024 - 1);
  task.log("new");
  await logging.flush();
  assert.deepEqual(await archives(), ["task.log.1"]);
  assert.match(await readFile(file + ".1", "utf8"), /round 3/);
  assert.match(await read("task"), /\[Task ID: one\] new\n$/);
  assert.match(await read("general"), / unrelated\n$/);
  assert.deepEqual(warnings, []);
});

test("OFF performs no writes and logging failures warn without rejecting the caller", async t => {
  const { home, directory, logging, warnings } = await fixture(t);
  const { task } = logging.forTask("one");
  logging.configure({ ...Settings.defaultLogging, task: "OFF" });
  task.log("ignored");
  await logging.flush();
  assert.deepEqual(await readdir(home), []);
  await writeFile(directory, "not a directory");
  logging.configure(Settings.defaultLogging);
  task.log("first");
  task.log("second");
  await logging.flush();
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Cannot write .*task\.log/);
});
