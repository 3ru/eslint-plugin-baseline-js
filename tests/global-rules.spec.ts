import typescriptParser from "@typescript-eslint/parser";
import { Linter } from "eslint";
import { describe, expect, it } from "vitest";
import plugin from "../src";
import { markReports, withoutMarks } from "./utils/marks";
import { reportingPolicyFor } from "./utils/policy";

const rules = [
  {
    rule: "no-temporal",
    featureId: "temporal",
    uses: [
      "const T = «Temporal»; T.Now.instant();",
      "const { PlainDate } = «Temporal»; PlainDate.from(text); new PlainDate(2020, 1, 1);",
      "const { «Temporal»: T } = window; T.PlainDate.from(text);",
      "«Temporal».PlainDate.from(text); «globalThis.Temporal».Duration.from(text);",
      "run(«Temporal»);",
      "if («window.Temporal») run();",
      "typeof «Temporal».PlainDate; typeof «Temporal»['PlainDate'];",
      "if (typeof Temporal === 'undefined') window.Temporal = polyfill; «Temporal».PlainDate.from(text);",
      "window.dates = polyfill; Object.assign(state, changes); run(«Temporal»);",
      "for (const name in changes) state[name] = changes[name]; const { Now } = «Temporal»;",
      "calendar.Temporal = polyfill; const { PlainDate } = «Temporal»;",
      "if (mock) delete window.Temporal; «Temporal».PlainDate.from(text);",
      "const dates = Temporal; delete self.Temporal; window.Temporal = dates; «Temporal».PlainDate.from(text);",
    ],
    lookalikes: [
      "typeof Temporal; typeof window.Temporal; delete window.Temporal;",
      "window.Temporal = polyfill; const { PlainDate } = Temporal; run(Temporal);",
      "window.Temporal = polyfill; Temporal.Now.instant(); Temporal[kind].from(text);",
      "window.Temporal = polyfill; run(); value instanceof Temporal['PlainDate'];",
      "async function load(run) { window.Temporal = polyfill; await run(); Temporal.PlainDate; }",
      "if (typeof Temporal === 'undefined') window.Temporal = polyfill; run(Temporal);",
      "Object.assign(window, polyfills); const { PlainDate } = Temporal;",
      "for (const name in polyfills) self[name] = polyfills[name]; const { Now } = Temporal;",
      "function install(root) { Object.assign(root, polyfills); } install(globalThis); run(Temporal);",
      "(function (root) { root[name] = polyfill; })(this); const { PlainDate } = Temporal;",
      "const T = { PlainDate: class {} }; new T.PlainDate();",
      "import { Temporal } from './temporal.js'; const { PlainDate } = Temporal; new PlainDate();",
      "const { Temporal } = calendar; Temporal.PlainDate.from(text);",
      "const calendar = { Temporal: 1 }; calendar.Temporal;",
      "delete window.Temporal; self.Temporal ??= polyfill; Temporal.Now.instant();",
    ],
  },
  {
    rule: "no-math-sum-precise",
    featureId: "math-sum-precise",
    uses: [
      "const M = Math; M.«sumPrecise»([1]);",
      "const { «sumPrecise»: sum } = Math; sum([1]); sum([2]);",
      "const sum = Math.«sumPrecise»; sum([1]);",
      "Math[«'sumPrecise'»]([1]);",
      "if (!Math.«sumPrecise») Math.sumPrecise = sum; Math.«sumPrecise»([1]);",
      "if (mock) delete Math.sumPrecise; Math.«sumPrecise»([1]);",
      "const sum = Math.«sumPrecise»; delete Math.sumPrecise; Math.sumPrecise = sum; Math.«sumPrecise»([1]);",
      "Object.freeze(Math); Reflect.deleteProperty(Math, 'sumPrecise'); Math.«sumPrecise»([1]);",
      "const M = Math; delete window.Math; M.«sumPrecise»([1]);",
    ],
    lookalikes: [
      "const M = Math; M.max(1, 2); const { max } = Math;",
      "const M = { sumPrecise() {} }; M.sumPrecise([1]);",
      "function total(Math) { const { sumPrecise } = Math; return sumPrecise; }",
      "typeof Math.sumPrecise; delete Math.sumPrecise;",
      "Math.sumPrecise = sum; const { sumPrecise } = Math; const M = Math; M.sumPrecise([1]);",
      "Math.sumPrecise = sum; Math.sumPrecise([1]);",
      "Object.assign(Math, shims); const { sumPrecise } = Math;",
      "delete Math.sumPrecise; Math.sumPrecise ??= sum; Math.sumPrecise?.([1]);",
      "Reflect.deleteProperty(Math, 'sumPrecise'); Math.sumPrecise?.([1]);",
      "delete self.Math; window.Math ??= { sumPrecise: sum }; Math.sumPrecise([1]);",
    ],
  },
  {
    rule: "no-atomics-pause",
    featureId: "atomics-pause",
    uses: [
      "const A = Atomics; A.«pause»();",
      "const { «pause» } = Atomics; pause();",
      "const { «pause»: wait = run } = self.Atomics; wait();",
    ],
    lookalikes: ["const { pause } = player; pause();", "const { load } = Atomics; load(list, 0);"],
  },
  {
    rule: "no-bigint64array",
    featureId: "bigint64array",
    uses: [
      "const Wide = «BigInt64Array»; new Wide(1);",
      "const { «BigUint64Array»: Wide } = globalThis; new Wide(1);",
      "value instanceof «BigInt64Array»;",
    ],
    lookalikes: [
      "import { BigInt64Array } from './arrays.js'; const Wide = BigInt64Array; new Wide(1);",
      "if (typeof BigUint64Array === 'undefined') run();",
      "delete globalThis.BigInt64Array; self.BigInt64Array ||= class {}; new BigInt64Array(1);",
    ],
  },
] as const;

function mark(
  code: string,
  entry: Linter.RulesRecord,
  featureId?: string,
  languageOptions: Linter.LanguageOptions = {},
) {
  const messages = new Linter().verify(code, {
    languageOptions,
    plugins: { "baseline-js": { rules: plugin.rules } },
    rules: entry,
  } as Linter.Config);
  expect(messages.filter(({ fatal }) => fatal)).toEqual([]);
  const reports = messages.filter(
    ({ message }) => !featureId || message.endsWith(`ID: ${featureId}.`),
  );
  return markReports(code, reports);
}

describe.each(rules)("$rule", ({ rule, featureId, uses, lookalikes }) => {
  const available = reportingPolicyFor(featureId);

  it.each([...uses, ...lookalikes])("reports each read once: %s", (expected) => {
    const code = withoutMarks(expected);
    expect(mark(code, { [`baseline-js/${rule}`]: "error" })).toBe(expected);
    for (const includeJsBuiltins of [false, { preset: "safe" }]) {
      const options = { available, includeJsBuiltins };
      expect(mark(code, { "baseline-js/use-baseline": ["error", options] }, featureId)).toBe(
        expected,
      );
    }
  });
});

describe("global reads that es-x also checks", () => {
  it.each([
    ["Object.defineProperty(Object, 'hasOwn', { writable: false });", true],
    ["Reflect.defineProperty(Object, 'hasOwn', {});", true],
    [
      "Object.defineProperties(Object, { hasOwn: { configurable: false } }); Reflect.deleteProperty(Object, 'hasOwn');",
      true,
    ],
    [
      "Reflect.defineProperty(Object, 'hasOwn', { writable: false }); Reflect.set(Object, 'hasOwn', shim);",
      true,
    ],
    ["Object.defineProperty(Object, 'hasOwn', { enumerable: true }); Object.hasOwn = shim;", false],
    [
      "Object.defineProperty(Object, 'hasOwn', { writable: false }); Reflect.defineProperty(Object, 'hasOwn', { value: shim });",
      false,
    ],
    ["delete Object.hasOwn; Object.defineProperty(Object, 'hasOwn', {});", false],
    ["Object.hasOwn = shim; Object.defineProperty(Object, 'hasOwn', {});", false],
    ["Object.defineProperty(Object, 'hasOwn', { get: () => shim });", false],
    ["Object.defineProperty(Object, 'hasOwn', { set: shim });", false],
    ["Object.defineProperty(Object, 'hasOwn', { value: undefined });", false],
  ])("checks the method left after changing its descriptor in %s", (setup, native) => {
    const feature = "object-hasown";
    for (const includeJsBuiltins of [false, { preset: "safe" }]) {
      const options = { available: reportingPolicyFor(feature), includeJsBuiltins };
      const entry: Linter.RulesRecord = { "baseline-js/use-baseline": ["error", options] };
      const read = includeJsBuiltins ? "Object.«hasOwn»" : "«Object.hasOwn»";
      const expected = `${setup} ${native ? read : "Object.hasOwn"}?.(obj, key);`;
      expect(mark(withoutMarks(expected), entry, feature)).toBe(expected);
    }
  });

  const cases = [
    [
      "bigint",
      "Object.defineProperty(globalThis, 'BigInt', { writable: false }); Reflect.set(self, 'BigInt', shim); «BigInt»(text);",
    ],
    ["bigint", "window.BigInt = parse; BigInt(text); const n = «1n»;"],
    [
      "bigint",
      "delete globalThis.BigInt64Array; self.BigInt64Array ??= class {}; new BigInt64Array(1);",
    ],
    ["bigint", "const parse = «BigInt»; window.BigInt = Number; parse(text); BigInt(text);"],
    ["bigint", "if (mock) window.BigInt = parse; «BigInt»(text);"],
    [
      "bigint",
      "const saved = «BigInt»; window.BigInt = parse; window.BigInt = saved; «BigInt»(text);",
    ],
    ["bigint", "delete other.BigInt; «BigInt»(text);"],
    ["bigint", "Object.freeze(window); Reflect.deleteProperty(window, 'BigInt'); «BigInt»(text);"],
    ["shared-memory", "self.SharedArrayBuffer = ArrayBuffer; new SharedArrayBuffer(2);"],
    ["proxy-reflect", "window.Reflect = { get() {} }; Reflect.get(obj, key);"],
    ["proxy-reflect", "window.Proxy = class {}; new Proxy({}, {});"],
    ["object-hasown", "Object.hasOwn = check; Object.hasOwn(obj, key);"],
    [
      "object-hasown",
      "Reflect.set(Object, 'hasOwn', check); const { hasOwn } = Object; hasOwn(obj, key);",
    ],
    ["object-hasown", "delete Object.hasOwn; Object.hasOwn ??= check; Object.hasOwn(obj, key);"],
    ["atomics-wait-async", "Atomics.waitAsync = wait; Atomics.waitAsync(xs, 0, 1);"],
  ];
  it.each(cases)("does not report an installed replacement for %s in %s", (feature, expected) => {
    for (const includeJsBuiltins of [false, { preset: "safe" }]) {
      const options = { available: reportingPolicyFor(feature), includeJsBuiltins };
      const entry: Linter.RulesRecord = { "baseline-js/use-baseline": ["error", options] };
      expect(mark(withoutMarks(expected), entry, feature)).toBe(expected);
    }
  });
});

const rule = { "baseline-js/no-temporal": "error" } as const;

it("reports an alias with the name of the global once in a script", () => {
  const expected = "const Temporal = «window.Temporal»; Temporal.PlainDate.from(text);";
  const languageOptions = { sourceType: "script" } as const;
  expect(mark(withoutMarks(expected), rule, undefined, languageOptions)).toBe(expected);
});

it("does not report a global that only a type names", () => {
  const parser = typescriptParser as unknown as Linter.Parser;
  const types =
    "let date: Temporal.PlainDate; type All = typeof Temporal; class Day implements Temporal.PlainDate {}";
  expect(mark(types, rule, undefined, { parser })).toBe(types);
  const value = "new («Temporal» as any).PlainDate(2020, 1, 1);";
  expect(mark(withoutMarks(value), rule, undefined, { parser })).toBe(value);
  const own = "(window as any).Temporal = polyfill; (window as any).Temporal.Now.instant();";
  expect(mark(own, rule, undefined, { parser })).toBe(own);
});
