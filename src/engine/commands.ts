import type { Static, TSchema } from "typebox";
import type { Context, StepContext, ToolContext } from "./contracts.ts";
import type { Prompt } from "./prompts.ts";

export type Reply = string | void;
export type ToolScope = "READ" | "WRITE";

export abstract class ModelTool<S = unknown, Schema extends TSchema = TSchema> {
  abstract readonly description: Prompt;
  abstract readonly parameters: Schema;
  readonly agentOnly: boolean = false;

  available(_ctx: Context<S>): boolean { return true; }
  abstract run(ctx: ToolContext<S>, input: Static<Schema>): Reply | Promise<Reply>;
}

export abstract class ArtifactTool<Schema extends TSchema = TSchema> extends ModelTool<unknown, Schema> {
  abstract readonly scope: ToolScope;
}

export abstract class OwnerAction<S = unknown> {
  abstract readonly label: string;
  readonly panelOnly: boolean = false;
  readonly announceMessage: boolean = false;

  available(_ctx: Context<S>): boolean { return true; }
  abstract run(ctx: StepContext<S>, input: Record<string, unknown>): Reply | Promise<Reply>;
}
