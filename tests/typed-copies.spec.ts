import { expect, it } from "vitest";
import { reportingPolicyFor } from "./utils/policy";
import { lintTypedSource } from "./utils/typed-fixture";

async function diagnostics(source: string) {
  const messages = await lintTypedSource(source, {
    available: reportingPolicyFor("gethtml", "canvas-2d-color-management", "uint8array-base64-hex"),
    includeWebApis: { preset: "type-aware", only: ["gethtml", "canvas-2d-color-management"] },
    includeJsBuiltins: { preset: "type-aware", only: ["uint8array-base64-hex"] },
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

it("keeps the same decision through inference and a native annotation", async () => {
  const lines: string[] = [];
  const expected: [number, number, string][] = [];
  const builtin = "new Uint8Array(0)";
  const local = '{ toHex() { return "local"; } }';
  for (const [target, source, reports] of [
    [builtin, builtin, true],
    [builtin, local, false],
    ["{}", builtin, false],
    [local, builtin, false],
  ] as const) {
    const copy = `Object.assign(${target}, ${source})`;
    for (const expression of [
      copy,
      `const result = ${copy}; result`,
      `const result: Uint8Array = ${copy}; result`,
    ]) {
      const line = `{ ${expression}.toHex?.(); }`;
      lines.push(line);
      if (reports)
        expected.push([lines.length, line.lastIndexOf("toHex") + 1, "uint8array-base64-hex"]);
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
