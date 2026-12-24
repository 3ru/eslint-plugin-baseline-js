import { describe, expect, it } from "vitest";
import { lintTypedCopyDiagnostics } from "./utils/typed-copy-diagnostics";

const element = 'const element: Element = document.createElement("div");';
const install = 'element.getHTML = () => "local";';
const restore = 'Reflect.deleteProperty(element, "getHTML");';
const undo = (target: string) => `Reflect.deleteProperty(${target}, "getHTML");`;

/** Whether the rule reports the call of `getHTML` in the last line of a program. */
async function endsNative(...lines: string[]) {
  const source = [...lines, "export {};"].join("\n");
  const last = source.split("\n").length - 1;
  const found = await lintTypedCopyDiagnostics(source);
  return found.some(([line, , feature]) => line === last && feature === "gethtml");
}

/** A program that ends in the method of the platform, and one that looks alike and does not. */
interface Pair {
  readonly native: readonly string[];
  readonly own: readonly string[];
}

const replaced = [element, install];
const read = "element.getHTML();";

/** The method is replaced, and a statement may put the platform's back through another name. */
const names: Record<string, Pair> = {
  "an exception": {
    native: [`try { throw element; } catch (reason) { ${undo("reason as Element")} }`],
    own: [
      `try { throw document.createElement("p"); } catch (reason) { ${undo("reason as Element")} }`,
    ],
  },
  "the target of an event": {
    native: [
      `element.addEventListener("reset", (event) => { ${undo("event.target as Element")} });`,
      'element.dispatchEvent(new Event("reset"));',
    ],
    own: [
      'const other = document.createElement("p");',
      `other.addEventListener("reset", (event) => { event.preventDefault(); ${undo("other")} });`,
      'other.dispatchEvent(new Event("reset"));',
    ],
  },
  "a tagged template": {
    native: [
      `function tag(_: TemplateStringsArray, target: Element) {
        console.log("a"); console.log("b"); ${undo("target")}
      }`,
      "tag`${element}`;",
    ],
    own: [
      `function tag(_: TemplateStringsArray, id: string) { console.log("a"); console.log(id); }`,
      "tag`${element.id}`;",
    ],
  },
  "the result of a tagged template": {
    native: ["const pick = (_: TemplateStringsArray) => element;", undo("pick`it`")],
    own: [
      "const pick = (_: TemplateStringsArray) => element.id;",
      "Reflect.deleteProperty(new String(pick`it`), 'getHTML');",
    ],
  },
  "the result of a built-in method": {
    native: [undo("[element].reduce((_, it) => it)")],
    own: [undo('[document.createElement("p")].reduce((_, it) => it)')],
  },
  "a key that only a run can tell": {
    native: [
      "declare const key: string;",
      "const views: Record<string, Element> = { main: element };",
      undo("views[key]"),
    ],
    own: [
      "declare const key: string;",
      "const views: Record<string, Element> = { main: element };",
      "console.log(views[key].id);",
    ],
  },
  "a key of a loop": {
    native: [
      "const views: Record<string, Element> = { main: element };",
      `for (const key in views) ${undo("views[key]")}`,
    ],
    own: [
      "const views: Record<string, Element> = { main: element };",
      "for (const key in views) console.log(views[key].id);",
    ],
  },
  "the arguments of a function": {
    native: [
      `function reset(_: Element) { console.log("a"); console.log("b"); ${undo("arguments[0]")} }`,
      "reset(element);",
    ],
    own: [
      `function reset(_: string) { console.log("a"); console.log("b"); ${undo("arguments[0]")} }`,
      "reset(element.id);",
    ],
  },
  "a child of another element": {
    native: ["document.body.append(element);", undo("document.body.lastElementChild!")],
    own: ["document.body.append(element);", "console.log(document.body.lastElementChild!.id);"],
  },
  "a reference that may be empty": {
    native: ["const ref = new WeakRef(element);", undo("ref.deref()!")],
    own: ["const ref = new WeakRef(element);", "console.log(ref.deref()!.id);"],
  },
  "an argument after a spread": {
    native: [
      "declare const nodes: Element[];",
      `function reset(...all: Element[]) {
        console.log("a"); console.log("b"); all.forEach((it) => { ${undo("it")} });
      }`,
      "reset(...nodes, element);",
    ],
    own: [
      "declare const nodes: Element[];",
      'function show(...all: Element[]) { console.log("a"); console.log("b"); console.log(all[1].id); }',
      "show(...nodes, element);",
    ],
  },
  "a promise that a built-in function gets": {
    native: ["const got = await Promise.race([Promise.resolve(element)]);", undo("got")],
    own: [
      'const got = await Promise.race([Promise.resolve(document.createElement("p"))]);',
      undo("got"),
    ],
  },
  "a chain of conditions": {
    native: [
      "declare const pick: number, given: Element | undefined;",
      'const other: Element = document.createElement("p");',
      undo("(pick === 0 ? other : pick === 1 ? (given ?? element) : other)"),
    ],
    own: [
      "declare const pick: number, given: Element | undefined;",
      'const other: Element = document.createElement("p");',
      undo("(pick === 0 ? other : pick === 1 ? (given ?? other) : other)"),
    ],
  },
  "the end of a block that disposes": {
    native: [
      "{ using _ = { [Symbol.dispose]() { restoreElement(); } }; }",
      `function restoreElement() { ${restore} }`,
    ],
    own: ["{ const _ = { id: 1 }; console.log(_); }"],
  },
  "a class that decides what its instances are": {
    native: [
      `class Probe { static [Symbol.hasInstance](_: object) { ${restore} return true; } }`,
      "console.log({} instanceof Probe);",
    ],
    own: [
      "class Probe { static [Symbol.hasInstance](_: object) { return true; } }",
      "console.log({} instanceof Probe);",
    ],
  },
  "an object that has the element": {
    native: [
      "declare function reset(holder: { element: Element }): void;",
      "const holder = { element };",
      "reset(holder);",
    ],
    own: [
      "declare function reset(id: string): void;",
      "const holder = { element };",
      "reset(holder.element.id);",
    ],
  },
};

describe.each(Object.entries(names))("a replaced method and %s", (_name, { native, own }) => {
  it("reports the native method once it may be back", async () => {
    expect(await endsNative(...replaced, ...native, read)).toBe(true);
  });

  it("stays silent while nothing puts it back", async () => {
    expect(await endsNative(...replaced, ...own, read)).toBe(false);
  });
});

/** The method is replaced, and a condition decides whether the platform's comes back. */
const conditions: Record<string, Pair> = {
  "a list that a loop fills": {
    native: [
      "declare const names: string[];",
      "const missing: string[] = [];",
      "for (const name of names) missing.push(name);",
      "const isComplete = missing.length === 0;",
      `if (!isComplete) ${restore}`,
    ],
    own: [
      "const missing: string[] = [];",
      "const isComplete = missing.length === 0;",
      `if (!isComplete) ${restore}`,
    ],
  },
  "a flag that a feature test sets": {
    native: [
      "const support = { native: false };",
      'support.native = "getHTML" in Element.prototype;',
      "const isNative = support.native;",
      `if (isNative) ${restore}`,
    ],
    own: [
      "const support = { native: false, other: false };",
      'support.other = "getHTML" in Element.prototype;',
      "const isNative = support.native;",
      `if (isNative) ${restore}`,
    ],
  },
  "a list inside an object": {
    native: [
      "const state: { items: string[] } = { items: [] };",
      'state.items.push("x");',
      `if (state.items.length > 0) ${restore}`,
    ],
    own: [
      "const state: { items: string[]; others: string[] } = { items: [], others: [] };",
      'state.others.push("x");',
      `if (state.items.length > 0) ${restore}`,
    ],
  },
  "an object that a copy changes": {
    native: [
      "const state = { inner: { on: false } };",
      "Object.assign(state.inner, { on: true });",
      `if (state.inner.on) ${restore}`,
    ],
    own: ["const state = { inner: { on: false } };", `if (state.inner.on) ${restore}`],
  },
  "another name of a list": {
    native: [
      "const list: string[] = [];",
      'const same = list; same.push("x");',
      `if (list.length) ${restore}`,
    ],
    own: [
      "const list: string[] = [], other: string[] = [];",
      'const same = other; same.push("x");',
      `if (list.length) ${restore}`,
    ],
  },
  "a function that changes its argument": {
    native: [
      "const state: { items: string[] } = { items: [] };",
      'function add(list: string[]) { list.push("x"); }',
      "add(state.items);",
      `if (state.items.length) ${restore}`,
    ],
    own: [
      "const state: { items: string[] } = { items: [] };",
      "function count(list: string[]) { return list.length; }",
      "console.log(count(state.items));",
      `if (state.items.length) ${restore}`,
    ],
  },
  "a function that changes an outer list": {
    native: [
      "const list: string[] = [];",
      'function fill() { console.log("a"); console.log("b"); list.push("x"); }',
      "fill();",
      `if (list.length) ${restore}`,
    ],
    own: [
      "const list: string[] = [], other: string[] = [];",
      'function fill() { console.log("a"); console.log("b"); other.push("x"); }',
      "fill();",
      `if (list.length) ${restore}`,
    ],
  },
  "a value taken out of an object": {
    native: [
      "const state = { inner: { on: false } };",
      "state.inner.on = true;",
      "const { on } = state.inner;",
      `if (on) ${restore}`,
    ],
    own: [
      "const state = { inner: { on: false, off: false } };",
      "state.inner.off = true;",
      "const { on } = state.inner;",
      `if (on) ${restore}`,
    ],
  },
  "a member of a name that the element has too": {
    native: [
      'element.id = "a";',
      'const state = { inner: { id: "" } };',
      'state.inner.id = "x";',
      `if (state.inner.id) ${restore}`,
    ],
    own: [
      'element.id = "a";',
      'const state = { inner: { id: "" } };',
      `if (state.inner.id) ${restore}`,
    ],
  },
  "a copy of an object that a function changes": {
    native: [
      "const defaults = { on: false };",
      'function arm() { console.log("a"); console.log("b"); defaults.on = true; }',
      "arm();",
      "const options = { ...defaults };",
      `if (options.on) ${restore}`,
    ],
    own: [
      "const defaults = { on: false, count: 0 };",
      'function arm() { console.log("a"); console.log("b"); defaults.count = 1; }',
      "arm();",
      "const options = { ...defaults };",
      `if (options.on) ${restore}`,
    ],
  },
  "a member that a function writes": {
    native: [
      "const state = { on: false };",
      'function start() { console.log("a"); console.log("b"); state.on = true; }',
      "start();",
      `if (state.on) ${restore}`,
    ],
    own: [
      "const state = { on: false };",
      'function start() { console.log("a"); console.log("b"); state.on = true; }',
      `if (state.on) ${restore}`,
      "start();",
    ],
  },
  "a list that a function reads": {
    native: [
      "const list: number[] = [];",
      'function add() { console.log("a"); console.log("b"); list.push(1); }',
      "add();",
      `if (list.length) ${restore}`,
    ],
    own: [
      "const list: number[] = [];",
      'function has() { console.log("a"); console.log("b"); return list.includes(1); }',
      "has();",
      `if (list.length) ${restore}`,
    ],
  },
  "a map with a method that an object of the file has too": {
    native: [
      'const flags = new Map<string, boolean>(), api = { set() { flags.set("on", true); } };',
      "api.set();",
      `if (flags.get("on")) ${restore}`,
    ],
    own: [
      'const flags = new Map<string, boolean>(), api = { set() { flags.set("off", true); } };',
      "api.set();",
      `if (flags.get("on")) ${restore}`,
    ],
  },
  "a case that only breaks": {
    native: [
      "declare const kind: string;",
      'switch (kind) { case "own": break; default: ' + restore + " }",
    ],
    own: [
      "declare const kind: string;",
      `switch (kind) { case "own": break; default: ${install} }`,
    ],
  },
  "the return of a short function": {
    native: [
      'function isNative() { try { return "getHTML" in Element.prototype; } catch { return false; } }',
      `if (isNative()) ${restore}`,
    ],
    own: [
      "function isNative() { try { return false; } catch { return false; } }",
      `if (isNative()) ${restore}`,
    ],
  },
};

describe.each(Object.entries(conditions))("a condition on %s", (_name, { native, own }) => {
  it("reports the native method if the condition may hold", async () => {
    expect(await endsNative(...replaced, ...native, read)).toBe(true);
  });

  it("stays silent if the condition cannot hold", async () => {
    expect(await endsNative(...replaced, ...own, read)).toBe(false);
  });
});

it("does not let a case that breaks run the next one", async () => {
  const pick = (first: string) =>
    `declare const kind: string;
    switch (kind) { case "native": ${first} break; default: ${install} }`;
  expect(await endsNative(element, pick(""), read)).toBe(true);
  expect(await endsNative(element, pick(install), read)).toBe(false);
});

it("lets another file change an exported object once the file has run", async () => {
  const source = `export const options = { on: false };
    ${element} ${install}
    if (options.on) ${restore}
    element.getHTML();
    export function show() {
      if (options.on) ${restore}
      element.getHTML();
    }`;
  const found = await lintTypedCopyDiagnostics(source);
  expect(found.map(([line]) => line)).toEqual([7]);
});

describe("two places that ask the platform for an element", () => {
  const first = `const first = document.querySelector("p")!;
  first.getHTML = () => "local";`;

  it("reports the native method after a delete on what may be the same element", async () => {
    const query = 'document.querySelector("p")!';
    expect(await endsNative(first, undo(query), "first.getHTML();")).toBe(true);
    expect(
      await endsNative(
        first,
        `function reset(target: Element) { console.log("a"); console.log("b"); ${undo("target")} }`,
        `reset(${query});`,
        "first.getHTML();",
      ),
    ).toBe(true);
  });

  it.each([
    ["an element of another interface", 'document.querySelector("button")!'],
    ["a new element", 'document.createElement("p")'],
    ["an element that nothing changes", null],
  ])("stays silent after a delete on %s", async (_name, target) => {
    const change = target ? undo(target) : 'console.log(document.querySelector("p")!.id);';
    expect(await endsNative(first, change, "first.getHTML();")).toBe(false);
  });

  it("reports a parameter that another exported function may have reset", async () => {
    const share = `export function replace(target: Element) { target.getHTML = () => "local"; }
    export function reset(target: Element) { ${undo("target")} }`;
    const lines = async (source: string) =>
      (await lintTypedCopyDiagnostics(source)).map(([line]) => line);
    expect(
      await lines(`${share}\nexport const read = (target: Element) => target.getHTML();`),
    ).toEqual([3]);
    expect(
      await lines(
        `${share}\nexport function both(target: Element) { target.getHTML = () => ""; target.getHTML(); }`,
      ),
    ).toEqual([]);
  });
});

describe("a namespace", () => {
  const view = (name: string) => `namespace View {
    ${name} const element: Element = document.createElement("div");
    element.getHTML = () => "local";
    export const show = () => element.getHTML();
  }`;

  it("reports the native method if other code can reach the element", async () => {
    const found = await lintTypedCopyDiagnostics(
      `${view("export")}\n${undo("View.element")}\nView.show();\nexport {};`,
    );
    expect(found).toEqual([[4, 39, "gethtml"]]);
  });

  it("stays silent if only the namespace has the element", async () => {
    expect(await lintTypedCopyDiagnostics(`${view("")}\nView.show();\nexport {};`)).toEqual([]);
  });
});
