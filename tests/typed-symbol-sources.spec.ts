import { expect, it } from "vitest";
import { markReports, withoutMarks } from "./utils/marks";
import { reportingPolicyFor } from "./utils/policy";
import { lintTypedPrograms } from "./utils/typed-fixture";

it("identifies a well-known symbol restored under its original name", async () => {
  const features = ["async-iterators", "string-matchall"];
  const cases = [
    "Object.defineProperty(Symbol, name, { value: Symbol() }); Symbol.asyncIterator;",
    "Object.defineProperty(Symbol, name, { value: Symbol.iterator }); Symbol.asyncIterator;",
    "Object.defineProperty(Symbol, name, { value: Symbol() as typeof Symbol.asyncIterator }); Symbol.asyncIterator;",
    "declare const key: typeof Symbol.asyncIterator; Object.defineProperty(Symbol, name, { value: key }); Symbol.«asyncIterator»;",
    'declare const text: String; text.«matchAll»(/a/g); Object.defineProperty(text, "matchAll", { value: Symbol.matchAll }); text.matchAll(/a/g);',
    "Reflect.defineProperty(Symbol, name, { value: Symbol() }); Symbol.«asyncIterator»;",
    "Object.defineProperty(Symbol, name, { enumerable: false }); Symbol.«asyncIterator»;",
    "Object.defineProperty(Symbol, name, { value: Symbol.«asyncIterator» }); Symbol.«asyncIterator»;",
    'declare const key: "asyncIterator" | "iterator"; Object.defineProperty(Symbol, key, { value: Symbol() }); Symbol.«asyncIterator»;',
    'declare const key: string; Object.defineProperty(Symbol, key as "asyncIterator", { value: Symbol() }); Symbol.«asyncIterator»;',
  ];
  const sources = cases.map(
    (code) => `declare const name: "asyncIterator";\n${withoutMarks(code)}`,
  );
  const results = await lintTypedPrograms(sources, {
    available: reportingPolicyFor(...features),
    includeJsBuiltins: { preset: "type-aware", only: features },
    includeWebApis: false,
  });
  expect(results.map((reports, index) => markReports(withoutMarks(cases[index]), reports))).toEqual(
    cases,
  );
});

it("checks the value behind a well-known symbol type before using it as a key", async () => {
  const feature = "async-iterable-streams";
  const cases = [
    "stream[«Symbol.asyncIterator»]();",
    "const { asyncIterator: key } = Symbol; stream[«key as typeof Symbol.asyncIterator»]();",
    'Object.defineProperty(Symbol, "asyncIterator", { value: Symbol() }); const { asyncIterator: key } = Symbol; stream[key as typeof Symbol.asyncIterator]();',
    "const key = Symbol(); stream[key as unknown as typeof Symbol.asyncIterator]();",
    'stream[Symbol.for("asyncIterator") as typeof Symbol.asyncIterator]();',
    "stream[Symbol.iterator as unknown as typeof Symbol.asyncIterator]();",
    "declare const both: ReadableStream & Iterable<number>; both[«Symbol.asyncIterator as unknown as typeof Symbol.iterator»]();",
    'Object.defineProperty(Symbol, "asyncIterator", { value: Symbol() }); stream[Symbol.asyncIterator]();',
    'declare const name: "asyncIterator"; Object.defineProperty(Symbol, name, { value: Symbol() }); stream[Symbol.asyncIterator]();',
    'declare const name: "asyncIterator"; Object.defineProperty(Symbol, name, { value: Symbol() }); stream[Symbol[name]]();',
    'declare const name: "asyncIterator"; Reflect.defineProperty(Symbol, name, { value: Symbol() }); stream[«Symbol[name]»]();',
    'Object.defineProperty(Symbol, "asyncIterator", { value: Symbol.iterator }); stream[Symbol.asyncIterator]();',
    'try { Object.defineProperty(Symbol, "asyncIterator", { value: Symbol() }); } catch {} stream[«Symbol.asyncIterator»]();',
    'Object.defineProperty(Symbol, "asyncIterator", { writable: false }); stream[«Symbol.asyncIterator»]();',
    'Reflect.defineProperty(Symbol, "asyncIterator", { value: Symbol() }); stream[«Symbol.asyncIterator»]();',
    'Object.defineProperty(Symbol, "asyncIterator", { value: Symbol.asyncIterator }); stream[«Symbol.asyncIterator»]();',
    'if (Math.random()) Object.defineProperty(Symbol, "asyncIterator", { value: Symbol() }); stream[«Symbol.asyncIterator»]();',
    'const saved: typeof Symbol.asyncIterator = Symbol.asyncIterator; Object.defineProperty(Symbol, "asyncIterator", { value: Symbol() }); stream[«saved»]();',
    'Object.defineProperty(Symbol, "asyncIterator", { value: Symbol() }); const saved: typeof Symbol.asyncIterator = Symbol.asyncIterator; stream[saved]();',
    'Object.defineProperty(Symbol, "asyncIterator", { value: Symbol() }); const { [Symbol.asyncIterator]: read } = stream;',
    'declare const key: typeof Symbol.asyncIterator; Object.defineProperty(Symbol, "asyncIterator", { value: Symbol() }); stream[«key»]();',
    'const S = Symbol; Object.defineProperty(S, "asyncIterator", { value: Symbol() }); stream[S.asyncIterator]();',
    'Object.defineProperty(Symbol, "iterator", { value: Symbol() }); stream[«Symbol.asyncIterator»]();',
  ];
  const sources = cases.map(
    (code) => `declare const stream: ReadableStream;\n${withoutMarks(code)}`,
  );
  const results = await lintTypedPrograms(sources, {
    available: reportingPolicyFor(feature),
    includeJsBuiltins: false,
    includeWebApis: { preset: "type-aware", only: [feature] },
  });
  expect(results.map((reports, index) => markReports(withoutMarks(cases[index]), reports))).toEqual(
    cases,
  );
});
