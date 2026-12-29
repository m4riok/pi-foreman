import { homedir } from "node:os";
import { join } from "node:path";

export const foremanHome = join(homedir(), ".pi", "foreman");
