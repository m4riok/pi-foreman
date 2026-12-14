import type { Registration } from "../../api.ts";
import { configuration, registerType } from "./coding.ts";

export const lightweight = configuration("lightweight", "Lightweight", ["plan"]);
export function registerLightweight(api: Registration) {
  registerType(api, lightweight);
}
