import { expect, it } from "vitest";
import { markReports, withoutMarks } from "./utils/marks";
import { reportingPolicyFor } from "./utils/policy";
import { lintTypedPrograms } from "./utils/typed-fixture";

it("reports the native iterator only where it can still be read", async () => {
  const feature = "async-iterable-streams";
  const setup = `const s = new ReadableStream<number>();
    async function* local() { yield 1; return undefined; }
    const key: typeof Symbol.asyncIterator = Symbol.asyncIterator;`;
  const cases = [
    "s[«Symbol.asyncIterator»](); s[key] = local; s[Symbol.asyncIterator]();",
    "const alias = s; alias[Symbol.asyncIterator] = local; s[key]();",
    "const save = s[«key»]; s[key] = local; s[key](); s[key] = save; s[«key»]();",
    "s[key] = local; Reflect.deleteProperty(s, key); s[«Symbol.asyncIterator»]();",
    "Object.defineProperty(s, Symbol.asyncIterator, { value: local }); s[key]();",
    "Object.defineProperties(s, { [key]: { value: local } }); s[key]();",
    "Object.defineProperties(s, { '@@asyncIterator': { value: local } }); s[«key»]();",
    "const d = {}; Object.defineProperty(d, key, { value: { value: local } }); Object.defineProperties(s, d); s[«key»]();",
    "declare const k: symbol; Object.defineProperties(s, { [k]: { value: local } }); s[«key»]();",
    "const p = new Proxy(s, { set(t, k, v) { return Reflect.set(t, k, v); } }); p[key] = local; s[key]();",
    "const p = new Proxy(s, { get(t, k) { return Reflect.get(t, k); } }); const save = p[«key»]; s[key] = local; s[key] = save; s[«key»]();",
    "const p = new Proxy(s, { deleteProperty(t, k) { return Reflect.deleteProperty(t, k); } }); s[key] = local; Reflect.deleteProperty(p, key); s[«key»]();",
    "const p = new Proxy(s, { deleteProperty(t, k) { return Reflect.deleteProperty(t, k); } }); s[key] = local; Reflect.deleteProperty(p, '@@asyncIterator'); s[key]();",
    "for (const k of Object.keys({ [key]: local })) Reflect.set(s, k, local); s[«key»]();",
    "for (const k of Object.keys({ '@@asyncIterator': local })) if (k === '@@asyncIterator') s[key] = local; s[key]();",
    "const o = {}; Object.defineProperty(o, '@@asyncIterator', { value: local }); for (const k of Object.getOwnPropertyNames(o)) if (k === '@@asyncIterator') s[key] = local; s[key]();",
    "for (const [k, v] of Object.entries({ '@@asyncIterator': local })) if (k === '@@asyncIterator') s[key] = v; s[key]();",
    "s[key] = local; for (const k of Reflect.ownKeys({ [key]: local })) Reflect.deleteProperty(s, k); s[«key»]();",
    "const keys = Reflect.ownKeys({ [key]: local, '@@asyncIterator': local }); Reflect.set(s, keys[0], local); s[«key»](); Reflect.set(s, keys[1], local); s[key]();",
    "const other = Symbol('asyncIterator'); for (const k of Reflect.ownKeys({ [other]: 1 })) if (k === other) s[key] = local; s[key]();",
    "declare const other: symbol; for (const k of Reflect.ownKeys({ [other]: local })) Reflect.set(s, k, local); s[«key»]();",
    "s[key] = local; for (const k of Object.getOwnPropertySymbols({ [key]: 1 })) Reflect.deleteProperty(s, k); s[«key»]();",
    "s[key] = local; for (const k of Object.getOwnPropertySymbols({ '@@asyncIterator': 1 })) Reflect.deleteProperty(s, k); s[key]();",
    "const other = Symbol('asyncIterator'); const keys = Object.getOwnPropertySymbols({ '@@asyncIterator': 1, [other]: 2, [key]: 3 }); Reflect.set(s, keys[0], local); s[«key»](); Reflect.set(s, keys[1], local); s[key]();",
    "const o = {}; Object.defineProperty(o, key, { value: local }); for (const k of Object.getOwnPropertySymbols(o)) Reflect.set(s, k, local); s[key]();",
    "const o = {}; Object.defineProperty(o, Symbol.asyncIterator, { value: local }); for (const k of Reflect.ownKeys(o)) Reflect.set(s, k, local); s[key]();",
    "declare const text: '@@asyncIterator'; s[key] = local; Reflect.deleteProperty(s, text); s[key]();",
    "declare const other: symbol; for (const k of Object.getOwnPropertySymbols({ [other]: 1 })) Reflect.set(s, k, local); s[«key»]();",
    "const items = [1]; Object.defineProperty(items, key, { value: 2 }); for (const k of Object.getOwnPropertySymbols(items)) Reflect.set(s, k, local); s[key]();",
    "Object.assign(s, { [Symbol.asyncIterator]: local }); s[key]();",
    "declare const patch: { [Symbol.asyncIterator]: typeof local }; Object.assign(s, patch); s[key]();",
    "declare const patch: { '@@asyncIterator': typeof local }; Object.assign(s, patch); s[«key»]();",
    "declare const k: typeof Symbol.asyncIterator; s[k] = local; s[key]();",
    "function f<K extends typeof Symbol.asyncIterator>(k: K) { s[«k»](); s[k] = local; s[key](); }",
    "function f<K extends typeof Symbol.asyncIterator>(k: K) { Reflect.set(s, k, local); s[key](); }",
    "function f(k: typeof Symbol.iterator | typeof Symbol.asyncIterator) { if (k === Symbol.asyncIterator) { s[k] = local; s[key](); } }",
    "function f(k: typeof Symbol.iterator | typeof Symbol.asyncIterator) { if (k === Symbol.asyncIterator) s[k] = local; s[«key»](); }",
    "declare const x: symbol; const k: typeof key = x as typeof key; s[k] = local; s[«key»]();",
    "declare const x: { k: symbol }; const o = x as { k: typeof key }; s[o.k] = local; s[«key»]();",
    "declare const x: () => symbol; const k: typeof key = (x as () => typeof key)(); Reflect.set(s, k, local); s[«key»]();",
    "declare const x: () => typeof key; const k: typeof key = x(); Reflect.set(s, k, local); s[key]();",
    "function install(k: typeof key) { Reflect.set(s, k, local); } install(Symbol.iterator as unknown as typeof key); s[«key»]();",
    "declare const x: { k: symbol }; function install(o: { k: typeof key }) { s[o.k] = local; } install(x as { k: typeof key }); s[«key»]();",
    "function install(k: typeof Symbol.asyncIterator) { Reflect.set(s, k, local); s[key](); }",
    "Reflect.set(s, key, local); const { [Symbol.asyncIterator]: read } = s;",
    "Object.assign({}, s)[key]?.(); s[«key»]();",
    "ReadableStream.prototype[key] = local; s[Symbol.asyncIterator]();",
    "Reflect.deleteProperty(ReadableStream.prototype, key); s[key]?.();",
    "class Own extends ReadableStream<number> { [key] = local } const x: ReadableStream = new Own(); x[key]();",
    "s[key] = local; new ReadableStream()[«key»]();",
    "if (Math.random()) s[key] = local; s[«key»]();",
    "declare const unknown: symbol; Reflect.set(s, unknown, local); s[«key»]();",
    "Object.assign(s, { [Symbol.iterator]: local, [Symbol('asyncIterator')]: local }); s[«key»]();",
    "Object.assign(s, { '@@asyncIterator': local }); s[«key»]();",
    "s[key] = local; Reflect.deleteProperty(s, '@@asyncIterator'); s[key]();",
    "declare const name: '@@asyncIterator'; const x = Object.assign(s, { [name]: local }); x[name](); x[«key»]();",
  ];
  const sources = cases.map((code) => `${setup}\n${withoutMarks(code)}`);
  const results = await lintTypedPrograms(sources, {
    available: reportingPolicyFor(feature),
    includeWebApis: { preset: "type-aware", only: [feature] },
  });
  expect(results.map((reports, index) => markReports(withoutMarks(cases[index]), reports))).toEqual(
    cases,
  );
});
