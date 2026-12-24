import { ScrollView, type Component, type TUI, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export class TextPage implements Component {
  private readonly text: string;

  constructor(text: string) { this.text = text; }
  invalidate() {}
  render(width: number) { return wrapTextWithAnsi(this.text, width); }
}

export class Viewport {
  private readonly view: ScrollView;
  private reveal?: () => number;
  length = 0;

  constructor(content: Component) {
    this.view = new ScrollView(content, { scrollbar: "hidden" });
  }

  invalidate() { this.view.invalidate(); }
  reset() { this.view.scrollToStart(); }
  get top() { return this.view.scrollTop; }
  get height() { return this.view.viewportHeight; }
  move(lines: number, pages: number) { this.view.scrollBy(lines + pages * this.height); }
  focus(row: () => number) { this.reveal = row; }

  layout(tui: TUI, width: number, height: number) {
    const lines = this.view.render(width);
    this.length = lines.length;
    this.view.updateLayout(lines.length, height, () => tui.requestRender());
    if (this.reveal !== undefined) {
      const row = this.reveal();
      if (row < this.top) this.view.scrollTo(row);
      if (row >= this.top + height) this.view.scrollTo(row - height + 1);
      this.reveal = undefined;
    }
    return lines.slice(this.top, this.top + height);
  }
}
