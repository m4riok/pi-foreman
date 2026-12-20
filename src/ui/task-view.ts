import type { ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import { type Component, matchesKey, ScrollView, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Page } from "../api.ts";
import type { Maintenance } from "../tasks.ts";
import { commandRow, descriptionPreview, frame } from "./popup.ts";

type Action = Maintenance | "LINK" | "UNLINK";
export interface ManagementCommand {
  action: Action;
  label: string;
  enabled: boolean;
  warning?: boolean;
}
interface Selection { action: Action; artifact: number }

export function taskView(ui: ExtensionUIContext, info: (theme: Theme, width: number) => string[], deliverables: Page[],
  commands: ManagementCommand[], previous?: Selection, pages: Page[] = []) {
  const hasContent = ({ content }: Page) => typeof content === "string" ? content.trim().length > 0 : content !== undefined;
  const enabled = commands.filter(command => command.enabled);
  return ui.custom<Selection | undefined>((tui, theme, _keys, done) => {
    const tabs = ["Artifacts", "Task Management", ...(pages.length ? ["Inspection Pages"] : [])];
    let category = previous ? 1 : 0;
    let managing = !!previous;
    let artifacts = deliverables;
    let command = Math.max(0, enabled.findIndex(c => c.action === previous?.action));
    let selected = previous?.artifact ?? Math.max(0, artifacts.findIndex(hasContent));
    const positions = [selected, 0, Math.max(0, pages.findIndex(hasContent))];
    let document: string | Component | undefined;
    let revealSelection = true;
    const dim = (text: string) => theme.fg("dim", text);
    function open(artifact: Page, raw = false) {
      const { content } = artifact;
      if (artifact.render && !raw) document = artifact.render(theme);
      else document = typeof content === "string" ? content : JSON.stringify(content, null, 2);
      scroll.scrollToStart();
    }
    const scroll = new ScrollView({
      invalidate() {
        if (typeof document === "object") document.invalidate();
      },
      render(width) {
        if (typeof document === "string") return wrapTextWithAnsi(document, width);
        if (document) return document.render(width);
        const lines = info(theme, width);
        const tab = (label: string, active: boolean) => active ? theme.bold(theme.fg("accent", label)) : dim(label);
        lines.push(dim("─".repeat(width)), ...wrapTextWithAnsi(tabs.map((label, i) => tab(label, i === category)).join(dim("  │  ")), width));
        if (managing) {
          for (const item of commands) lines.push(commandRow(theme, item.label, item.enabled, item === enabled[command], item.warning));
          return lines;
        }
        if (!artifacts.length) lines.push(dim("  No artifacts declared"));
        for (const [index, artifact] of artifacts.entries()) {
          if (!hasContent(artifact)) {
            const cursor = index === selected ? theme.fg("accent", "❯ ") : "  ";
            lines.push(cursor + theme.style(`✕  ${artifact.label}`, { fg: "borderMuted", dim: true }));
            continue;
          }
          const label = index === selected
            ? theme.bold(theme.fg("accent", `  ❯  ${artifact.label}`)) : `     ${artifact.label}`;
          lines.push(label);
        }
        return lines;
      },
    }, { scrollbar: "hidden" });
    return {
      invalidate() { scroll.invalidate(); },
      handleInput(data) {
        const artifact = artifacts[selected];
        if (matchesKey(data, "escape")) {
          if (document === undefined) return done(undefined);
          document = undefined;
          revealSelection = true;
          scroll.scrollToStart();
        } else if (document === undefined && matchesKey(data, "tab")) {
          positions[category] = selected;
          category = (category + 1) % tabs.length;
          managing = category === 1;
          artifacts = category === 2 ? pages : deliverables;
          selected = positions[category];
          revealSelection = true;
          scroll.scrollToStart();
        } else if (document !== undefined && artifact.render && matchesKey(data, "r")) {
          open(artifact, typeof document !== "string");
        } else if (matchesKey(data, "pageUp")) scroll.scrollBy(-scroll.viewportHeight);
        else if (matchesKey(data, "pageDown")) scroll.scrollBy(scroll.viewportHeight);
        else {
          const move = matchesKey(data, "down") ? 1 : matchesKey(data, "up") ? -1 : 0;
          if (managing) {
            if (matchesKey(data, "enter")) return done({ action: enabled[command].action, artifact: positions[0] });
            if (move) {
              command = (command + move + enabled.length) % enabled.length;
              revealSelection = true;
            }
          } else if (document !== undefined || !artifacts.length) scroll.scrollBy(move);
          else if (move) {
            selected = (selected + move + artifacts.length) % artifacts.length;
            revealSelection = true;
          } else if (matchesKey(data, "enter") && hasContent(artifact)) open(artifact);
        }
        tui.requestRender();
      },
      render(width) {
        const inner = Math.max(1, width - 4);
        const artifact = artifacts[selected];
        const viewing = document !== undefined;
        const lines = scroll.render(inner);
        const preview = !viewing && !managing && artifact ? [
          dim("─".repeat(inner)), theme.bold(artifact.label),
          ...descriptionPreview(artifact.description, inner).map(line => theme.fg("muted", line)),
        ] : [];
        const height = Math.max(1, tui.terminal.rows - 8 - preview.length);
        scroll.updateLayout(lines.length, height, () => tui.requestRender());
        if (revealSelection && !viewing && (managing || artifact)) {
          const index = managing ? lines.length - commands.length + commands.indexOf(enabled[command])
            : lines.length - artifacts.length + selected;
          if (index < scroll.scrollTop) scroll.scrollTo(index);
          else if (index >= scroll.scrollTop + height) scroll.scrollTo(index - height + 1);
          revealSelection = false;
        }
        const visible = lines.slice(scroll.scrollTop, scroll.scrollTop + height);
        const title = viewing ? artifact.label : "Task View";
        const toggle = viewing && artifact.render ? (typeof document === "string" ? "   R Rendered" : "   R Raw") : "";
        const action = viewing ? `↑↓ Scroll${toggle}` : managing ? "Tab Switch   ↑↓ Choose   Enter Run"
          : "Tab Switch" + (artifact ? "   ↑↓ Choose" + (hasContent(artifact) ? "   Enter View" : "") : "");
        const page = lines.length > height ? `   PgUp/PgDn   ${scroll.scrollTop + 1}/${lines.length}` : "";
        return frame(theme, width, title, [...visible, ...preview], `${action}${page}   Esc Back`);
      },
    };
  }, { overlay: true, overlayOptions: { width: 90, margin: 1 } });
}
