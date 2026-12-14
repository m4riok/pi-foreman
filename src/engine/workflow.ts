import type { Group, Node, StepEntry, Workflow } from "../api.ts";
import type { Catalog } from "./catalog.ts";

type Container = Group | Workflow;

function following(container: Container, entry: Node): Node | undefined {
  const index = container.entries.indexOf(entry);
  return container.entries.slice(index + 1).find(node => !node.disabled);
}

export function validate(workflow: Workflow, catalog: Catalog): string[] {
  const issues: string[] = [];
  if (!catalog.types.has(workflow.type)) issues.push(`${workflow.id}: missing task type ${workflow.type}`);

  function inspect(container: Container, path: string): void {
    if (!container.entries.some(node => !node.disabled)) issues.push(`${path}: no enabled entry`);
    const ids = new Set<string>();
    for (const node of container.entries) {
      const at = `${path}/${node.id}`;
      if (!node.id || ids.has(node.id)) issues.push(`${at}: missing or duplicate entry ID`);
      ids.add(node.id);
      if (node.disabled) continue;
      let outcomes: string[];
      if ("entries" in node) {
        inspect(node, at);
        outcomes = node.outcomes;
      } else {
        const step = catalog.steps.get(node.step)?.value;
        if (!step) {
          issues.push(`${at}: missing step ${node.step}`);
          continue;
        }
        if (!catalog.phases.has(step.phase)) issues.push(`${at}: missing phase ${step.phase}`);
        outcomes = step.outcomes;
      }
      for (const result of outcomes) {
        const route = node.bindings[result];
        const location = `${at} [${result}]`;
        switch (route?.action) {
          case "continue":
            if (!following(container, node)) issues.push(`${location}: no next enabled entry`);
            break;
          case "jump":
            if (!container.entries.some(n => n.id === route.target && !n.disabled)) {
              issues.push(`${location}: missing or disabled destination ${route.target}`);
            }
            break;
          case "exit":
            if (!("outcomes" in container) || !container.outcomes.includes(route.outcome)) {
              issues.push(`${location}: undeclared group exit ${route.outcome}`);
            }
            break;
          case "restart":
            if (!("outcomes" in container)) issues.push(`${location}: no group to restart`);
            break;
          case "end": case "repeat": break;
          default: issues.push(`${location}: missing or unknown action`);
        }
      }
    }
  }
  inspect(workflow, workflow.id);
  return issues;
}

function descend(node: Node, prefix: string[]): string[] {
  const path = [...prefix, node.id];
  return "entries" in node ? start(node, path) : path;
}

export function start(container: Container, prefix: string[] = []): string[] {
  const first = container.entries.find(node => !node.disabled);
  if (!first) throw new Error(`${container.id}: no enabled entry`);
  return descend(first, prefix);
}

function locate(container: Container, id: string): Node {
  const node = container.entries.find(n => n.id === id && !n.disabled);
  if (!node) throw new Error(`${container.id}: unavailable entry ${id}`);
  return node;
}

function parent(workflow: Workflow, path: string[]): Container {
  let container: Container = workflow;
  for (const id of path) {
    const node = locate(container, id);
    if (!("entries" in node)) throw new Error(`${id}: expected a group`);
    container = node;
  }
  return container;
}

export function current(workflow: Workflow, position: string[]): StepEntry {
  const entry = locate(parent(workflow, position.slice(0, -1)), position.at(-1)!);
  if (!("step" in entry)) throw new Error(`${entry.id}: expected a step`);
  return entry;
}

/** Only explicit exits bubble a result. An empty path denotes a finished flow. */
export function route(workflow: Workflow, position: string[], result: string): string[] {
  const prefix = position.slice(0, -1);
  const container = parent(workflow, prefix);
  const node = locate(container, position.at(-1)!);
  const binding = node.bindings[result];
  switch (binding?.action) {
    case "repeat": return descend(node, prefix);
    case "restart": return start(container, prefix);
    case "continue": return descend(following(container, node)!, prefix);
    case "jump": return descend(locate(container, binding.target), prefix);
    case "exit": return route(workflow, prefix, binding.outcome);
    case "end": return [];
    default: throw new Error(`${node.id}: unbound outcome ${result}`);
  }
}
