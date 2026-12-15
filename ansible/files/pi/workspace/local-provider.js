// Pi replaces the entire model list on registration. Collect both extensions
// synchronously on the current Pi event bus, regardless of their load order.
export function registerLocalModels(pi, models, streamSimple) {
  const channel = "dotfiles:collect-local-models";
  pi.events.on(channel, add => add(models, streamSimple));
  function register() {
    const handlers = new Map();
    const catalog = [];
    pi.events.emit(channel, (entries, handler) => {
      for (const entry of entries) {
        handlers.set(entry.id, handler);
        catalog.push(entry);
      }
    });
    pi.registerProvider("local-cli", {
      name: "Local integrations", baseUrl: "http://localhost", api: "local-cli", apiKey: "cli-managed",
      models: catalog,
      streamSimple(model, context, options) {
        return handlers.get(model.id)(model, context, options);
      },
    });
  }
  register();
  return register;
}
