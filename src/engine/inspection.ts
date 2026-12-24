import type { Task } from "./task.ts";
import { TaskArtifacts } from "./artifacts.ts";
import type { Catalog } from "./catalog.ts";
import type { Page } from "./contracts.ts";
import { ContributorContext, type Environment, type TaskResources } from "./context.ts";

/** Historical presentation depends only on the task's implementations. */
export class TaskInspection {
  private readonly resources: TaskResources;

  constructor(catalog: Catalog, task: Task, env: Environment) {
    this.resources = { catalog, task, env, artifacts: new TaskArtifacts(catalog, task, env.query) };
  }

  async contents() {
    const artifacts = this.resources.artifacts.deliverables();
    for (const artifact of artifacts) await artifact.read();
    return { artifacts, pages: await this.pages() };
  }

  private async pages() {
    const { task, catalog } = this.resources;
    const pages: Page[] = [];
    for (const ref of task.references.pages) {
      const provider = catalog[ref.kind].get(ref.id);
      if (provider?.owner !== ref.owner || provider.version !== ref.version || !provider.value.pages) continue;
      const step = ref.kind === "steps" ? ref.id : undefined;
      const ctx = new ContributorContext(this.resources, provider, ref.phase, step);
      pages.push(...await provider.value.pages(ctx));
    }
    return pages;
  }
}
