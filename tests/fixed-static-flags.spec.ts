import { Linter } from "eslint";
import { expect, it } from "vitest";
import plugin from "../src";
import { markReports, withoutMarks } from "./utils/marks";
import { reportingPolicyFor } from "./utils/policy";
import { lintTypedPrograms } from "./utils/typed-fixture";

it.each([
  [
    "async-iterators",
    'Object.defineProperty(Symbol, "asyncIterator", {}); Symbol.«asyncIterator»;',
  ],
  [
    "async-iterators",
    'Object.defineProperty(Symbol, "asyncIterator", { writable: false }); Reflect.set(Symbol, "asyncIterator", shim); Symbol.«asyncIterator»;',
  ],
  [
    "async-iterators",
    'Object.defineProperties(Symbol, { asyncIterator: { configurable: false } }); Reflect.deleteProperty(Symbol, "asyncIterator"); Symbol.«asyncIterator»;',
  ],
  [
    "async-iterators",
    'Reflect.defineProperty(Symbol, "asyncIterator", {}); Symbol.«asyncIterator»;',
  ],
  [
    "explicit-resource-management",
    'const S = Symbol; Object.defineProperty(S, "dispose", { enumerable: false }); Symbol.«dispose»;',
  ],
  ["number", 'Object.defineProperty(Math, "PI", { writable: false }); Math.«PI»;'],
  [
    "async-iterators",
    'Object.freeze(Symbol); Object.defineProperty(Symbol, "asyncIterator", { enumerable: false }); Symbol.«asyncIterator»;',
  ],
  [
    "async-iterators",
    'Object.freeze(Symbol); Object.defineProperty(Symbol, "asyncIterator", { enumerable: true }); Symbol.asyncIterator;',
  ],
  [
    "async-iterators",
    'Object.freeze(Symbol); Object.defineProperty(Symbol, "asyncIterator", { get: undefined }); Symbol.asyncIterator;',
  ],
  [
    "async-iterators",
    'Object.freeze(Symbol); try { Object.defineProperty(Symbol, "asyncIterator", { enumerable: true }); } catch (error) {} Symbol.«asyncIterator»;',
  ],
  [
    "async-iterators",
    'Object.freeze(Symbol); Reflect.defineProperty(Symbol, "asyncIterator", { enumerable: true }); Symbol.«asyncIterator»;',
  ],
  ["number", 'Object.defineProperty(Number, "MAX_SAFE_INTEGER", {}); Number.«MAX_SAFE_INTEGER»;'],
  [
    "async-iterators",
    'Object.defineProperty(Symbol, "asyncIterator", { value: shim }); Object.defineProperty(Symbol, "asyncIterator", {}); Symbol.asyncIterator;',
  ],
  [
    "async-iterators",
    'Object.defineProperty(Symbol, "asyncIterator", { value: shim, configurable: true }); Reflect.deleteProperty(Symbol, "asyncIterator"); Object.defineProperty(Symbol, "asyncIterator", {}); Symbol.asyncIterator;',
  ],
  [
    "async-iterators",
    'globalThis.Symbol = {}; Object.defineProperty(Symbol, "asyncIterator", {}); Symbol.asyncIterator;',
  ],
  [
    "notifications",
    'Object.defineProperty(Notification, "permission", { writable: false }); Notification.permission;',
  ],
  ["dom", 'Object.defineProperty(window, "document", { writable: false }); window.document;'],
  ["webgpu", 'Object.defineProperty(navigator, "gpu", {}); navigator.gpu;'],
  ...[
    "writable: true",
    "enumerable: true",
    "configurable: true",
    "get: undefined",
    "set: undefined",
    "value: undefined",
  ].map((field) => [
    "async-iterators",
    `Object.defineProperty(Symbol, "asyncIterator", { ${field} }); Symbol.asyncIterator;`,
  ]),
])("checks the value left for %s in %s", (feature, expected) => {
  const code = withoutMarks(expected);
  const options = {
    available: reportingPolicyFor(feature),
    includeJsBuiltins: true,
    includeWebApis: true,
  };
  const messages = new Linter().verify(code, {
    plugins: { "baseline-js": { rules: plugin.rules } },
    rules: { "baseline-js/use-baseline": ["error", options] },
  } as Linter.Config);
  expect(messages.filter(({ fatal }) => fatal)).toEqual([]);
  const reports = messages.filter(({ message }) => message.endsWith(`ID: ${feature}.`));
  expect(markReports(code, reports)).toBe(expected);
});

it("checks an ECMAScript constant defined through a const assertion", async () => {
  const feature = "async-iterators";
  const cases = [
    "Object.defineProperty(Symbol, key, { writable: false }); Symbol.«asyncIterator»;",
    "Object.defineProperty(Symbol, key, { value: Symbol() }); Symbol.asyncIterator;",
  ];
  const sources = cases.map(
    (code) => `const key = "asyncIterator" as const;\n${withoutMarks(code)}`,
  );
  const results = await lintTypedPrograms(sources, {
    available: reportingPolicyFor(feature),
    includeJsBuiltins: { preset: "type-aware", only: [feature] },
    includeWebApis: false,
  });
  for (const [index, reports] of results.entries())
    expect(markReports(withoutMarks(cases[index]), reports)).toBe(cases[index]);
});
