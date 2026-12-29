import { expect, it } from "vitest";
import { markReports, withoutMarks } from "./utils/marks";
import { reportingPolicyFor } from "./utils/policy";
import { lintTypedPrograms } from "./utils/typed-fixture";

it("reports native members that survive a write to a frozen receiver", async () => {
  const web = ["async-iterable-streams", "gethtml"];
  const js = ["uint8array-base64-hex", "object-hasown"];
  const setup = `const s = new ReadableStream<number>();
    async function* local() { yield 1; return undefined; }
    const key: typeof Symbol.asyncIterator = Symbol.asyncIterator;
    const element: HTMLElement = document.createElement("section");
    const bytes = new Uint8Array(0);
    const text = () => "local";`;
  const cases = {
    "async-iterable-streams": [
      "Object.freeze(s); Reflect.defineProperty(s, key, { value: local }); s[«Symbol.asyncIterator»]();",
      "const alias = Object.freeze(s); Reflect.set(alias, key, local); s[«key»]();",
      "if (Math.random()) Object.freeze(s); Reflect.defineProperty(s, key, { value: local }); s[«key»]();",
      "if (Math.random()) { s[key] = local; Object.freeze(s); } Reflect.set(s, key, local); s[key]();",
      "if (Math.random()) Object.freeze(s); Object.defineProperty(s, key, { value: local }); s[key]();",
      "Object.freeze(s); try { Object.defineProperty(s, key, { value: local }); } catch {} s[«key»]();",
      "Object.freeze(s); try { s[key] = local; } catch {} s[«key»]();",
      "Object.freeze(s); s[key] = local; s[key]();",
      "s[key] = local; Object.freeze(s); Reflect.deleteProperty(s, key); s[key]();",
      "s[key] = local; Reflect.deleteProperty(s, key); Object.freeze(s); Reflect.set(s, key, local); s[«key»]();",
      "const save = s[«key»]; s[key] = local; Object.freeze(s); Reflect.defineProperty(s, key, { value: save }); s[key]();",
      "const save = s[«key»]; s[key] = local; Object.freeze(s); try { Object.defineProperty(s, key, { value: save }); } catch {} s[key]();",
      "const save = s[«key»]; s[key] = local; s[key] = save; Object.freeze(s); Reflect.set(s, key, local); s[«key»]();",
      "Object.freeze(s); ReadableStream.prototype[key] = local; s[key]();",
      "Object.freeze(ReadableStream.prototype); Reflect.defineProperty(ReadableStream.prototype, key, { value: local }); s[«key»]();",
      "Object.freeze(ReadableStream.prototype); Reflect.set(s, key, local); s[«key»]();",
      "Object.freeze(ReadableStream.prototype); try { s[key] = local; } catch {} s[«key»]();",
      "Object.freeze(ReadableStream.prototype); s[key] = local; s[key]();",
      "if (Math.random()) Object.freeze(ReadableStream.prototype); Reflect.set(s, key, local); s[«key»]();",
      "if (Math.random()) { s[key] = local; Object.freeze(ReadableStream.prototype); } Reflect.set(s, key, local); s[key]();",
      "if (Math.random()) Object.freeze(ReadableStream.prototype); else s[key] = local; Reflect.set(s, key, local); s[«key»]();",
      "const freeze = Object.freeze; freeze(ReadableStream.prototype); Reflect.set(s, key, local); s[«key»]();",
      "const proto = Object.getPrototypeOf(s); Object.freeze(proto); Reflect.set(s, key, local); s[«key»]();",
      "if (Math.random()) { Object.freeze(ReadableStream.prototype); Object.defineProperty(s, key, { value: local }); } else { s[key] = local; } Reflect.set(s, key, local); s[key]();",
      "Object.freeze(ReadableStream.prototype); Reflect.defineProperty(s, key, { value: local }); s[key]();",
      "s[key] = local; Object.freeze(ReadableStream.prototype); Reflect.set(s, key, local); s[key]();",
    ],
    gethtml: [
      'Object.defineProperty(Element.prototype, "getHTML", { writable: false }); Reflect.set(element, "getHTML", text); element.«getHTML»();',
      'Object.defineProperty(Element.prototype, "getHTML", {}); element.«getHTML»();',
      'Object.defineProperty(HTMLElement.prototype, "getHTML", {}); element.getHTML();',
      'Object.defineProperty(element, "getHTML", { writable: false }); element.getHTML();',
      "s[key] = local; Object.freeze(s); try { Object.defineProperty(s, key, { value: local }); } catch { element.getHTML = text; } element.«getHTML»();",
      "s[key] = local; Object.freeze(s); try { Object.defineProperty(s, key, {}); element.getHTML = text; } catch {} element.getHTML();",
      "s[key] = local; Object.freeze(s); try { Object.defineProperty(s, key, { writable: true }); } catch { element.getHTML = text; } element.getHTML();",
      "Object.defineProperty(s, key, { get: text }); Object.freeze(s); try { Object.defineProperty(s, key, { get: text }); } catch { element.getHTML = text; } element.«getHTML»();",
      'const host = Object; Object.freeze(host); try { Object.defineProperty(host, "hasOwn", {}); } catch { element.getHTML = text; } element.«getHTML»();',
      "Object.freeze(ReadableStream.prototype); try { Object.defineProperty(ReadableStream.prototype, key, {}); } catch { element.getHTML = text; } element.«getHTML»();",
      "Object.freeze(ReadableStream.prototype); try { Object.defineProperty(ReadableStream.prototype, key, {}); element.getHTML = text; } catch {} element.«getHTML»();",
      "Object.freeze(s); try { Object.defineProperty(s, key, {}); } catch { element.getHTML = text; } element.getHTML();",
      'Object.freeze(element); Reflect.defineProperty(element, "getHTML", { value: text }); element.«getHTML»();',
      'Object.freeze(element); Reflect.set(element, "getHTML", text); element.«getHTML»();',
      'Object.freeze(Element.prototype); Reflect.set(element, "getHTML", text); element.«getHTML»();',
      'if (Math.random()) Object.freeze(Element.prototype); Reflect.set(element, "getHTML", text); element.«getHTML»();',
      "Object.freeze(Element.prototype); try { element.getHTML = text; } catch {} element.«getHTML»();",
      'Object.freeze(HTMLElement.prototype); Reflect.set(element, "getHTML", text); element.getHTML();',
      'Object.freeze(Element.prototype); Reflect.defineProperty(element, "getHTML", { value: text }); element.getHTML();',
      "Object.defineProperty(s, key, { set() { element.getHTML = text; } }); Object.freeze(s); Reflect.set(s, key, local); element.getHTML();",
      "Object.defineProperty(ReadableStream.prototype, key, { set() { element.getHTML = text; } }); Object.freeze(s); Reflect.set(s, key, local); element.getHTML();",
    ],
    "uint8array-base64-hex": [
      'Object.defineProperty(Uint8Array.prototype, "toHex", { writable: false }); Reflect.set(bytes, "toHex", text); bytes.«toHex»();',
      'Object.defineProperty(Uint8Array.prototype, "toHex", { value: text }); bytes.toHex();',
      'Object.defineProperty(bytes, "toHex", {}); bytes.toHex();',
      'Object.freeze(bytes); Reflect.defineProperty(bytes, "toHex", { value: text }); bytes.«toHex»();',
      'Object.freeze(bytes); Reflect.set(bytes, "toHex", text); bytes.«toHex»();',
      'bytes.toHex = text; Object.freeze(bytes); Reflect.deleteProperty(bytes, "toHex"); bytes.toHex();',
    ],
    "object-hasown": [
      'Object.freeze(Object); Reflect.defineProperty(Object, "hasOwn", { value: () => false }); Object.«hasOwn»({}, "x");',
      'Object.freeze(Object); Reflect.set(Object, "hasOwn", () => false); Object.«hasOwn»({}, "x");',
      'Reflect.deleteProperty(Object, "hasOwn"); Object.freeze(Object); Reflect.set(Object, "hasOwn", () => false); Object.hasOwn?.({}, "x");',
      'Object.freeze(Object); Reflect.deleteProperty(Object, "hasOwn"); Object.«hasOwn»({}, "x");',
    ],
  };
  const examples = Object.entries(cases).flatMap(([feature, codes]) =>
    codes.map((code) => ({ feature, code })),
  );
  const sources = examples.map(({ code }) => `${setup}\n${withoutMarks(code)}`);
  const results = await lintTypedPrograms(sources, {
    available: reportingPolicyFor(...web, ...js),
    includeWebApis: { preset: "type-aware", only: web },
    includeJsBuiltins: { preset: "type-aware", only: js },
  });
  for (const [index, reports] of results.entries()) {
    const { feature, code } = examples[index];
    expect(markReports(withoutMarks(code), reports)).toBe(code);
    for (const { message } of reports) expect(message).toContain(`Feature ID: ${feature}.`);
  }
});
