import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { collect, declaration, drive, examination, fileExamination, full, lightweight, mechanism, plan, released, request, workspace } from "./fixtures.mjs";

const [link] = declaration.links;
const second = { decision_id: "D002", contribution: "Use the existing font." };
const update = { file_id: "F001", ...declaration };

async function files(work, pkg) {
  const d = drive(released(pkg), pkg, work.cwd);
  await d.owner("finish");
  await d.tool("create_requirement", request);
  await d.advance();
  await d.advance();
  await d.owner("finish");
  await d.tool("create_architectural_decision", mechanism);
  await d.tool("create_architectural_decision", { ...mechanism, mechanism: "Reuse caption font" });
  await d.advance();
  assert.equal(d.view().step.name, "Files");
  return d;
}

for (const pkg of [lightweight, full]) {
  test(`${pkg.name}: Files requires individual contributions and covers every active decision`, async t => {
    const d = await files(await workspace(t), pkg);
    const create = input => d.tool("create_file_operation", input);
    assert.match((await d.advance()).result.message, /D001[\s\S]*D002/);
    await assert.rejects(d.tool("files", { items: [declaration] }), /unavailable/);
    for (const invalid of [
      { items: [declaration] }, { ...declaration, id: "F123" }, { ...declaration, status: "JUSTIFIED" },
      { ...declaration, purpose: "Extra" }, { ...declaration, requirements: ["R001"] }, { ...declaration, operation: "copy" },
      { ...declaration, change: "" }, { ...declaration, change: "a".repeat(1001) }, { ...declaration, links: [] },
      ...[{ decision_id: "D001" }, { ...link, decision_id: "D001 Render" }, { ...link, contribution: "a".repeat(501) }, { ...link, requirement_id: "R001" },
        { open_decision_id: "O001", contribution: "Text" }].map(item => ({ ...declaration, links: [link, item] })),
    ]) await assert.rejects(create(invalid), /Invalid submission/);
    const missing = { ...link, decision_id: "D099" };
    await assert.rejects(create({ ...declaration, links: [link, missing] }), /D099/);
    assert.equal((await create({ ...declaration, change: "D002 is **not** linked.\n- Draw captions for D001." })).result.message, "F001");
    assert.equal((await d.advance()).result.message, "D002: no linked file operation");
    const previous = structuredClone(d.state);
    await assert.rejects(d.tool("update_file_operation", { ...update, links: [second, missing] }), /D099/);
    await assert.rejects(d.tool("update_file_operation", { file_id: "F001", change: "Incomplete" }), /Invalid submission/);
    await assert.rejects(d.tool("update_file_operation", { ...update, file_id: "F009" }), /F009/);
    assert.deepEqual(d.state, previous);
    const links = [link, second, link];
    await d.tool("update_file_operation", { ...update, links });
    assert.deepEqual(d.state.book.files, [{ ...declaration, id: "F001", status: "PENDING", links }]);
    await d.tool("remove_file_operation", { file_id: "F001" });
    assert.match((await d.advance()).result.message, /D001[\s\S]*D002/);
    assert.equal((await create({ ...declaration, links })).result.message, "F002");
    assert.equal((await d.advance()).active.step.name, "Architectural justification");
    assert.match((await d.advance()).result.message, /F002/);
    await d.tool("justify_architectural_decision", { decision_id: "D001", ...examination });
    await d.tool("justify_architectural_decision", { decision_id: "D002", ...examination, attention_required: "Check font." });
    await d.advance();
    assert.match((await d.advance()).result.message, /Render captions/);
    const contributions = links.map(({ decision_id }) => ({ ...fileExamination.contributions[0], decision_id }));
    await d.tool("justify_file_operation", { file_id: "F002", ...fileExamination, contributions });
    await d.advance();
    assert.equal((await d.advance()).active.step.name, "Consultation and revision");
    await d.tool("update_file_operation", { ...update, file_id: "F002" });
    assert.deepEqual(d.state.book.decisions.map(d => d.status), ["REEXAMINATION_REQUIRED", "REEXAMINATION_REQUIRED"]);
    await d.tool("compatibility", { findings:"Changed links", decisions:[], files:[], reopen:[] });
    assert.equal((await d.owner("finish")).active.step.name, "Architectural justification");
    await d.tool("justify_architectural_decision", { decision_id: "D001", ...examination });
    await d.tool("justify_architectural_decision", { decision_id: "D002", ...examination, attention_required: "Missing file." });
    await d.advance();
    await d.tool("justify_file_operation", { file_id: "F002", ...fileExamination });
    await d.advance();
    await d.advance();
    await d.tool("remove_architectural_decision", { decision_id: "D002" });
    await assert.rejects(create({ ...declaration, links: [second] }), /Missing.*D002/);
  });

  test(`${pkg.name}: check both path endpoints against the worktree without modifying files`, async t => {
    const work = await workspace(t);
    const existing = await work.file("workspace/src/old file.ts", "original");
    const d = await files(work, pkg);
    d.env.tree = work.cwd;
    d.env.cwd = join(work.cwd, "src");
    const old = "src/old file.ts";
    const create = (operation, path, destination) => d.tool("create_file_operation", {
      ...declaration, operation, path, ...(destination === undefined ? {} : { destination }),
    });
    for (const path of [existing, "../escape", "src/**", "src/a?.ts", "src/", ".", "C:\\work\\file.ts"]) {
      await assert.rejects(create("create", path), /repository-relative/);
    }
    await assert.rejects(create("modify", "src"), /Expected a file/);
    await assert.rejects(create("create", old), /already exists/);
    for (const operation of ["modify", "delete", "rename"]) {
      await assert.rejects(create(operation, "missing.ts", operation === "rename" ? "next.ts" : undefined), /does not exist/);
    }
    await assert.rejects(create("modify", old, "new.ts"), /Only rename/);
    await assert.rejects(create("rename", old), /Missing destination/);
    await assert.rejects(create("rename", old, "../new.ts"), /repository-relative/);
    await assert.rejects(create("rename", old, old), /already exists/);
    assert.equal((await create("rename", old, "src/new.ts")).result.message, "F001");
    await create("modify", old);
    await create("delete", old);
    await create("create", "new/module.ts");
    assert.equal(await readFile(existing, "utf8"), "original");
    assert.equal(d.state.book.files[0].destination, "src/new.ts");
  });

  test(`${pkg.name}: revisiting an implemented operation retains its identity and checks new targets`, async t => {
    const work = await workspace(t);
    const d = drive(released(pkg), pkg, work.cwd);
    await collect(d);
    if (pkg === full) {
      await d.tool("prd", { markdown: "Caption contract" });
      await d.advance();
    }
    await d.tool("plan", plan);
    await d.advance();
    await d.owner("advance-phase");
    await work.file("workspace/render.ts", "implemented");
    await d.tool("progress", { id: "S1", done: true });
    await d.owner("planning");
    await d.owner("finish");
    await d.advance();
    await d.advance();
    await d.owner("finish");
    await d.advance();
    await d.tool("update_file_operation", update);
    assert.deepEqual(d.state.progress, { S1: true });
    await assert.rejects(d.tool("create_file_operation", declaration), /already exists/);
    await assert.rejects(d.tool("update_file_operation", { ...update, operation: "rename", destination: "render.ts" }), /already exists/);
    await work.file("workspace/taken.ts", "taken");
    await assert.rejects(d.tool("update_file_operation", { ...update, path: "taken.ts" }), /already exists/);
    assert.deepEqual(d.state.progress, { S1: true });
    await d.tool("update_file_operation", { ...update, change: "Render selected captions only." });
    assert.deepEqual(d.state.progress, {});
    assert.equal(d.state.book.files[0].id, "F001");
    assert.equal(d.state.book.files[0].status, "REEXAMINATION_REQUIRED");
    assert.equal(d.state.book.decisions[0].status, "REEXAMINATION_REQUIRED");
    assert.equal((await d.advance()).active.step.name, "Architectural justification");
  });
}
