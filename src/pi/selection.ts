import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ModelChoice } from "../api.ts";

export interface Selection { task?: string; original: string[]; baseline?: ModelChoice }
const entryType = "foreman.participation";

/** Pi owns the user's defaults. Keep the pair to restore only while overriding it. */
export class SessionSelection {
  private readonly pi: ExtensionAPI;
  private current?: Selection;
  private applying = false;

  constructor(pi: ExtensionAPI) { this.pi = pi; }

  get id() { return this.current?.task; }
  get original() { return this.current?.original ?? this.pi.getActiveTools(); }
  get effort() { return this.current?.baseline?.thinking ?? this.pi.getThinkingLevel(); }

  static read(ctx: ExtensionContext) {
    const branch = ctx.sessionManager.getBranch();
    const entry = [...branch].reverse().find(item => item.type === "custom" && item.customType === entryType);
    if (entry?.type !== "custom") return;
    const saved = entry.data as Selection;
    if (saved.task) return saved;
    const later = branch.slice(branch.indexOf(entry) + 1);
    if (!later.some(item => item.type === "message" && item.message.role === "system")) return saved;
  }

  restore(saved: Selection | undefined) {
    this.current = saved?.task ? saved : undefined;
    if (saved && !saved.task) this.pi.setActiveTools(saved.original);
  }

  start(task: string) {
    this.save({ task, original: this.pi.getActiveTools() });
  }

  async leave(ctx: ExtensionContext) {
    if (!this.current) return;
    const { original } = this.current;
    await this.apply(ctx);
    this.pi.setActiveTools(original);
    this.pi.appendEntry(entryType, { original });
    this.current = undefined;
  }

  selected(model: Pick<ModelChoice, "provider" | "id">) {
    if (!this.applying && this.current?.baseline) return this.remember(model);
  }

  async apply(ctx: ExtensionContext, override?: ModelChoice) {
    const target = override ?? this.current?.baseline;
    if (!target) return;
    if (override && !this.current?.baseline && ctx.model) this.remember(ctx.model);
    await this.switchModel(ctx, target);
    if (target.thinking !== this.pi.getThinkingLevel()) this.pi.setThinkingLevel(target.thinking);
    if (!override) this.save({ task: this.id, original: this.original });
  }

  async isolated(ctx: ExtensionContext, override?: ModelChoice) {
    // Release any preceding foreground override before inheriting Pi's defaults.
    await this.apply(ctx);
    const model = override ? this.resolve(ctx, override) : ctx.model;
    if (!model) throw new Error("An isolated conversation requires a selected Pi model");
    return { model, thinkingLevel: override?.thinking ?? this.pi.getThinkingLevel() };
  }

  private resolve(ctx: ExtensionContext, target: ModelChoice) {
    if (ctx.model?.provider === target.provider && ctx.model.id === target.id) return ctx.model;
    const model = ctx.modelRegistry.find(target.provider, target.id);
    if (!model) throw new Error(`Model unavailable: ${target.provider}/${target.id}`);
    return model;
  }

  private async switchModel(ctx: ExtensionContext, target: ModelChoice) {
    const model = this.resolve(ctx, target);
    if (model === ctx.model) return;
    this.applying = true;
    try {
      if (await this.pi.setModel(model)) return;
      throw new Error(`Model unavailable: ${target.provider}/${target.id}`);
    } finally {
      this.applying = false;
    }
  }

  private remember({ provider, id }: Pick<ModelChoice, "provider" | "id">) {
    const baseline = { provider, id, thinking: this.pi.getThinkingLevel() };
    this.save({ task: this.id, original: this.original, baseline });
    return baseline;
  }

  private save(value: Selection) {
    this.current = value;
    this.pi.appendEntry(entryType, value);
  }
}
