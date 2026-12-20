import { fileURLToPath } from "node:url";
import { Catalog } from "./catalog.ts";

export async function loadCatalog(directory: string) {
  const catalog = new Catalog();
  await catalog.load(fileURLToPath(new URL("../bundled/", import.meta.url)));
  await catalog.load(directory);
  return catalog;
}
