import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { loadCatalog, shipped } from "./src/bundled/catalog.ts";
import { install } from "./src/pi/session.ts";
import { foremanHome } from "./src/storage/database.ts";

export default async function foreman(pi: ExtensionAPI): Promise<void> {
  const catalog = await loadCatalog(join(foremanHome, "contributions"), shipped);
  install(pi, catalog, foremanHome);
}
