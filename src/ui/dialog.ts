import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Editor, Input, matchesKey, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { Display } from "./display.ts";
import { Popup } from "./screen.ts";

export class Confirmation extends Popup<boolean> {
  private static readonly taskChoices = {
    abandon: ["Abandon task?", "This will mark the task abandoned and keep its history.", "Abandon Task"],
    delete: ["Delete task?", "This permanently deletes the task, its artifacts, history and links. This cannot be undone.", "Delete Task"],
    reopen: ["Reopen task?", "This task was abandoned. Reopen it and resume from the saved step?", "Yes, reopen and resume"],
  } as const;

  readonly title: string;
  readonly hint = "↑↓ Choose    Enter Select    Esc Cancel";
  private readonly subject: string;
  private readonly message: string;
  private readonly accept: string;
  private readonly warning: boolean;
  private confirmed = false;

  constructor(subject: string, title: string, message: string, accept: string, warning = true) {
    super();
    this.subject = subject;
    this.title = title;
    this.message = message;
    this.accept = accept;
    this.warning = warning;
  }

  static task(title: string, action: keyof typeof Confirmation.taskChoices) {
    const [heading, text, label] = this.taskChoices[action];
    return new Confirmation(title, heading, text, label, action !== "reopen");
  }

  protected input(data: string) {
    if (matchesKey(data, "escape")) return this.done(false);
    if (matchesKey(data, "enter")) return this.done(this.confirmed);
    if (this.direction(data) || matchesKey(data, "tab")) this.confirmed = !this.confirmed;
  }

  protected body(width: number) {
    return [
      this.theme.bold(Display.inline(this.subject)), ...wrapTextWithAnsi(this.message, width).map(this.display.muted), "",
      this.display.command(this.warning ? "Cancel" : "No", true, !this.confirmed),
      this.display.command(this.accept, true, this.confirmed, this.warning),
    ];
  }
}

export class TextInput extends Popup<string | undefined> {
  readonly title: string;
  private readonly initial: string;
  private readonly multiline: boolean;
  private field!: Editor | Input;

  constructor(title: string, initial = "", multiline = false) {
    super();
    this.title = title;
    this.initial = initial;
    this.multiline = multiline;
  }

  protected override mount() {
    this.field = this.multiline
      ? new Editor(this.tui, { borderColor: text => this.theme.fg("borderMuted", text), selectList: this.display.listTheme })
      : new Input();
    if (this.field instanceof Editor) this.field.setText(this.initial);
    else this.field.setValue(this.initial);
    this.field.onSubmit = value => this.done(value.trim());
  }

  get focused() { return this.field.focused; }
  set focused(value: boolean) { this.field.focused = value; }
  override invalidate() { this.field.invalidate(); }

  protected get hint() { return (this.multiline ? "Shift+Enter New line   " : "") + "Enter Apply   Esc Cancel"; }
  protected body(width: number) { return this.field.render(width); }

  protected input(data: string) {
    if (matchesKey(data, "escape")) this.done(undefined);
    else this.field.handleInput(data);
  }
}

export class SettingsScreen extends Popup<void> {
  readonly command = "foreman-settings";
  readonly description = "Open Foreman settings";
  readonly title = "Settings";
  readonly hint = "Esc  Close";
  open(ctx: ExtensionContext) { return this.show(ctx.ui); }
  protected body() { return ["", this.display.dim("No settings yet."), ""]; }
  protected input(data: string) { if (matchesKey(data, "escape")) this.done(); }
}
