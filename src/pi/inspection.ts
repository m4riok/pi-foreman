import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { TaskArtifacts } from "../engine/artifacts.ts";
import type { Configuration } from "../engine/configurations.ts";
import type { Task } from "../engine/task.ts";
import { Settings } from "../settings.ts";
import type { Workspace } from "./workspace.ts";

const task_id = Type.String();
const artifact_id = Type.String();

function result(value: string | object | undefined) {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? null);
  return { content: [{ type: "text" as const, text }], details: undefined };
}

function summary(task: Task, configurations: Map<string, Configuration>) {
  const workflow = configurations.get(task.workflow)?.workflow;
  return {
    task_id: task.id, title: task.title, status: task.status, workflow: workflow?.name ?? task.workflow,
    phase: task.position[0], step: workflow?.current(task.position)?.step,
  };
}

/** Ordinary Pi tools: inspect saved tasks independently of workflow participation. */
export class InspectionTools {
  private readonly workspace: Workspace;

  constructor(workspace: Workspace) { this.workspace = workspace; }

  async register(pi: ExtensionAPI) {
    const { workspace } = this;
    const settings = await workspace.storage(db => Settings.load(db, workspace.catalog));
    const spec = (name: "foreman_list_tasks" | "foreman_inspect_task" | "foreman_read_artifact") => ({
      name, label: name, description: settings.render(Settings.instructions[name]), annotations: { readOnlyHint: true },
    });
    pi.registerTool({
      ...spec("foreman_list_tasks"), parameters: Type.Object({}),
      execute: async (_id, _input, _signal, _update, ctx) => {
        const list = await workspace.inspectTasks(ctx, async tasks => {
          const configurations = await tasks.workflows.all();
          return (await tasks.relations.list()).map(({ task }) => summary(task, configurations));
        });
        return result(list ?? []);
      },
    });
    pi.registerTool({
      ...spec("foreman_inspect_task"), parameters: Type.Object({ task_id }),
      execute: (_id, input, _signal, _update, ctx) => this.inspect(ctx, input.task_id),
    });
    pi.registerTool({
      ...spec("foreman_read_artifact"), parameters: Type.Object({ task_id, artifact_id }),
      execute: (_id, input, _signal, _update, ctx) => this.inspect(ctx, input.task_id, input.artifact_id),
    });
  }

  private async inspect(ctx: ExtensionContext, id: string, artifactId?: string) {
    const response = await this.workspace.inspectTasks(ctx, async (tasks, query) => {
      const task = await tasks.get(id);
      const artifacts = new TaskArtifacts(this.workspace.catalog, task, query).deliverables();
      if (artifactId === undefined) {
        return result({
          ...summary(task, await tasks.workflows.all()), description: task.description, type: task.type,
          artifacts: artifacts.map(({ id, label, description }) => ({ artifact_id: id, label, description })),
        });
      }
      const artifact = artifacts.find(item => item.id === artifactId);
      if (!artifact) throw new Error(`Artifact unavailable: ${artifactId}`);
      await artifact.read();
      return result(artifact.content);
    });
    if (!response) throw new Error(`Task unavailable in this project: ${id}`);
    return response;
  }
}
