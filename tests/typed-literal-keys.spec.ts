import { expect, it } from "vitest";
import { markReports, withoutMarks } from "./utils/marks";
import { reportingPolicyFor } from "./utils/policy";
import { lintTypedPrograms } from "./utils/typed-fixture";

it("checks the names a key can have at the read", async () => {
  const features = ["getorinsert", "set-methods"];
  const setup = "const m = new Map<string, number>(), s = new Set<number>();";
  const cases = [
    'function f(k: string) { if (k === "getOrInsert") m[«k»]("a", 1); }',
    'let k: "getOrInsert" | "set" = "set"; m[k]("a", 1); k = "getOrInsert"; m[«k»]("a", 1);',
    'function f(k: string) { if (k !== "getOrInsert") return; m[«k»]("a", 1); }',
    'function f(k: string) { if (k === "union" || k === "difference") s[«k»](s); }',
    'function f(k: string) { if (k === "union" || k === "add") return s[k]; }',
    'function f(input: string) { const k = input + "n"; if (k === "union") s[«k»](s); }',
    'for (const k in { union: true }) if (k === "union") s[«k»](s);',
    'function f<K extends "getOrInsert">(k: K) { return m[«k»]("id", 1); }',
    'function f<K extends "union" | "difference">(k: K) { return s[«k»](s); }',
    'type Ops = Pick<Set<number>, "union" | "difference">; function f<K extends keyof Ops>(k: K) { return s[«k»](s); }',
    'function f<K extends "union">(k: K | "difference") { return s[«k»](s); }',
    'function f<T extends { key: "union" | "difference" }>(k: T["key"]) { return s[«k»](s); }',
    'function f<K extends "union" | "add">(k: K) { return s[k]; }',
    "function f<K extends keyof Set<number>>(k: K) { return s[k]; }",
    "function f<K extends string>(k: K, table: Record<K, number>) { return table[k]; }",
    'class Local extends Map<string, number> { getOrInsert() { return 0; } } function f<K extends "getOrInsert">(k: K) { return new Local()[k](); }',
    'function f(k: string) { if (k === "getOrInsert") { m.getOrInsert = () => 1; m[k]("id", 1); } }',
    'function f(k: string) { if (k === "getOrInsert") { m[k] = () => 1; m[k]("id", 1); } }',
    'function f<K extends "getOrInsert">(k: K) { m.getOrInsert = () => 0; return m[k]("id", 1); }',
    'function f<K extends "getOrInsert">(k: K) { m[k] = () => 0; return m[k]("id", 1); }',
    'declare const k: "getOrInsert"; m[k] = () => 0; m[k]("id", 1);',
    'function f<K extends "getOrInsert">(k: K) { Reflect.set(m, k, () => 0); return m[k]("id", 1); }',
    'function f<K extends "getOrInsert">(k: K) { Object.defineProperty(m, k, { value: () => 0 }); return m[k]("id", 1); }',
    'function f(k: string) { if (k === "getOrInsert") { Reflect.defineProperty(m, k, { value: () => 0 }); return m[k]("id", 1); } }',
    'function f(k: "getOrInsert") { Reflect.set(m, k, () => 0); Reflect.deleteProperty(m, k); return m[«k»]("id", 1); }',
    'function f(k: "getOrInsert", other: string) { Reflect.set(m, other, () => 0); return m[«k»]("id", 1); }',
    'function f(k: "getOrInsert", other: "getOrInsert" | "set") { Object.defineProperty(m, other, { value: () => 0 }); return m[«k»]("id", 1); }',
    'function f(k: "getOrInsert", other: string) { Reflect.set(...[m, other] as const, k); return m[«k»]("id", 1); }',
    'declare const k: "getOrInsert"; m.«getOrInsert»("a", 1); m[k] = () => 0; m.getOrInsert("a", 1);',
    'declare const k: keyof { getOrInsert: 1 }; const alias = k; m[alias] = () => 0; m.getOrInsert("a", 1);',
    'function f<K extends "getOrInsert">(k: K) { m[k] = () => 0; return m.getOrInsert("a", 1); }',
    'function f<K extends "getOrInsert">(k: K) { Reflect.set(m, k, () => 0); return m.getOrInsert("a", 1); }',
    'function f(k: "getOrInsert") { Object.defineProperty(m, k, { value: () => 0 }); return m.getOrInsert("a", 1); }',
    'function f<K extends "getOrInsert">(o: { k: K }) { m.getOrInsert = () => 0; return m[o.k]("a", 1); }',
    'function f<K extends "getOrInsert">(o: { k: K }) { m[o.k] = () => 0; return m[o.k]("a", 1); }',
    'function f<K extends "getOrInsert">(o: [K]) { Reflect.set(m, o[0], () => 0); return m.getOrInsert("a", 1); }',
    'function f<K extends "getOrInsert">(k: K) { m[k satisfies string] = () => 0; return m[k!]("a", 1); }',
    'function f(k: "getOrInsert" = "getOrInsert") { m[k] = () => 0; return m.getOrInsert("a", 1); }',
    'declare const name: "getOrInsert"; const k = Math.random() ? name : "getOrInsert"; Reflect.set(m, k, () => 0); m.getOrInsert("a", 1);',
    'declare const name: "getOrInsert"; const k = Math.random() ? name : "set" as "getOrInsert"; Reflect.set(m, k, () => 0); m.«getOrInsert»("a", 1);',
    'declare const x: { k: string }; Reflect.set(m, (x as { k: "getOrInsert" }).k, () => 0); m.«getOrInsert»("a", 1);',
    'declare const k: "getOrInsert"; m[«k»] ??= () => 0; m.«getOrInsert»("a", 1);',
    'declare const k: "getOrInsert"; if (Math.random()) m[k] = () => 0; m.«getOrInsert»("a", 1);',
    'declare const k: "getOrInsert"; { const k = "set"; Reflect.set(m, k, () => 0); } m.«getOrInsert»("a", 1);',
    'declare const x: string; const k = x as "getOrInsert"; m[k] = () => 0; m.«getOrInsert»("a", 1);',
    'declare const x: string; const k: "set" | "getOrInsert" = x as "getOrInsert"; Reflect.set(m, k, () => 0); m.«getOrInsert»("a", 1);',
    'declare const x: { k: string }; const { k } = x as { k: "getOrInsert" }; m[k] = () => 0; m.«getOrInsert»("a", 1);',
    'declare const x: string[]; const names = x as ["getOrInsert"]; const [k] = names; Reflect.set(m, k, () => 0); m.«getOrInsert»("a", 1);',
    'declare const x: { k: string }; const k = (x as { k: "getOrInsert" }).k; Object.defineProperty(m, k, { value: () => 0 }); m.«getOrInsert»("a", 1);',
    'declare const x: () => string; const k = (x as () => "getOrInsert")(); m[k] = () => 0; m.«getOrInsert»("a", 1);',
    'declare const x: { k: "getOrInsert" } | undefined; const alias = x; if (alias) { const { k } = alias; m[k] = () => 0; m.getOrInsert("a", 1); }',
    'declare const x: { on: true, k: "getOrInsert" } | { on: false, k: "set" }; const alias = x; if (alias.on) { const { k } = alias; m[k] = () => 0; m.getOrInsert("a", 1); }',
    'declare const x: ["getOrInsert"]; const [k] = x; Reflect.set(m, k, () => 0); m.getOrInsert("a", 1);',
    'declare const x: string; function install(k: "getOrInsert") { m[k] = () => 0; } install(x as "getOrInsert"); m.«getOrInsert»("a", 1);',
    'declare const x: { k: string }; function install({ k }: { k: "getOrInsert" }) { m[k] = () => 0; } install(x as { k: "getOrInsert" }); m.«getOrInsert»("a", 1);',
    'declare const x: unknown; function install(o: { k: "getOrInsert" }) { Reflect.set(m, o.k, () => 0); } install(x as { k: "getOrInsert" }); m.«getOrInsert»("a", 1);',
    'declare const x: { k: "getOrInsert" }; function install({ k }: { k: "getOrInsert" }) { m[k] = () => 0; } install(x); m.getOrInsert("a", 1);',
    'function f(k: string) { if (k !== "getOrInsert") return; const alias = k; m[alias] = () => 0; return m.getOrInsert("a", 1); }',
    "const k = `union`; function f() { return s[«k»](s); }",
  ];
  const sources = cases.map((code) => `${setup}\n${withoutMarks(code)}`);
  const results = await lintTypedPrograms(sources, {
    available: reportingPolicyFor(...features),
    includeJsBuiltins: { preset: "type-aware", only: features },
  });
  expect(results.map((reports, index) => markReports(withoutMarks(cases[index]), reports))).toEqual(
    cases,
  );
});
