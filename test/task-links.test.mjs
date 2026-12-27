import assert from "node:assert/strict";
import { test } from "node:test";
import { TaskNavigator } from "../src/ui/task-navigator.ts";

const down = "\x1b[B", enter = "\r", escape = "\x1b";

async function inspect(screens) {
  const task = id => ({ id, title: id, description: "", workflow: "test", status: "ACTIVE" });
  const source = { ...task("source"), references: { artifacts: {}, pages: [] } };
  const linked = ["linked-a", "linked-b", "linked-c"];
  const writes = [];
  const store = {
    get: () => source,
    workflows: { all: () => new Map() },
    relations: {
      list: () => [
        { task: source, links: linked },
        ...[...linked, "available-a", "available-b"].map(id => ({ task: task(id), links: [] })),
      ],
      link: (from, target) => writes.push(["link", from.id, target]),
      unlink: (from, targets) => writes.push(["unlink", from.id, targets]),
    },
  };
  const workspace = { tasks: (_, run) => run(store), environment: () => ({}) };
  const theme = { fg: (_, text) => text, bold: text => text, style: text => text };
  const tui = { terminal: { rows: 40 }, requestRender() {} };
  const ui = {
    custom(build) {
      const results = [];
      const popup = build(tui, theme, {}, result => results.push(result));
      const render = () => popup.render(90).join("\n");
      const press = key => {
        assert.equal(results.length, 0);
        popup.handleInput(key);
        return render();
      };
      screens.shift()(render(), press);
      assert.equal(results.length, 1);
      return results[0];
    },
  };
  await new TaskNavigator({ workspace }).inspect({ ui }, source.id);
  assert.equal(screens.length, 0);
  return writes;
}

test("Link Task selects one available task with Enter and cancels without writing", async () => {
  const writes = await inspect([
    (_, press) => { press("\t"); press(down); press(enter); },
    (screen, press) => {
      assert.match(screen, /Enter Link/);
      assert.match(screen, /available-a/);
      assert.doesNotMatch(screen, /linked-a|\[ \]|Mark for removal/);
      press(escape);
    },
    (_, press) => press(enter),
    (_, press) => { press(down); press(enter); },
    (_, press) => press(escape),
  ]);
  assert.deepEqual(writes, [["link", "source", "available-b"]]);
});

test("Manage Links saves only marked existing links and discards cancelled marks", async () => {
  const writes = await inspect([
    (_, press) => { press("\t"); press(down); press(down); press(enter); },
    (screen, press) => {
      assert.match(screen, /Manage Links/);
      assert.match(screen, /linked-a/);
      assert.doesNotMatch(screen, /available-a/);
      press(" ");
      press(escape);
    },
    (_, press) => press(enter),
    (screen, press) => {
      assert.match(screen, /Save \(0\)/);
      press(enter);
      assert.match(press(" "), /\[×\].*linked-a/);
      assert.match(press(" "), /Save \(0\)/);
      press(" ");
      press(down);
      assert.match(press(" "), /Save \(2\)/);
      press(enter);
    },
    (_, press) => press(escape),
  ]);
  assert.deepEqual(writes, [["unlink", "source", ["linked-a", "linked-b"]]]);
});
