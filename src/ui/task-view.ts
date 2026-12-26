import { matchesKey, wrapTextWithAnsi, type Component, type OverlayOptions } from "@earendil-works/pi-tui";
import type { Page } from "../api.ts";
import type { Task, Maintenance } from "../engine/task.ts";
import type { Display } from "./display.ts";
import { CommandList } from "./list.ts";
import { Popup } from "./screen.ts";
import { TextPage, Viewport } from "./scroll.ts";
import type { TaskList } from "./task-list.ts";

type Action = Maintenance | "LINK" | "UNLINK";
export interface Selection { action: Action; artifact: number }

class Pages {
  readonly items: Page[];
  index: number;
  constructor(items: Page[], initial?: number) {
    this.items = items;
    this.index = initial ?? Math.max(0, items.findIndex(page => this.available(page)));
  }

  get selected() { return this.items[this.index]; }
  get readable() { return this.selected && this.available(this.selected); }
  private available(page: Page) {
    return typeof page.content === "string" ? !!page.content.trim() : page.content !== undefined;
  }

  move(by: number) { this.index = (this.index + by + this.items.length) % this.items.length; }

  rows(display: Display) {
    if (!this.items.length) return [display.dim("  No artifacts declared")];
    return this.items.map((page, index) => {
      if (this.available(page)) return display.command(page.label, true, this.index === index);
      const prefix = this.index === index ? display.accent("❯ ") : "  ";
      return prefix + display.theme.style("✕  " + page.label, { fg: "borderMuted", dim: true });
    });
  }
}

class TaskContents implements Component {
  readonly artifacts: Pages;
  readonly inspection: Pages;
  readonly commands: CommandList<Action>;
  private readonly inventory: TaskList;
  private readonly task: Task;
  private readonly tabs = ["Artifacts", "Task Management"];
  private tab: number;
  private readonly display: Display;
  row = 0;

  constructor(display: Display, inventory: TaskList, task: Task, artifacts: Page[], pages: Page[], prior?: Selection) {
    this.display = display;
    this.inventory = inventory;
    this.task = task;
    this.artifacts = new Pages(artifacts, prior?.artifact);
    this.inspection = new Pages(pages);
    if (pages.length) this.tabs.push("Inspection Pages");
    this.tab = prior ? 1 : 0;
    const { linked, available } = inventory.relatives(task.id);
    this.commands = new CommandList<Action>([
      { value: "ABANDONED", label: "Abandon Task", enabled: task.status === "ACTIVE" && !task.retired, warning: true },
      { value: "REOPEN", label: "Reopen Task", enabled: task.status === "ABANDONED" && !task.retired },
      { value: "COMPLETE", label: "Mark Task Complete", enabled: inventory.canComplete(task) },
      { value: "LINK", label: "Link Task", enabled: available.length > 0 },
      { value: "UNLINK", label: "Manage Links", enabled: linked.length > 0 },
      { value: "DELETE", label: "Delete Task", enabled: true, warning: true },
    ], prior?.action);
  }

  get managing() { return this.tab === 1; }
  get pages() { return this.tab === 2 ? this.inspection : this.artifacts; }
  get page() { return this.managing ? undefined : this.pages.selected; }
  next() { this.tab = (this.tab + 1) % this.tabs.length; }
  move(by: number) {
    if (this.managing) this.commands.move(by);
    else this.pages.move(by);
  }

  invalidate() {}

  render(width: number) {
    const { display } = this;
    const header = this.inventory.info(this.task, display, width, true);
    const tabs = this.tabs.map((label, index) => index === this.tab ? display.highlight(label) : display.dim(label));
    header.push(display.rule(width), ...wrapTextWithAnsi(tabs.join(display.dim("  │  ")), width));
    this.row = header.length + (this.managing ? this.commands.row : this.pages.index);
    return header.concat(this.managing ? this.commands.render(display) : this.pages.rows(display));
  }
}

export class TaskView extends Popup<Selection | undefined> {
  private readonly inventory: TaskList;
  private readonly task: Task;
  private readonly artifacts: Page[];
  private readonly pages: Page[];
  private readonly prior?: Selection;
  private menu!: TaskContents;
  private viewport!: Viewport;
  private document?: Page;
  private raw = false;
  private fullScreen = false;
  private reveal = true;

  constructor(inventory: TaskList, task: Task, artifacts: Page[], pages: Page[], prior?: Selection) {
    super();
    this.inventory = inventory;
    this.task = task;
    this.artifacts = artifacts;
    this.pages = pages;
    this.prior = prior;
  }

  private get viewingArtifact() { return !!this.document && this.menu.pages === this.menu.artifacts; }
  protected override get sideBorders() { return !this.fullScreen; }

  protected override get overlayOptions(): OverlayOptions {
    // Pi keeps this options object for the lifetime of the overlay and reads it on each layout.
    const view = this;
    return {
      get width() { return view.fullScreen ? "100%" as const : 90; },
      get margin() { return view.fullScreen ? { top: 1, bottom: 1 } : 1; },
    };
  }

  protected override mount() {
    this.menu = new TaskContents(this.display, this.inventory, this.task, this.artifacts, this.pages, this.prior);
    this.viewport = new Viewport(this.menu);
  }

  override invalidate() { this.viewport.invalidate(); }
  protected get title() { return this.document?.label ?? "Task View"; }

  private showPage(page: Page, raw = false) {
    this.document = page;
    this.raw = raw;
    const content = page.content;
    const component = page.render && !raw ? page.render(this.theme)
      : new TextPage(typeof content === "string" ? content : JSON.stringify(content, null, 2));
    this.viewport = new Viewport(component);
  }

  protected input(data: string) {
    if (matchesKey(data, "escape")) {
      if (!this.document) return this.done(undefined);
      this.document = undefined;
      this.fullScreen = false;
      this.viewport = new Viewport(this.menu);
      this.reveal = true;
    } else if (this.document?.render && matchesKey(data, "r")) this.showPage(this.document, !this.raw);
    else if (this.viewingArtifact && matchesKey(data, "f")) this.fullScreen = !this.fullScreen;
    else if (this.document || this.page(data)) this.viewport.move(this.direction(data), this.page(data));
    else if (matchesKey(data, "tab")) {
      this.menu.next();
      this.viewport.reset();
      this.reveal = true;
    } else if (this.menu.managing && matchesKey(data, "enter")) {
      this.done({ action: this.menu.commands.selected.value, artifact: this.menu.artifacts.index });
    } else if (!this.menu.managing && !this.menu.page) this.viewport.move(this.direction(data), 0);
    else if (this.direction(data)) {
      this.menu.move(this.direction(data));
      this.reveal = true;
    } else if (matchesKey(data, "enter") && this.menu.pages.readable) this.showPage(this.menu.pages.selected);
  }

  protected body(width: number) {
    const page = !this.document && this.menu.page;
    const footer = page ? [this.display.rule(width), this.theme.bold(page.label), ...this.display.preview(page.description, width)] : [];
    const height = Math.max(1, this.rows - 8 - footer.length);
    if (this.reveal && !this.document && (page || this.menu.managing)) {
      this.viewport.focus(() => this.menu.row);
      this.reveal = false;
    }
    return this.viewport.layout(this.tui, width, height).concat(footer);
  }

  protected get hint() {
    const { length, height, top } = this.viewport;
    const page = length > height ? `   PgUp/PgDn   ${top + 1}/${length}` : "";
    if (this.document) {
      const mode = this.document.render ? (this.raw ? "   R Rendered" : "   R Raw") : "";
      const size = this.viewingArtifact ? (this.fullScreen ? "   F Restore" : "   F Full screen") : "";
      return "↑↓ Scroll" + mode + size + page + "   Esc Back";
    }
    let action = "Tab Switch";
    if (this.menu.managing) action += "   ↑↓ Choose   Enter Run";
    else if (this.menu.page) action += "   ↑↓ Choose" + (this.menu.pages.readable ? "   Enter View" : "");
    return action + page + "   Esc Back";
  }
}
