import { describe, expect, it } from "vitest";
import { lintWithBaseline, reportingPolicyFor } from "./helpers";

async function reports(feature: string, code: string) {
  const options = { includeWebApis: { preset: "safe" }, includeJsBuiltins: { preset: "safe" } };
  const messages = await lintWithBaseline(code, reportingPolicyFor(feature), {}, options);
  return messages.filter((message) => message.endsWith(`Feature ID: ${feature}.`)).length;
}

describe("a reference that a statement only tests", () => {
  it.each([
    ["globalthis", 'typeof globalThis === "undefined";'],
    ["temporal", 'if (typeof Temporal === "object") {}'],
    ["weak-references", "typeof WeakRef;"],
    ["proxy-reflect", "typeof Reflect;"],
    ["is-error", "delete Error.isError;"],
    ["object-hasown", "typeof Object?.hasOwn;"],
    ["arguments-callee", "function act() { typeof arguments.callee; }"],
    ["functions-caller-arguments", "function act() { delete act.caller; }"],
    ["iterator-methods", "typeof Iterator.prototype.join;"],
    ["array-group", 'if (typeof Object.groupBy !== "function") Object.groupBy = () => ({});'],
  ])("%s stays silent for %s", async (feature, code) => {
    expect(await reports(feature, code)).toBe(0);
  });

  it.each([
    ["globalthis", "typeof globalThis.name;"],
    ["globalthis", "typeof cache[globalThis];"],
    ["temporal", "typeof globalThis.Temporal.Now;"],
    ["temporal", 'typeof Temporal["Now"];'],
    ["temporal", 'Temporal["Now"].instant();'],
    ["proxy-reflect", "typeof Reflect.ownKeys;"],
    ["weak-references", "typeof new WeakRef({});"],
    ["is-error", "typeof Error.isError(1);"],
    ["object-hasown", "typeof Object.hasOwn.call({}, 1);"],
    ["functions-caller-arguments", "function act() { typeof act.caller.name; }"],
    ["array-group", "typeof Object.groupBy([], () => 1);"],
    ["object-object", "typeof cache?.name;"],
    ["class-syntax", "typeof class {};"],
    ["bigint", "typeof 1n;"],
    ["template-literals", "typeof `a`;"],
  ])("%s gets a report for what the operand evaluates: %s", async (feature, code) => {
    expect(await reports(feature, code)).toBe(1);
  });
});
