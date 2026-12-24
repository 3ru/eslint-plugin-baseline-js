import type { Rule } from "eslint";

type Listener = (...args: unknown[]) => void;

export function combineListeners(sources: readonly Rule.RuleListener[]): Rule.RuleListener {
  const byEvent = new Map<string, Listener[]>();
  for (const source of sources) {
    // SAFETY: a rule listener maps each event to a function; the event decides its parameters.
    for (const [event, listener] of Object.entries(source as Record<string, Listener>)) {
      const listeners = byEvent.get(event);
      if (listeners) listeners.push(listener);
      else byEvent.set(event, [listener]);
    }
  }
  return Object.fromEntries(
    Array.from(byEvent, ([event, listeners]) => [
      event,
      listeners.length === 1
        ? listeners[0]
        : (...args: unknown[]) => {
            for (const listener of listeners) listener(...args);
          },
    ]),
  );
}
