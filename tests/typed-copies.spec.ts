import { expect, it } from "vitest";
import { reportingPolicyFor } from "./utils/policy";
import { lintTypedSource } from "./utils/typed-fixture";

async function diagnostics(source: string) {
  const messages = await lintTypedSource(source, {
    available: reportingPolicyFor(
      "gethtml",
      "canvas-2d-color-management",
      "uint8array-base64-hex",
      "array-by-copy",
      "array-at",
    ),
    includeWebApis: { preset: "type-aware", only: ["gethtml", "canvas-2d-color-management"] },
    includeJsBuiltins: {
      preset: "type-aware",
      only: ["uint8array-base64-hex", "array-by-copy", "array-at"],
    },
  });
  return messages.map(({ line, column, message }) => [
    line,
    column,
    message.match(/Feature ID: ([\w-]+)\./)?.[1],
  ]);
}

it("keeps the target's method when the source inherits it", async () => {
  expect(
    await diagnostics(`
    const el = document.createElement("div");
    const local: Pick<Element, "getHTML"> = { getHTML() { return "local"; } };
    el.getHTML();
    Object.assign({}, el).getHTML?.();
    Object.assign(local, el).getHTML();
    class Extra { getHTML() { return "extra"; } }
    Object.assign(el, new Extra()).getHTML();
    const source = document.createElement("div");
    const alias = source;
    Object.assign({}, source, source).getHTML?.();
    Object.assign({}, alias, source).getHTML?.();
    const copied = Object.assign({}, source);
    if ("getHTML" in copied) copied.getHTML?.();
  `),
  ).toEqual([
    [4, 8, "gethtml"],
    [8, 36, "gethtml"],
  ]);
});

it("checks the value at each access even when both receivers have the same type", async () => {
  expect(
    await diagnostics(`
    let panel: Element = Object.assign(document.createElement("div"), {
      getHTML() { return "local"; }
    });
    panel.getHTML();
    panel = document.createElement("div");
    panel.getHTML();
  `),
  ).toEqual([[7, 11, "gethtml"]]);
});

it("copies only enumerable own methods in source order", async () => {
  expect(
    await diagnostics(`
    const bound = new Uint8Array([1]);
    Object.defineProperty(bound, "toHex", { enumerable: true, value: bound.toHex.bind(bound) });
    const hidden = new Uint8Array([2]);
    Object.defineProperty(hidden, "toHex", { enumerable: false, value: () => "hidden" });
    const local = { toHex() { return "local"; } };
    Object.assign({}, local, bound, hidden).toHex();
    Object.assign({}, bound, local, hidden).toHex();
    Object.assign({}, hidden).toHex?.();
  `),
  ).toEqual([
    [3, 76, "uint8array-base64-hex"],
    [7, 45, "uint8array-base64-hex"],
  ]);
});

it("checks copied methods before reporting calls with matching options", async () => {
  expect(
    await diagnostics(`
    const canvas = document.createElement("canvas");
    canvas.getContext("2d", { colorSpace: "display-p3" });
    Object.assign({}, canvas).getContext?.("2d", { colorSpace: "display-p3" });
  `),
  ).toEqual([[3, 5, "canvas-2d-color-management"]]);
});

it("stops trusting a method after it can replace itself", async () => {
  expect(
    await diagnostics(`
    const panel: Element = Object.assign(document.createElement("div"), {
      getHTML(): string {
        this.getHTML = document.body.getHTML.bind(document.body);
        return "local";
      }
    });
    panel.getHTML();
    panel.getHTML();
  `),
  ).toEqual([
    [4, 38, "gethtml"],
    [9, 11, "gethtml"],
  ]);
});

it("matches the methods copied at runtime with and without an annotation", async () => {
  const bound = [1, 2];
  const boundMethod = bound.at.bind(bound);
  Object.defineProperty(bound, "at", { enumerable: true, value: boundMethod });
  const array = { code: "[1, 2]", create: () => [1, 2] };
  const empty = { code: "{}", create: () => ({}) };
  const local = {
    code: "{ at() { return 0; } }",
    create: () => ({ at: () => 0 }),
  };
  const installed = { code: "bound", create: () => bound };
  const lines = [
    "const bound = [1, 2];",
    'Object.defineProperty(bound, "at", { enumerable: true, value: bound.at.bind(bound) });',
  ];
  const expected: [number, number, string][] = [[2, lines[1].lastIndexOf("at") + 1, "array-at"]];

  for (const [target, ...sources] of [
    [array, array],
    [array, local],
    [empty, array],
    [local, array],
    [array, local, installed],
    [array, installed, local],
    [empty, installed, array],
  ] as const) {
    const result = Object.assign(target.create(), ...sources.map((source) => source.create()));
    const method: unknown = Reflect.get(result, "at");
    const args = [target, ...sources].map(({ code }) => code).join(", ");
    const copy = `Object.assign(${args})`;
    for (const line of [
      `{ ${copy}.at?.(0); }`,
      `{ const result = ${copy}; result.at?.(0); }`,
      `{ const result: number[] = ${copy}; result.at?.(0); }`,
    ]) {
      lines.push(line);
      if (method === Array.prototype.at || method === boundMethod) {
        expected.push([lines.length, line.lastIndexOf("at") + 1, "array-at"]);
      }
    }
  }
  expect(await diagnostics(lines.join("\n"))).toEqual(expected);
});

it("reports a method returned by a replacement for Object.assign", async () => {
  expect(
    await diagnostics(`
    globalThis.Object.assign = ((_target: object, source: object) => source) as typeof Object.assign;
    const el = document.createElement("div");
    Object.assign({}, el).getHTML();
  `),
  ).toEqual([[4, 27, "gethtml"]]);
});

it("distinguishes reading a global through an alias from replacing its method", async () => {
  expect(
    await diagnostics(`
    const saved = Object;
    const bytes = new Uint8Array(0);
    saved.keys({});
    Object.assign({}, bytes).toHex?.();
  `),
  ).toEqual([]);
  expect(
    await diagnostics(`
    const saved = Object;
    saved.assign = ((_target: object, source: object) => source) as typeof Object.assign;
    const bytes = new Uint8Array(0);
    Object.assign({}, bytes).toHex();
  `),
  ).toEqual([[5, 30, "uint8array-base64-hex"]]);
});

it("keeps the declared receiver on a long chain of aliases", async () => {
  const names = ["const a0 = new Uint8Array(0);"];
  for (let i = 1; i <= 3500; i++) {
    names.push(`const a${i}: Uint8Array = a${i - 1};`);
  }
  names.push("a3500.toHex();");
  expect(await diagnostics(names.join("\n"))).toEqual([[names.length, 7, "uint8array-base64-hex"]]);
});

it("keeps repeated reads of absent and constant methods silent", async () => {
  expect(
    await diagnostics(`
    const empty = Object.assign({}, new Uint8Array(0));
    empty.toHex?.();
    empty.toHex?.();
    const local: Pick<Element, "getHTML"> = { getHTML() { return "local"; } };
    const panel = Object.assign(document.createElement("div"), local);
    panel.getHTML();
    panel.getHTML();
    const same = Object === globalThis.Object;
    const plain = {} instanceof Object;
    const proto = Object.prototype;
    const method = Reflect.get(Element.prototype, "getHTML");
    const values: number[] = Object.assign([1, 2], { toReversed() { return [0]; } });
    for (let n = 0; n < 2; n++) values.toReversed();
  `),
  ).toEqual([]);
});

it("accounts for writes in destructuring and later loop iterations", async () => {
  expect(
    await diagnostics(`
    let bytes: Uint8Array = Object.assign(new Uint8Array(0), { toHex() { return "custom"; } });
    for (let i = 0; i < 2; i++) {
      bytes.toHex();
      bytes = new Uint8Array([1]);
    }
    const panel: Element = Object.assign(document.createElement("div"), {
      getHTML() { return "custom"; }
    });
    ({ getHTML: panel.getHTML } = document.body);
    panel.getHTML();
  `),
  ).toEqual([
    [4, 13, "uint8array-base64-hex"],
    [11, 11, "gethtml"],
  ]);
});

it("uses the same key for a local override and the subsequent call", async () => {
  expect(
    await diagnostics(`
    const method = "toHex";
    const bytes: Uint8Array = Object.assign(new Uint8Array(0), {
      [method]() { return "local"; }
    });
    bytes[method]();
  `),
  ).toEqual([]);
});

it("does not apply an old override after a later write to the same target", async () => {
  expect(
    await diagnostics(`
    const target = document.createElement("div");
    const panel: Element = Object.assign(target, { getHTML() { return "local"; } });
    Object.defineProperty(target, "getHTML", { value: Element.prototype.getHTML, writable: true });
    panel.getHTML();
  `),
  ).toEqual([
    [4, 73, "gethtml"],
    [5, 11, "gethtml"],
  ]);
});

it("rechecks the next call after an installed method runs", async () => {
  expect(
    await diagnostics(`
    const bytes = new Uint8Array([10]);
    Object.defineProperty(bytes, "toHex", {
      writable: true,
      value(this: Uint8Array) {
        this.toHex = Uint8Array.prototype.toHex;
        return "local";
      }
    });
    bytes.toHex();
    bytes.toHex();
  `),
  ).toEqual([
    [6, 14, "uint8array-base64-hex"],
    [6, 43, "uint8array-base64-hex"],
    [11, 11, "uint8array-base64-hex"],
  ]);
});

it("does not promote a structural copy when bind has been replaced", async () => {
  expect(
    await diagnostics(`
    const bytes = new Uint8Array([10]);
    const method = bytes.toHex;
    Object.defineProperty(method, "bind", { value: () => () => "local" });
    Object.defineProperty(bytes, "toHex", { enumerable: true, value: bytes.toHex.bind(bytes) });
    const copy: Pick<Uint8Array, "toHex"> = Object.assign({}, bytes);
    copy.toHex();
  `),
  ).toEqual([
    [3, 26, "uint8array-base64-hex"],
    [5, 76, "uint8array-base64-hex"],
  ]);
});

it("does not assume a write succeeds through a modified prototype", async () => {
  expect(
    await diagnostics(`
    const original = Element.prototype.getHTML;
    const { defineProperty } = Reflect;
    defineProperty(Element.prototype, "getHTML", {
      configurable: true, get() { return original; }, set() {}
    });
    const el: Element = Object.assign(document.createElement("div"), {
      getHTML() { return "local"; }
    });
    el.getHTML();
    const target = document.createElement("div");
    Object.assign(target, { getHTML() { return "local"; } }).getHTML();
  `),
  ).toEqual([
    [2, 40, "gethtml"],
    [10, 8, "gethtml"],
    [12, 62, "gethtml"],
  ]);
});

it("checks a method that replaces itself on the next loop iteration", async () => {
  expect(
    await diagnostics(`
    const el: Element = Object.assign(document.createElement("div"), {
      getHTML(): string {
        this.getHTML = document.body.getHTML.bind(document.body);
        return "local";
      }
    });
    for (let n = 0; n < 2; n++) el.getHTML();
  `),
  ).toEqual([
    [4, 38, "gethtml"],
    [8, 36, "gethtml"],
  ]);
});

it("keeps local overrides through stable aliases of Object.assign", async () => {
  expect(
    await diagnostics(`
    const { keys } = Object;
    const O = Object;
    const { assign: copy } = O;
    const local: Pick<Element, "getHTML"> = { getHTML() { return "local"; } };
    const panel = document.createElement("div");
    panel.id = "panel";
    Object.assign(panel, local).getHTML();
    O.assign(document.createElement("div"), local).getHTML();
    copy(document.createElement("div"), local).getHTML();
    const alsoCopy = copy;
    alsoCopy({}, document.createElement("div")).getHTML?.();
    copy(document.createElement("div"), {}).getHTML();
  `),
  ).toEqual([[13, 45, "gethtml"]]);
});

it("rejects a custom function with the type of Object.assign", async () => {
  expect(
    await diagnostics(`
    const helpers = {
      assign: ((_target: object, source: object) => source) as typeof Object.assign
    };
    const { assign } = helpers;
    assign({}, document.createElement("div")).getHTML();
  `),
  ).toEqual([[6, 47, "gethtml"]]);
});

it("preserves the native method when a setter intercepts a later copy", async () => {
  expect(
    await diagnostics(`
    const target = new Uint8Array([42]);
    const local: Pick<Uint8Array, "toHex"> = { toHex() { return "local"; } };
    if (target.length) Object.defineProperty(target, "toHex", {
      get() { return Reflect.get(Uint8Array.prototype, "toHex"); }, set() {}
    });
    Object.assign(target, local).toHex();
  `),
  ).toEqual([[7, 34, "uint8array-base64-hex"]]);
});

it("keeps a local override when another property changes", async () => {
  expect(
    await diagnostics(`
    const bytes = Object.assign(new Uint8Array(0), { toHex() { return "local"; } });
    bytes.toHex();
    const { from } = Uint8Array;
    Uint8Array.prototype.set = Uint8Array.prototype.set;
  `),
  ).toEqual([]);
});

it("does not assume a replacement for Function.prototype.bind returns a native method", async () => {
  expect(
    await diagnostics(`
    Function.prototype.bind = (() => () => "local") as typeof Function.prototype.bind;
    const bytes = new Uint8Array([10]);
    Object.defineProperty(bytes, "toHex", { enumerable: true, value: bytes.toHex.bind(bytes) });
    const copy: Pick<Uint8Array, "toHex"> = Object.assign({}, bytes);
    copy.toHex();
  `),
  ).toEqual([[4, 76, "uint8array-base64-hex"]]);
});

it("keeps the type of an instance created by a decorated class", async () => {
  expect(
    await diagnostics(`
    function replace(_target: typeof Bytes) { return Uint8Array; }
    @replace
    class Bytes { toHex() { return "local"; } }
    const bytes: Uint8Array = new Bytes() as Uint8Array;
    bytes.toHex();
  `),
  ).toEqual([[6, 11, "uint8array-base64-hex"]]);
});

it("keeps the method of a customized element constructed with spread arguments", async () => {
  expect(
    await diagnostics(`
    class Action extends HTMLButtonElement {
      getHTML = document.body.getHTML.bind(document.body);
    }
    customElements.define("x-action", Action, { extends: "button" });
    const button = document.createElement(...["button", { is: "x-action" }]);
    Object.assign({}, button).getHTML();
  `),
  ).toEqual([
    [3, 31, "gethtml"],
    [7, 31, "gethtml"],
  ]);
});

it("distinguishes an indexed write from replacing a method", async () => {
  expect(
    await diagnostics(`
    const bytes = new Uint8Array([2]);
    const local: Pick<Uint8Array, "toHex"> = { toHex: () => "local" };
    bytes[0] = 3;
    Object.assign(bytes, local).toHex();
  `),
  ).toEqual([]);
});

it("checks bind on the method shared by all instances", async () => {
  expect(
    await diagnostics(`
    const bytes = new Uint8Array([10]);
    Object.defineProperty(Uint8Array.prototype.toHex, "bind", { value: () => () => "local" });
    Object.defineProperty(bytes, "toHex", { enumerable: true, value: bytes.toHex.bind(bytes) });
    const copy: Pick<Uint8Array, "toHex"> = Object.assign({}, bytes);
    copy.toHex();
  `),
  ).toEqual([
    [3, 48, "uint8array-base64-hex"],
    [4, 76, "uint8array-base64-hex"],
  ]);
});
