import { describe, expect, it } from "vitest";
import { lintWithBaseline } from "./helpers";
import { compatYearPolicyMessage, reportingPolicyForCompat } from "./utils/policy";
import { lintTypedSource } from "./utils/typed-fixture";

const weak = "weak-references";
const map = "javascript.builtins.WeakMap.symbol_as_keys";
const set = "javascript.builtins.WeakSet.symbol_as_keys";
const ref = "javascript.builtins.WeakRef.WeakRef.symbol_as_target";
const register = "javascript.builtins.FinalizationRegistry.register.symbol_as_target";
const unregister = "javascript.builtins.FinalizationRegistry.unregister.symbol_as_target";
const only = ["weakmap", "weakset", weak];
const available = reportingPolicyForCompat(weak, ref);

function lint(code: string, target = available, ignoreFeatures: string[] = [], ids = only) {
  return lintWithBaseline(
    code,
    target,
    { sourceType: "module" },
    {
      includeJsBuiltins: { preset: "safe", only: ids },
      ignoreFeatures,
    },
  );
}

describe("non-registered symbols held weakly", () => {
  it.each([
    [weak, ref, "new WeakRef", "new WeakRef(Symbol());"],
    [weak, ref, "new WeakRef", "new WeakRef(...[Symbol()]);"],
    [weak, ref, "new WeakRef", "WeakRef = WeakRef.bind(null); new WeakRef(Symbol());"],
    [
      "weakmap",
      map,
      "WeakMap.prototype.set",
      "const m = new WeakMap(); m.set = m.set.bind(m); m.set(Symbol(), 1);",
    ],
    [
      "weakmap",
      map,
      "WeakMap.prototype.set",
      "WeakMap = WeakMap.bind(null, []); new WeakMap().set(Symbol(), 1);",
    ],
    [
      weak,
      register,
      "FinalizationRegistry.prototype.register",
      "const r = new FinalizationRegistry(f); r.register = r.register.bind(r); r.register(Symbol(), 0);",
    ],
    [weak, ref, "new WeakRef", "const S = window.Symbol; new globalThis.WeakRef(S('value'));"],
    [weak, ref, "new WeakRef", "new WeakRef(Sym\\u0062ol());"],
    [
      weak,
      ref,
      "new WeakRef",
      "const root = globalThis; const k = 'Symbol'; const { [k]: S } = root; new WeakRef(S.iterator);",
    ],
    [
      "weakset",
      set,
      "WeakSet.prototype.add",
      "const { Symbol: S } = self; new WeakSet().add(S());",
    ],
    [weak, ref, "new WeakRef", "const { asyncIterator: key } = Symbol; new WeakRef(key);"],
    ["weakmap", map, "new WeakMap", "new WeakMap([[{}, 0], [Symbol(), 1]]);"],
    ["weakset", set, "new WeakSet", "new WeakSet([{}, Symbol.iterator]);"],
    [
      "weakset",
      set,
      "new WeakSet",
      "new WeakSet([Symbol()]); Array.prototype[Symbol.iterator] = f;",
    ],
    ["weakmap", map, "WeakMap.prototype.set", "new WeakMap()['set'](Symbol(), 1);"],
    ["weakset", set, "WeakSet.prototype.add", "const s = new WeakSet(); s.add?.(Symbol());"],
    [
      weak,
      register,
      "FinalizationRegistry.prototype.register",
      "new FinalizationRegistry(() => {}).register(Symbol(), 0, Symbol());",
    ],
    [
      weak,
      register,
      "FinalizationRegistry.prototype.register",
      "new FinalizationRegistry(() => {}).register(...[{}, 0], Symbol.asyncIterator);",
    ],
    [
      weak,
      unregister,
      "FinalizationRegistry.prototype.unregister",
      "const r = new FinalizationRegistry(() => {}); const key = Symbol(); r.unregister(key);",
    ],
  ])("checks the exact key for %s in %s with %s in %s", async (id, key, method, code) => {
    const target = reportingPolicyForCompat(id, key);
    const subject = `A non-registered symbol in ${method}()`;
    expect(await lint(code, target)).toEqual([compatYearPolicyMessage(id, key, target, subject)]);
    expect(await lint(code, target + 1)).toEqual([]);
    expect(await lint(code, target, [key])).toEqual([]);
  });

  it.each([
    'new WeakRef(Symbol.for("x"));',
    'const key = Symbol.for("x"); new WeakMap().set(key, 1); new WeakSet([key]);',
    "new WeakRef(Symbol.custom); new WeakRef(Symbol.keyFor); new WeakRef(Object(Symbol()));",
    "new WeakRef(...values, Symbol()); new WeakMap([[{}, Symbol()]]); new WeakSet([{}], [Symbol()]);",
    "new WeakMap().set({}, Symbol()); new WeakSet().add({}, Symbol());",
    "new WeakMap().get(Symbol()); new WeakSet().has(Symbol());",
    "const r = new FinalizationRegistry(() => {}); r.register({}, Symbol()); r.unregister({}, Symbol());",
    "new Map().set(Symbol(), 1); new Set().add(Symbol()); registry.register(Symbol(), 1);",
    "function f(WeakMap, WeakRef) { new WeakMap().set(Symbol()); new WeakRef(Symbol()); }",
    "function f(Symbol) { new WeakRef(Symbol()); new WeakSet([Symbol.iterator]); }",
    "class Local extends WeakRef {}",
    'globalThis["Sym" + "bol"] = () => ({}); new WeakRef(window.Symbol());',
    "window.Symbol = {iterator: {}}; new WeakMap([[Symbol.iterator, 1]]);",
    'Object.defineProperty(Symbol, "asyncIterator", { value: {} }); new WeakRef(Symbol.asyncIterator);',
    'Object.defineProperty(Symbol, "iterator", { value: Symbol.for("x") }); new WeakSet().add(Symbol.iterator);',
    "globalThis.WeakRef = class {}; new WeakRef(Symbol());",
    "WeakMap = class {set(){}}; new WeakMap().set(Symbol(), 1);",
    'const s = new WeakSet(); const alias = s; alias["a"+"dd"] = f; s.add(Symbol());',
    "new WeakSet([key]); var key = Symbol();",
    "WeakMap.prototype.set = Map.prototype.set; new WeakMap([[Symbol(), 1]]);",
    "WeakMap.prototype.set = Headers.prototype.set; new WeakMap([[Symbol(), 1]]);",
    "const m = new WeakMap(); m.set = Map.prototype.set.bind(new Map()); m.set(Symbol(), 0);",
    "WeakMap.prototype.set = WeakMap.prototype.set.bind(new WeakMap(), {}); new WeakMap().set(Symbol(), 0);",
    "WeakSet.prototype.add = Set.prototype.add.bind(new Set()); new WeakSet([Symbol()]);",
    "WeakRef = WeakRef.bind(null, {}); new WeakRef(Symbol());",
    "const m = new WeakMap(); m.set = m.set.bind(m, {}); m.set(Symbol(), 1);",
    "const r = new FinalizationRegistry(f); r.register = r.register.bind(r, {}); r.register(Symbol());",
    "const r = new FinalizationRegistry(f); r.register = ServiceWorkerContainer.prototype.register; r.register(Symbol(), 1);",
    "const r = new FinalizationRegistry(f); r.unregister = ServiceWorkerRegistration.prototype.unregister; r.unregister(Symbol());",
    "const m = new WeakMap(); m.set = URLSearchParams.prototype.set; m.set(Symbol(), 1);",
    "WeakSet.prototype.add = DOMTokenList.prototype.add; new WeakSet().add(Symbol());",
    "const s = new WeakSet(); s.add = DOMTokenList.prototype.add; s.add(Symbol());",
    "WeakSet.prototype.add = Set.prototype.add; new WeakSet().add(Symbol());",
    "WeakMap.prototype.set = f; new WeakMap([[Symbol(), 1]]); new WeakMap().set(Symbol(), 1);",
    "Array.prototype[Symbol.iterator] = function* () {}; new WeakSet([Symbol()]);",
    "Array.prototype[Symbol.iterator] = function* () { yield {}; }; new WeakRef(...[Symbol()]);",
    "Array.prototype[Symbol.iterator] = function* () { yield {}; }; new WeakSet().add(...[Symbol()]);",
    "Array.prototype[Symbol.iterator] = function* () { yield {}; }; new WeakMap().set(...[Symbol(), 1]);",
    "Array.prototype[Symbol.iterator] = function* () { yield {}; }; new FinalizationRegistry(f).register(...[{}, 0], Symbol());",
    "FinalizationRegistry.prototype.register = f; new FinalizationRegistry(f).register(Symbol(), 1);",
  ])("leaves other values, positions and replacements alone in %s", async (code) => {
    expect(await lint(code)).toEqual([]);
  });

  it("keeps the ordinary constructor check in a file without Symbol", async () => {
    const key = "javascript.builtins.WeakRef.WeakRef";
    const target = reportingPolicyForCompat(weak, key);
    expect(await lint("new WeakRef({});", target)).toEqual([
      compatYearPolicyMessage(weak, key, target, "'WeakRef'"),
    ]);
  });

  it("keeps the older constructor check when the argument check is ignored", async () => {
    const code = "new WeakRef(Symbol());";
    const target = reportingPolicyForCompat(weak, "javascript.builtins.WeakRef.WeakRef");
    expect(await lint(code, target)).toEqual([
      compatYearPolicyMessage(weak, ref, target, "A non-registered symbol in new WeakRef()"),
    ]);
    expect(await lint(code, target, [ref])).toEqual([
      compatYearPolicyMessage(weak, "javascript.builtins.WeakRef.WeakRef", target, "'WeakRef'"),
    ]);
  });

  it("respects feature selection and the time of the global read", async () => {
    const code = "const S = window.Symbol; Symbol = f; new WeakRef(S()); new WeakSet([S()]);";
    expect(await lint(code, available, [], ["weakset"])).toEqual([
      compatYearPolicyMessage(
        "weakset",
        set,
        available,
        "A non-registered symbol in new WeakSet()",
      ),
    ]);
    expect(await lint(code, available, only)).toEqual([]);
  });

  it("distinguishes strong collections assigned to structurally compatible weak types", async () => {
    const code = [
      "declare const strong: Set<symbol>, map: Map<symbol, number>;",
      "const view: WeakSet<symbol> = strong, alias: WeakMap<symbol, number> = map;",
      "view.add(Symbol()); alias.set(Symbol(), 1); (strong as WeakSet<symbol>).add(Symbol());",
      "function insert(s: WeakSet<symbol>) { s.add(Symbol()); }",
      "insert(new Set<symbol>());",
      "function make(): WeakMap<symbol, number> { return new Map<symbol, number>(); }",
      "make().set(Symbol(), 1);",
      "const values: WeakSet<symbol>[] = [new Set<symbol>()]; values[0].add(Symbol());",
      "let current: WeakSet<symbol> = new Set<symbol>(); current.add(Symbol());",
      "current = new WeakSet<symbol>(); current.add(Symbol());",
      "function store(m: WeakMap<symbol, number>) { m.set(Symbol(), 1); }",
      "store(new WeakMap<symbol, number>());",
    ].join("\n");
    const reports = await lintTypedSource(code, {
      available,
      includeJsBuiltins: { preset: "auto", only },
    });
    expect(reports.map(({ line }) => line)).toEqual([10, 11]);
  });

  it("reports each insertion at its method and falls back to the ordinary member", async () => {
    const code = "declare const s: WeakSet<symbol>;\ns.add(Symbol()).add(Symbol());";
    const options = {
      available: reportingPolicyForCompat("weakset", "javascript.builtins.WeakSet.add"),
      includeJsBuiltins: { preset: "auto" as const, only },
    };
    for (const ignoreFeatures of [[], [set]]) {
      const reports = await lintTypedSource(code, { ...options, ignoreFeatures });
      expect(reports.map(({ line, column, endColumn }) => [line, column, endColumn])).toEqual([
        [2, 3, 6],
        [2, 17, 20],
      ]);
      for (const { message } of reports) {
        expect(message).toContain("Feature ID: weakset.");
        expect(message.includes(set)).toBe(!ignoreFeatures.length);
      }
    }
  });

  it.each(["safe", "auto"] as const)("checks native receivers in %s mode", async (preset) => {
    const code = [
      "declare const m: WeakMap<symbol, number>, s: WeakSet<symbol>, r: FinalizationRegistry<symbol>;",
      "declare const unknownSymbol: symbol, unique: unique symbol;",
      "m.set(Symbol(), 1);",
      "s.add(Symbol.asyncIterator);",
      "r.register({}, Symbol(), Symbol());",
      "r.unregister(Symbol.iterator);",
      "r.register({}, Symbol());",
      "r.unregister(Symbol.for('token'));",
      "s.add(unknownSymbol); m.set(unique, 1);",
      "const local = { add(key: symbol) {} }; local.add(Symbol());",
      "class Local extends WeakSet<symbol> { override add(k: symbol) { return this; } }",
      "new Local().add(Symbol());",
      "declare const other: WeakSet<symbol> | typeof local; other.add(Symbol());",
      "const alias = m; alias.set = () => m; m.set(Symbol(), 2);",
      "r.unregister = () => false; r.unregister(Symbol());",
      "new WeakSet<symbol>().add(Symbol());",
      "WeakMap.prototype.set(Symbol(), 1);",
      "const proto = WeakSet.prototype; proto.add(Symbol());",
      "FinalizationRegistry.prototype.unregister(Symbol());",
      "({} as WeakSet<symbol>).add(Symbol());",
      "new WeakRef(<symbol>Symbol());",
    ].join("\n");
    const messages = await lintTypedSource(code, {
      available,
      includeJsBuiltins: { preset, only },
      includeWebApis: { preset: "auto" },
    });
    const reports = messages.map(({ line, message }) => [
      line,
      message.match(/Compat key: (\S+)\. /)?.[1],
    ]);
    expect(reports).toEqual(
      preset === "auto"
        ? [
            [3, map],
            [4, set],
            [5, register],
            [6, unregister],
            [16, set],
            [21, ref],
          ]
        : [
            [16, set],
            [21, ref],
          ],
    );
  });
});
