import { isDeepStrictEqual } from "node:util";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Setting, SettingValue } from "../api.ts";
import type { Participation } from "../pi/session.ts";
import { Settings } from "../settings.ts";
import { TextInput } from "./dialog.ts";
import { Display } from "./display.ts";
import { Choices, Picker } from "./picker.ts";
import { SettingToolPicker } from "./tool-picker.ts";

interface SettingOption {
  key: string;
  spec: Setting;
  override?: SettingValue;
}

interface SettingsOwner {
  name: string;
  settings: SettingOption[];
}

class SettingsOwners extends Picker<SettingsOwner> {
  readonly title = "Package Settings";
  protected label(owner: SettingsOwner) { return Display.inline(owner.name); }
}

class SettingPicker extends Picker<SettingOption> {
  readonly title: string;

  constructor(owner: SettingsOwner) {
    super(owner.settings);
    this.title = "Package Settings · " + owner.name;
  }

  private summary(value: SettingValue) {
    if (typeof value === "boolean") return value ? "Enabled" : "Disabled";
    if (Array.isArray(value)) return value.length + (value.length === 1 ? " tool" : " tools");
    return String(value);
  }

  protected label({ spec, override }: SettingOption) {
    const value = this.summary(override ?? spec.initial);
    const custom = override === undefined ? "" : this.theme.fg("accent", "  ·  Custom");
    return Display.inline(spec.name) + "  ·  " + value + custom;
  }

  protected override preview({ spec }: SettingOption, width: number) {
    const initial = Array.isArray(spec.initial) ? spec.initial.join(", ") || "None" : this.summary(spec.initial);
    return [this.theme.bold(Display.inline(spec.name)), ...this.display.preview(spec.description, width),
      this.display.dim("Default: " + Display.inline(initial))];
  }
}

export class PackageSettings {
  private readonly session: Participation;

  constructor(session: Participation) { this.session = session; }

  async open(ctx: ExtensionContext) {
    const { workspace } = this.session;
    const owners = await workspace.storage(async db => {
      const settings = await Settings.load(db, workspace.catalog);
      const items: SettingsOwner[] = [];
      for (const [owner, controls] of settings.controls()) {
        const options = Object.entries(controls.settings).map(([key, spec]) => ({
          key, spec, override: settings.settingOverride(key),
        }));
        if (options.length) items.push({ name: workspace.catalog.packages.get(owner)!.name, settings: options });
      }
      return new SettingsOwners(items);
    });
    for (;;) {
      const owner = await owners.show(ctx.ui);
      if (!owner) return;
      const picker = new SettingPicker(owner);
      for (;;) {
        const setting = await picker.show(ctx.ui);
        if (!setting) break;
        await this.edit(ctx, setting);
      }
    }
  }

  private async edit(ctx: ExtensionContext, setting: SettingOption) {
    const { key, spec, override } = setting;
    const title = Display.inline(spec.name);
    const action = override === undefined ? "Edit"
      : await new Choices(title, ["Edit", "Reset to Default"]).show(ctx.ui);
    if (!action) return;
    let value: SettingValue | undefined;
    if (action === "Edit") {
      const current = override ?? spec.initial;
      value = await this.choose(ctx, title, current);
      if (value === undefined || isDeepStrictEqual(value, current)) return;
    }
    const { workspace } = this.session;
    await workspace.storage(async db => {
      const settings = await Settings.load(db, workspace.catalog);
      await settings.set(db, "settings", key, value);
    });
    setting.override = value;
    await this.session.refresh(ctx);
  }

  private async choose(ctx: ExtensionContext, title: string, current: SettingValue) {
    if (Array.isArray(current)) return new SettingToolPicker(this.session, title, current).select(ctx);
    if (typeof current === "boolean") {
      const choices = current ? ["Enabled", "Disabled"] : ["Disabled", "Enabled"];
      const choice = await new Choices(title, choices).show(ctx.ui);
      if (choice !== undefined) return choice === "Enabled";
      return;
    }
    const input = await new TextInput(title, String(current)).show(ctx.ui);
    if (input === undefined) return;
    const value = Number(input);
    if (input && Number.isFinite(value)) return value;
    this.session.presentation.notify(ctx, title + ": enter a number.", "error");
  }
}
