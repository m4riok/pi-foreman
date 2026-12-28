import { createJiti } from "jiti";

// Node cannot strip TypeScript inside an npm-installed extension.
try {
  const { Cli } = await createJiti(import.meta.url).import("./cli.ts");
  await new Cli().run(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
