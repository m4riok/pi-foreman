import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Foreman } from "./src/pi/extension.ts";
import { foremanHome } from "./src/storage/home.ts";

export default function foreman(pi: ExtensionAPI) {
  new Foreman(pi, foremanHome).register();
}
