import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { PackageDirectory } from "./src/engine/discovery.ts";
import { Foreman } from "./src/pi/extension.ts";
import { Database } from "./src/storage/database.ts";

export default async function foreman(pi: ExtensionAPI): Promise<void> {
  const home = Database.home;
  new Foreman(pi, await PackageDirectory.catalog(home), home).register();
}
