import { providerIcon } from "./workspace/provider-icon.mjs";
import { execFile } from "node:child_process";
import { basename } from "node:path";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

const clean = text => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");
function count(n) {
  if (n == null) return "?";
  if (n < 1000) return String(n);
  if (n < 10000) return (n / 1000).toFixed(1) + "k";
  return n < 1e6 ? Math.round(n / 1000) + "k" : (n / 1e6).toFixed(1) + "M";
}
const color = (rgb, text) => "\x1b[38;2;" + rgb + "m" + text + "\x1b[39m";
const separator = color("133;144;160", "  ");

function usage(ctx) {
  let cache = 0, cost = 0, unpriced = false;
  for (const entry of ctx.sessionManager.getBranch()) {
    const m = entry.message;
    if (m?.role !== "assistant" || !m.usage) continue;
    cache += m.usage.cacheRead ?? 0;
    cost += m.usage.cost?.total ?? 0;
    if (m.provider === "local-cli") unpriced = true;
  }
  return { ...ctx.getContextUsage(), cache, cost, unpriced };
}

export default function (pi) {
  let refreshGit;
  pi.on("agent_end", () => refreshGit?.());
  pi.on("session_start", (_, ctx) => {
    if (ctx.mode !== "tui") return;
    let data, changes = "", leaf, stats;
    ctx.ui.setFooter((tui, theme, footer) => {
      data = footer;
      let sequence = 0;
      refreshGit = () => {
        const request = ++sequence;
        execFile("git", ["--no-optional-locks", "status", "--porcelain", "-z"],
          { cwd: ctx.cwd, timeout: 2500 }, (error, output) => {
            if (request !== sequence) return;
            const totals = [0, 0, 0];
            const files = error ? [] : output.split("\0");
            for (let i = 0; i < files.length; i++) {
              const code = files[i].slice(0, 2);
              if (!code) continue;
              if (code === "??") totals[2]++;
              else {
                if (code[0] !== " ") totals[0]++;
                if (code[1] !== " ") totals[1]++;
                if (/[RC]/.test(code)) i++;
              }
            }
            changes = totals.map((n, i) => n ? " " + "+!?"[i] + n : "").join("");
            tui.requestRender();
          });
      };
      const unsubscribe = footer.onBranchChange(refreshGit);
      refreshGit();
      return {
        dispose() { sequence++; unsubscribe(); refreshGit = undefined; },
        invalidate() {},
        render(width) {
          const statuses = [...footer.getExtensionStatuses()].filter(([key]) => key !== "dotfiles-route").map(([, value]) => value).join(" ");
          return statuses ? [truncateToWidth(statuses, width)] : [];
        },
      };
    });
    ctx.ui.setWidget("dotfiles-status", () => ({
      invalidate() { stats = undefined; },
      render(width) {
        const [provider, id] = data?.getExtensionStatuses().get("dotfiles-route")?.split("/") ?? [];
        const adaptive = ctx.model?.provider === "local-cli" && ctx.model.id === "adaptive";
        const model = adaptive && id
          ? { provider, id, name: id } : ctx.model;
        const key = [ctx.sessionManager.getLeafId(), model?.provider, model?.id].join("/");
        if (!stats || leaf !== key) {
          stats = usage(ctx);
          leaf = key;
        }
        const branch = data?.getGitBranch();
        const level = pi.getThinkingLevel() ?? "off";
        const pct = stats.percent == null ? "?" : stats.percent.toFixed(1) + "%";
        const price = stats.unpriced || model?.provider === "local-cli" ? "$—" : "$" + stats.cost.toFixed(2);
        const icon = providerIcon(model) + " ";
        const label = adaptive ? (id ? "Adaptive (" + clean(id) + ")" : "Adaptive")
          : clean(model?.name || model?.id || "No model");
        const modelLabel = limit => adaptive && id && limit > 12
          ? "Adaptive (" + truncateToWidth(clean(id), limit - 11, "…") + ")"
          : truncateToWidth(label, limit, "…");
        const path = clean(basename(ctx.cwd) || "/");
        const git = branch && clean(branch);
        const line = (limit, pathLimit, compact) => [
          color("239;157;185", icon + modelLabel(limit)),
          color("194;167;242", (compact ? "" : "think:") + level),
          color("82;200;189", " " + truncateToWidth(path, pathLimit, "…")),
          git && color("239;193;112", " " + truncateToWidth(git, Math.min(limit, 28), "…") + changes),
          color(stats.percent >= 90 ? "255;115;112" : "185;193;205", " " +
            (compact ? pct : count(stats.tokens) + "/" + count(stats.contextWindow) + " (" + pct + ")")),
          !compact && color("185;193;205", " →" + count(stats.cache)),
          price,
        ].filter(Boolean).join(separator);
        for (const args of [[48, 28], [40, 12], [32, 10], [40, 8, true], [32, 8, true], [22, 8, true], [14, 8, true], [8, 6, true]]) {
          const row = line(...args);
          if (visibleWidth(row) <= width) return [row];
        }
        return [truncateToWidth(icon + label + " · " + pct, width)];
      },
    }), { placement: "aboveEditor" });
  });
}
