import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { measurements, qwenId } from "./workspace/benchmarks.js";
import { adaptiveChoices, availableRoutes, createFailover } from "./workspace/routing.js";
import { registerLocalModels } from "./workspace/local-provider.js";

export default function (pi) {
  pi.registerFlag("no-judge", { type: "boolean", description: "Skip Jev model selection" });
  // Pi can retain a provider across reloads. Bind it to the new session
  // before dispatch, and never retain the guarded extension context.
  let session;
  pi.on("session_start", (_, ctx) => {
    session = {
      registry: ctx.modelRegistry, ui: ctx.mode === "tui" ? ctx.ui : undefined,
      failover: createFailover(),
    };
    register();
  });
  pi.on("session_shutdown", () => { session = undefined; });
  pi.on("model_select", (_, context) => {
    if (context.mode === "tui") context.ui.setStatus("dotfiles-route", undefined);
  });
  const adaptive = {
    type: "chat", id: "adaptive", name: "Adaptive (Jev)", reasoning: true,
    contextWindow: 128000, maxTokens: 16384, input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const register = registerLocalModels(pi, [adaptive], (model, context, options = {}) => {
    const stream = createAssistantMessageEventStream();
    const { messages } = context;
    // Let Pi resolve each destination's credentials. Never forward the wrapper's auth.
    const { apiKey, headers, env, reasoning, signal, ...rest } = options;
    async function dispatch() {
      const current = session;
      if (!current) throw Error("Adaptive session is not active.");
      const { registry, ui, failover, active } = current;
      const routes = availableRoutes(registry.getAvailable());
      const previous = messages.findLast(m => m.role === "assistant");
      const continuing = messages.at(-1)?.role !== "user";
      const matches = r => r.model.provider === previous?.provider && r.model.id === previous.model;
      let choices;
      if (continuing && active?.some(matches)) {
        choices = active.filter(matches).concat(active.filter(r => !matches(r)));
      } else if (continuing) {
        choices = Array.from(routes.values()).filter(matches).slice(0, 1);
      } else {
        ui?.setStatus("dotfiles-route", undefined);
        choices = await adaptiveChoices(routes, messages, reasoning, measurements(getAgentDir()), signal);
      }
      if (!choices.length) {
        const first = Array.from(routes).find(([id]) => id !== qwenId);
        if (!first) throw Error("No available adaptive models. Check /login and /model.");
        choices = [first[1]];
      }
      signal?.throwIfAborted();
      if (session !== current) throw Error("Adaptive session changed during routing.");
      current.active = choices;
      let selected;
      await failover(choices, ({ model: target, effort, id }) => {
        selected = id;
        ui?.setStatus("dotfiles-route", target.provider + "/" + target.id);
        return registry.streamSimple(target, context, {
          ...rest, signal, reasoning: target.reasoning ? effort ?? reasoning : undefined,
        });
      }, event => {
        // Pi stores the wrapper's thinking level. Gemini uses one model ID for
        // several tiers, so keep the successful route on its own session branch.
        if (event.type === "done" && selected) event.message.adaptiveChoice = selected;
        stream.push(event);
      }, signal);
    }
    dispatch().catch(error => {
      const reason = signal?.aborted ? "aborted" : "error";
      stream.push({ type: "error", reason, error: {
        role: "assistant", api: model.api, provider: model.provider, model: model.id,
        timestamp: Date.now(), content: [], stopReason: reason, errorMessage: error.message,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...adaptive.cost, total: 0 } },
      } });
    }).finally(() => stream.end());
    return stream;
  });
}
