import { Catalog } from "../engine/catalog.ts";
import type { Provider } from "../api.ts";
import { registerActivities } from "./v1/coding.ts";
import { full, registerFull } from "./v1/full.ts";
import { registerLightweight } from "./v1/lightweight.ts";

export const codingV1: Provider = api => {
  registerLightweight(api);
  registerFull(api);
  registerActivities(api, ctx => ctx.task.type === full.type);
};

export const shipped = [codingV1];

export async function loadCatalog(directory: string, current: Provider[], archives: Provider[] = []): Promise<Catalog> {
  const catalog = new Catalog();
  for (const provider of archives) await catalog.register("archive", provider);
  for (const provider of current) await catalog.register("current", provider);
  await catalog.load(directory);
  return catalog;
}
