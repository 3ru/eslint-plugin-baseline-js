import type { Rule } from "eslint";
import { expect, it } from "vitest";
import { combineListeners } from "../../src/utils/listeners";

it("runs every listener of an event in source order with the event's arguments", () => {
  const calls: unknown[][] = [];
  const record =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
    };
  const listeners = combineListeners([
    { onCodePathEnd: record("first") },
    { Identifier: record("only") },
    { onCodePathEnd: record("second") },
    { onCodePathEnd: record("third") },
  ] satisfies Rule.RuleListener[]) as Record<string, (...args: unknown[]) => void>;

  listeners.onCodePathEnd("path", "node");
  listeners.Identifier("node");

  expect(calls).toEqual([
    ["first", "path", "node"],
    ["second", "path", "node"],
    ["third", "path", "node"],
    ["only", "node"],
  ]);
});
