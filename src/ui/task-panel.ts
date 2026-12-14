import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, ScrollView, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Interaction } from "../api.ts";
import type { Snapshot } from "../pi/session.ts";

export function pending({ active }: Snapshot): Interaction | undefined {
  for (const feature of active.features) {
    const request = feature.decision?.(active.ctx);
    if (request) return request;
  }
  return active.interactions[0];
}

export function sections({ task, workflow, active }: Snapshot) {
  const pages: Record<string, string> = {
    Task: `${task.title}\n${task.description}\n\n${workflow.name} / ${task.position.join(" / ")}\n${task.id}`,
  };
  for (const feature of active.features) Object.assign(pages, feature.display?.(active.ctx));
  return pages;
}

export function panel(ui: ExtensionUIContext, view: Snapshot) {
  return showPages(ui, sections(view), pending(view));
}

export async function showPages(ui: ExtensionUIContext, content: Record<string, string>, request?: Interaction): Promise<string | undefined> {
  const pages = Object.entries(content);
  if (request) pages.unshift([request.title, request.text]);
  const options = Object.entries(request?.choices ?? {});
  return ui.custom<string | undefined>((tui, theme, _keys, done) => {
    let page = 0;
    let choice = 0;
    const scroll = new ScrollView({
      render: width => wrapTextWithAnsi(pages[page][1], width), invalidate() {},
    }, { scrollbar: "hidden" });
    return {
      invalidate() {},
      render(width) {
        const lines = scroll.render(width);
        const buttons = options.map(([, label], i) => i === choice ? theme.fg("accent", `[${label}]`) : label);
        const footer = [
          ...(buttons.length ? wrapTextWithAnsi(buttons.join("   "), width) : []),
          truncateToWidth(`← → sections   ↑ ↓ scroll   ${buttons.length ? "Tab / Enter decide   " : ""}Esc close`, width),
        ];
        const height = Math.max(1, tui.terminal.rows - footer.length - 6);
        scroll.updateLayout(lines.length, height, () => tui.requestRender());
        const header = `${page + 1}/${pages.length}  ${pages[page][0]}   ${scroll.scrollTop + 1}/${lines.length}`;
        return [theme.fg("accent", truncateToWidth(header, width)),
          ...lines.slice(scroll.scrollTop, scroll.scrollTop + height), ...footer];
      },
      handleInput(data: string) {
        if (matchesKey(data, "escape")) return done(undefined);
        if (matchesKey(data, "enter") && options.length) return done(options[choice][0]);
        if (matchesKey(data, "tab") && options.length) choice = (choice + 1) % options.length;
        if (matchesKey(data, "left") || matchesKey(data, "right")) {
          page = (page + (matchesKey(data, "left") ? -1 : 1) + pages.length) % pages.length;
          scroll.scrollToStart();
        }
        if (matchesKey(data, "up")) scroll.scrollBy(-1);
        if (matchesKey(data, "down")) scroll.scrollBy(1);
        if (matchesKey(data, "pageUp")) scroll.scrollBy(-scroll.viewportHeight);
        if (matchesKey(data, "pageDown")) scroll.scrollBy(scroll.viewportHeight);
        tui.requestRender();
      },
    };
  });
}
