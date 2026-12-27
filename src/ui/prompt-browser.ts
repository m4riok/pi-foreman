import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Prompt } from "../engine/prompts.ts";
import type { Workspace } from "../pi/workspace.ts";
import { Settings } from "../settings.ts";
import { TextInput } from "./dialog.ts";
import { Display } from "./display.ts";
import { Choices, Picker } from "./picker.ts";

interface PromptOption {
  id: string;
  name: string;
  group: string;
  original: string;
  override?: string;
}

interface PromptOwner {
  name: string;
  prompts: PromptOption[];
}

class PromptOwners extends Picker<PromptOwner> {
  readonly title = "Prompts";
  protected label(owner: PromptOwner) { return Display.inline(owner.name); }
}

class PromptPicker extends Picker<PromptOption> {
  readonly title: string;

  constructor(owner: PromptOwner) {
    super(owner.prompts);
    this.title = "Prompts · " + owner.name;
  }

  protected override group(prompt: PromptOption) { return prompt.group; }

  protected label(prompt: PromptOption) {
    const name = Display.inline(prompt.name);
    return prompt.override === undefined ? name : name + this.theme.fg("accent", "  ·  Custom");
  }

  protected override preview(prompt: PromptOption, width: number) {
    return this.display.preview(prompt.override ?? prompt.original, width);
  }
}

export class PromptBrowser {
  private readonly workspace: Workspace;

  constructor(workspace: Workspace) { this.workspace = workspace; }

  async open(ctx: ExtensionContext) {
    const { catalog } = this.workspace;
    const owners = await this.workspace.storage(async db => {
      const settings = await Settings.load(db, catalog);
      const items: PromptOwner[] = [];
      for (const [owner, controls] of settings.controls()) {
        const prompts = Object.entries(controls.prompts).map(([id, prompt]) => {
          const { name, group } = Prompt.address(prompt);
          return { id, name, group, original: prompt.static, override: settings.promptOverride(id) };
        });
        if (prompts.length) items.push({ name: owner ? catalog.packages.get(owner)!.name : "Foreman", prompts });
      }
      return new PromptOwners(items);
    });
    for (;;) {
      const owner = await owners.show(ctx.ui);
      if (!owner) return;
      const picker = new PromptPicker(owner);
      for (;;) {
        const prompt = await picker.show(ctx.ui);
        if (!prompt) break;
        await this.edit(ctx, prompt);
      }
    }
  }

  private async edit(ctx: ExtensionContext, prompt: PromptOption) {
    const title = Display.inline(prompt.group + " · " + prompt.name);
    const action = prompt.override === undefined ? "Edit"
      : await new Choices(title, ["Edit", "Reset to Default"]).show(ctx.ui);
    if (!action) return;
    let value: string | undefined;
    if (action === "Edit") {
      const current = prompt.override ?? prompt.original;
      value = await new TextInput(title, current, true).show(ctx.ui);
      if (value === undefined || value === current) return;
    }
    await this.workspace.storage(async db => {
      const settings = await Settings.load(db, this.workspace.catalog);
      await settings.set(db, "prompts", prompt.id, value);
    });
    prompt.override = value;
  }
}
