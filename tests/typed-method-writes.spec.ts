import { promises as fs } from "node:fs";
import { expect, it } from "vitest";
import { reportingPolicyFor } from "./utils/policy";
import {
  lintTypedCopyDiagnostics as diagnostics,
  inertStatements,
} from "./utils/typed-copy-diagnostics";
import { createTypedFixture, lintTypedFixture } from "./utils/typed-fixture";

it("reports getHTML only after a reassignment restores the native method", async () => {
  expect(
    await diagnostics(`
    function renderPreview() {
      let panel: Element & { getHTML(): string } = document.createElement("div");
      panel = Object.assign(document.createElement("div"), { getHTML() { return "local"; } });
      panel.getHTML();
      panel = document.createElement("div");
      panel.getHTML();
    }
  `),
  ).toEqual([[7, 13, "gethtml"]]);
});

it.each(inertStatements)(
  "reports only the native method from an identity function: %s",
  async (inert) => {
    expect(
      await diagnostics(`
    function keep<T>(value: T) { return value; } ${inert}
    const preview: Element & { getHTML(): string } = keep(
      Object.assign(document.createElement("div"), { getHTML() { return "preview"; } })
    );
    preview.getHTML();
    const original = keep(document.createElement("div"));
    original.getHTML();
  `),
    ).toEqual([[8, 14, "gethtml"]]);
  },
);

it("reports the native method when an identity function can be replaced by eval", async () => {
  expect(
    await diagnostics(`
    function keep(value: Element) { return value; }
    eval("keep = () => document.createElement('div')");
    const preview = keep(
      Object.assign(document.createElement("div"), { getHTML() { return "preview"; } })
    );
    preview.getHTML();
  `),
  ).toEqual([[7, 13, "gethtml"]]);
});

it.each([
  { caseName: "a later target declaration", setup: "" },
  { caseName: "an unrelated read", setup: 'Reflect.get({id: 1}, "id");' },
  {
    caseName: "a descriptor on another object",
    setup: 'Object.defineProperty({}, "toHex", { value: 1 });',
  },
])("keeps the queued toHex copy with $caseName", async ({ setup }) => {
  expect(
    await diagnostics(`
    const local: Pick<Uint8Array, "toHex"> = { toHex() { return "local"; } };
    ${setup}
    function run() {
      const copy = Object.assign(target, local);
      queueMicrotask(() => copy.toHex());
    }
    const target = new Uint8Array([42]);
    run();
  `),
  ).toEqual([]);
});

it.each([
  {
    name: "keeps local getHTML after setAttribute",
    source: `
    const target = document.createElement("div");
    const local: Pick<Element, "getHTML"> = { getHTML() { return "local"; } };
    target.setAttribute("id", "x");
    Object.assign(target, local).getHTML();
  `,
    expected: [],
  },
  {
    name: "reports getHTML after setAttribute",
    source: `
    const target = document.createElement("div");
    target.setAttribute("id", "x");
    Object.assign(target, { id: "" }).getHTML();
  `,
    expected: [[4, 39, "gethtml"]],
  },
  {
    name: "keeps the separately copied getHTML",
    source: `
    const element: Element & { getHTML(): string } = document.createElement("div");
    Object.assign(element, { getHTML() { return "local"; } });
    element.getHTML();
  `,
    expected: [],
  },
  ...inertStatements.map((inert) => ({
    name: `keeps local toReversed: ${inert}`,
    source: `
    ${inert}
    const local: Pick<number[], "toReversed"> = { toReversed() { return [0]; } };
    Object.assign([1, 2], local).toReversed();
  `,
    expected: [],
  })),
])("$name", async ({ source, expected }) => {
  expect(await diagnostics(source)).toEqual(expected);
});

it("keeps a write made by a replacement for an inspection method", async () => {
  expect(
    await diagnostics(`
    Object.keys = (value: object) => {
      const method = Reflect.get(value, "toReversed");
      Object.defineProperty(value, "toReversed", { get() { return method; }, set() {} });
      return [];
    };
    Object.keys(Object.getPrototypeOf([]));
    const copy: number[] = Object.assign([1, 2], { toReversed() { return [0]; } });
    copy.toReversed();
  `),
  ).toEqual([[9, 10, "array-by-copy"]]);
});

const interceptToHex = `const proto = new Uint8Array(0).constructor.prototype;
    const original = Reflect.get(proto, "toHex");
    Object.defineProperty(proto, "toHex", { get() { return original; }, set() {} });`;

it.each([
  {
    name: "reports getHTML after inherited setter",
    source: `
    Object.defineProperty(Object.getPrototypeOf(Object.getPrototypeOf(document.createElement("div"))), "getHTML", {
      get() { return Reflect.get(Element.prototype, "getHTML"); },
      set() {}
    });
    const target = document.createElement("div");
    const local: Pick<Element, "getHTML"> = { getHTML() { return "local"; } };
    target.setAttribute("id", "x");
    Object.assign(target, local).getHTML();
  `,
    expected: [[9, 34, "gethtml"]],
  },
  {
    name: "reports getHTML after own setter",
    source: `
    const target = document.createElement("div");
    const local = { getHTML() { return "local"; } };
    Object.defineProperty(target, "getHTML", {
      get() { return Reflect.get(Element.prototype, "getHTML"); },
      set() {}
    });
    Object.assign(target, local).getHTML();
  `,
    expected: [[8, 34, "gethtml"]],
  },
  {
    name: "reports toHex after a constructor setter",
    source: `
    ${interceptToHex}
    const copy: Uint8Array = Object.assign(new Uint8Array([42]), { toHex() { return "local"; } });
    copy.toHex();
  `,
    expected: [[6, 10, "uint8array-base64-hex"]],
  },
  {
    name: "keeps toHex copied before setter",
    source: `
    const copy: Uint8Array = Object.assign(new Uint8Array([42]), { toHex() { return "local"; } });
    ${interceptToHex}
    copy.toHex();
  `,
    expected: [],
  },
  {
    name: "keeps toHex after constructor swap",
    source: `
    class Packet extends Uint8Array {}
    Uint8Array.prototype.constructor = Packet;
    ${interceptToHex}
    const copy: Uint8Array = Object.assign(new Uint8Array([42]), { toHex() { return "local"; } });
    copy.toHex();
  `,
    expected: [],
  },
])("$name", async ({ source, expected }) => {
  expect(await diagnostics(source)).toEqual(expected);
});

const nativeToHex = 'const original = Reflect.get(Uint8Array.prototype, "toHex");';
const toHexAccessor = `${nativeToHex}
    const descriptor = { get() { return original; }, set() {}, configurable: true };`;
const typedToHexCopy =
  'const copy: Uint8Array = Object.assign(bytes, { toHex() { return "local"; } });';

it("reports native toHex when a setter is installed through a prototype alias", async () => {
  expect(
    await diagnostics(`
    const bytes = new Uint8Array([42]);
    const original = Reflect.get(new Uint8Array(0), "toHex");
    const descriptor = { get() { return original; }, set() {}, configurable: true };
    const seed = new Uint8Array(0);
    const proto = seed.constructor.prototype;
    Reflect.defineProperty(proto, "toHex", descriptor);
    ${typedToHexCopy}
    copy.toHex();
  `),
  ).toEqual([[9, 10, "uint8array-base64-hex"]]);
});

it.each([
  {
    name: "reports toHex for the default argument",
    parameter: "seed = new Uint8Array(0)",
    invocation: "install();",
    expected: [[10, 10, "uint8array-base64-hex"]],
  },
  {
    name: "reports toHex for a destructured argument",
    parameter: "{seed}: {seed: Uint8Array}",
    invocation: "install({seed: new Uint8Array(0)});",
    expected: [[10, 10, "uint8array-base64-hex"]],
  },
  {
    name: "reports toHex for fresh helper argument",
    invocation: "install(new Uint8Array(0));",
    expected: [[10, 10, "uint8array-base64-hex"]],
  },
  {
    name: "reports toHex for local helper argument",
    invocation: "const seed = new Uint8Array(0);\n    install(seed);",
    expected: [[11, 10, "uint8array-base64-hex"]],
  },
  {
    name: "keeps toHex with an uncalled installer",
    invocation: "const seed = new Uint8Array(0);\n    const prepare = () => install(seed);",
    expected: [],
  },
])("$name", async ({ parameter = "seed: Uint8Array", invocation, expected }) => {
  expect(
    await diagnostics(`
    ${toHexAccessor}
    function install(${parameter}) {
      Object.defineProperty(seed.constructor.prototype, "toHex", descriptor);
    }
    ${invocation}
    const bytes = new Uint8Array([42]);
    ${typedToHexCopy}
    copy.toHex();
  `),
  ).toEqual(expected);
});

const toHexTarget = "const bytes = new Uint8Array([42]);";
const setToHexAccessor = 'Object.defineProperty(seed.constructor.prototype, "toHex", descriptor);';
it.each([
  {
    name: "reports toHex after a finally block installs a setter",
    statements: [toHexTarget, `try { void 0; } finally { ${setToHexAccessor} }`, typedToHexCopy],
    expected: [[8, 10, "uint8array-base64-hex"]],
  },
  {
    name: "reports toHex when Reflect.defineProperty is destructured",
    statements: [
      toHexTarget,
      'const {defineProperty} = Reflect; defineProperty(seed.constructor.prototype, "toHex", descriptor);',
      typedToHexCopy,
    ],
    expected: [[8, 10, "uint8array-base64-hex"]],
  },
  {
    name: "reports toHex if setter precedes copy",
    statements: [toHexTarget, setToHexAccessor, typedToHexCopy],
    expected: [[8, 10, "uint8array-base64-hex"]],
  },
  {
    name: "keeps local toHex after a later setter",
    statements: [toHexTarget, typedToHexCopy, setToHexAccessor],
    expected: [],
  },
  {
    name: "reports toHex if setter precedes target",
    statements: [setToHexAccessor, toHexTarget, typedToHexCopy],
    expected: [[8, 10, "uint8array-base64-hex"]],
  },
  {
    name: "keeps toHex with a setter on toText",
    statements: [
      'Object.defineProperty(seed.constructor.prototype, "toText", descriptor);',
      toHexTarget,
      typedToHexCopy,
    ],
    expected: [],
  },
])("$name", async ({ statements, expected }) => {
  expect(
    await diagnostics(`
    ${toHexAccessor}
    const seed = new Uint8Array(0);
    ${statements.join("\n    ")}
    copy.toHex();
  `),
  ).toEqual(expected);
});

it.each([
  {
    name: "reports toHex for the original argument",
    receiver: "initial",
    expected: [[13, 10, "uint8array-base64-hex"]],
  },
  {
    name: "keeps toHex after parameter assignment",
    receiver: "seed",
    expected: [],
  },
])("$name", async ({ receiver, expected }) => {
  expect(
    await diagnostics(`
    ${toHexAccessor}
    class Packet extends Uint8Array {}
    function install(seed: Uint8Array, next: Uint8Array) {
      const initial = seed;
      seed = next;
      Reflect.defineProperty(${receiver}.constructor.prototype, "toHex", descriptor);
    }
    install(new Uint8Array(0), new Packet(0));
    const bytes = new Uint8Array([42]);
    ${typedToHexCopy}
    copy.toHex();
  `),
  ).toEqual(expected);
});

it.each([
  {
    name: "reports toHex if setter writes toText",
    key: "toText",
    expected: [[13, 10, "uint8array-base64-hex"]],
  },
  {
    name: "keeps toHex if setter stores toHex",
    key: "toHex",
    expected: [],
  },
])("$name", async ({ key, expected }) => {
  expect(
    await diagnostics(`
    ${nativeToHex}
    const seed = new Uint8Array(0);
    Object.defineProperty(seed.constructor.prototype, "toHex", {
      get() { return original; },
      set(this: Uint8Array, value: () => string) {
        Object.defineProperty(this, "${key}", { value });
      },
      configurable: true,
    });
    const bytes = new Uint8Array([42]);
    ${typedToHexCopy}
    copy.toHex();
  `),
  ).toEqual(expected);
});

it.each([
  { name: "copy", write: 'Object.assign(bytes, { toHex() { return "local"; } });' },
  { name: "direct write", write: 'bytes.toHex = () => "local";' },
])("reports native toHex after a $name hits its setter", async ({ write }) => {
  expect(
    await diagnostics(`
    ${toHexAccessor}
    const bytes = new Uint8Array([42]);
    Object.defineProperty(new Uint8Array(0).constructor.prototype, "toHex", descriptor);
    ${write}
    bytes.toHex();
  `),
  ).toEqual([[7, 11, "uint8array-base64-hex"]]);
});

const localToHex = '{ toHex() { return "local"; } }';
const assignToHex = `Object.assign(bytes, ${localToHex});`;
const copyToHex = `const copy = ${assignToHex}`;

it.each([
  { order: "before", statements: [setToHexAccessor, copyToHex], lines: [9] },
  { order: "after", statements: [copyToHex, setToHexAccessor], lines: [] },
])("resolves toHex with a setter installed $order copying", async ({ statements, lines }) => {
  expect(
    await diagnostics(`
    ${toHexAccessor}
    function run() {
      const seed = new Uint8Array(0);
      ${toHexTarget}
      ${statements.join("\n      ")}
      copy.toHex();
    }
    run();
  `),
  ).toEqual(lines.map((line) => [line, 12, "uint8array-base64-hex"]));
});

it.each([
  { step: "writes immediately", value: "1", prefix: "", lines: [12] },
  { step: "writes in a return expression", value: "1", prefix: "return ", lines: [12] },
  { step: "awaits before writing", value: "await 1", prefix: "", lines: [] },
])("resolves toHex when an async installer $step", async ({ value, prefix, lines }) => {
  expect(
    await diagnostics(`
    ${toHexAccessor}
    const seed = new Uint8Array(0);
    async function install() {
      const value = ${value};
      ${prefix}${setToHexAccessor}
    }
    install();
    ${toHexTarget}
    ${assignToHex}
    bytes.toHex();
  `),
  ).toEqual(lines.map((line) => [line, 11, "uint8array-base64-hex"]));
});

it.each([
  { name: "copy", write: assignToHex },
  { name: "direct write", write: 'bytes.toHex = () => "local";' },
])(
  "reports native toHex after a $name when the getter has multiple statements",
  async ({ write }) => {
    expect(
      await diagnostics(`
    ${nativeToHex}
    ${toHexTarget}
    const seed = new Uint8Array(0);
    Object.defineProperty(seed.constructor.prototype, "toHex", {
      get() {
        const method = original;
        return method;
      },
      set() {},
    });
    ${write}
    bytes.toHex();
  `),
    ).toEqual([[13, 11, "uint8array-base64-hex"]]);
  },
);

it("reports native toHex after redefining only the setter", async () => {
  expect(
    await diagnostics(`
    ${toHexAccessor}
    const seed = new Uint8Array(0);
    ${setToHexAccessor}
    Object.defineProperty(seed.constructor.prototype, "toHex", { set() {} });
    ${toHexTarget}
    ${assignToHex}
    bytes.toHex();
  `),
  ).toEqual([[9, 11, "uint8array-base64-hex"]]);
});

it("reports native toHex when the descriptor references a setter", async () => {
  expect(
    await diagnostics(`
    ${nativeToHex}
    function discard() {}
    const descriptor = { get() { return original; }, set: discard };
    const seed = new Uint8Array(0);
    ${setToHexAccessor}
    ${toHexTarget}
    ${assignToHex}
    bytes.toHex();
  `),
  ).toEqual([[9, 11, "uint8array-base64-hex"]]);
});

it("keeps the copied method until an alias deletes that key", async () => {
  expect(
    await diagnostics(`
    const local: Pick<Uint8Array, "toHex"> = { toHex() { return "local"; } };
    const copy = Object.assign(new Uint8Array([42]), local);
    const alias = copy;
    copy.toHex();
    Reflect.deleteProperty(alias, "valueOf");
    copy.toHex();
    Reflect.deleteProperty(alias, "toHex");
    copy.toHex();
  `),
  ).toEqual([[9, 10, "uint8array-base64-hex"]]);
});

const replaceSourceToHex = "source.toHex = Uint8Array.prototype.toHex;";
it.each([
  {
    order: "before copying",
    statements: [replaceSourceToHex, "run();"],
    locations: [
      [5, 33],
      [8, 41],
    ],
  },
  { order: "after copying", statements: ["run();", replaceSourceToHex], locations: [[9, 41]] },
  {
    order: "after both calls finish",
    statements: ["run();", "run();", 'source.toHex = () => "next";'],
    locations: [],
  },
  {
    order: "in a helper after the copy",
    statements: ['function refresh() { source.toHex = () => "next"; }', "run();", "refresh();"],
    locations: [],
  },
])("resolves toHex when the source changes $order", async ({ statements, locations }) => {
  expect(
    await diagnostics(`
    const source: Pick<Uint8Array, "toHex"> = ${localToHex};
    function run() {
      const copy = Object.assign(target, source);
      queueMicrotask(() => copy.toHex());
    }
    const target = new Uint8Array([42]);
    ${statements.join("\n    ")}
  `),
  ).toEqual(locations.map(([line, column]) => [line, column, "uint8array-base64-hex"]));
});

it.each([
  { name: "the attribute is unobserved", attribute: "title", format: "full", expected: [] },
  { name: "the callback returns early", attribute: "format", format: "short", expected: [] },
  {
    name: "the callback installs a setter",
    attribute: "format",
    format: "full",
    expected: [[17, 10, "gethtml"]],
  },
])("checks the copy when $name", async ({ attribute, format, expected }) => {
  expect(
    await diagnostics(`
    const key = "getHTML";
    customElements.define("article-preview", class extends HTMLElement {
      static get observedAttributes() { return ["format"]; }
      attributeChangedCallback(name: string, oldValue: string | null, value: string | null) {
        if (value !== "full") return;
        Object.defineProperty(this, key, {
          get() { return Reflect.get(Element.prototype, key); },
          set() {},
        });
      }
    });
    const target = document.createElement("article-preview");
    target.setAttribute("${attribute}", "${format}");
    const local: Pick<Element, "getHTML"> = { getHTML() { return "summary"; } };
    const copy: Element & typeof local = Object.assign(target, local);
    copy.getHTML();
  `),
  ).toEqual(expected);
});

it.each([
  { name: "before the read", first: true, expected: [[5, 48, "uint8array-base64-hex"]] },
  { name: "after the read", first: false, expected: [] },
])("checks toHex when a microtask deletes it $name", async ({ first, expected }) => {
  const remove = 'queueMicrotask(() => Reflect.deleteProperty(bytes, "toHex"));';
  expect(
    await diagnostics(`
    const local: Pick<Uint8Array, "toHex"> = { toHex() { return "local"; } };
    function format() {
      const copy = Object.assign(bytes, local);
      return Promise.resolve().then(() => copy.toHex());
    }
    const bytes = new Uint8Array([42]);
    ${first ? remove : ""}
    void format();
    ${first ? "" : remove}
  `),
  ).toEqual(expected);
});

const createPreview = 'const target = document.createElement("article-preview");';
const registerPreview = 'customElements.define("article-preview", Preview);';

it.each([
  { when: "before registration", steps: [createPreview, registerPreview], expected: [] },
  {
    when: "after registration",
    steps: [registerPreview, createPreview],
    expected: [[16, 34, "gethtml"]],
  },
  {
    when: "before an explicit upgrade",
    steps: [createPreview, registerPreview, "customElements.upgrade(target);"],
    expected: [[17, 34, "gethtml"]],
  },
])("checks getHTML on an element created $when", async ({ steps, expected }) => {
  expect(
    await diagnostics(`
    function preserve(el: Element) {
      Object.defineProperty(el, "getHTML", {
        get() { return Reflect.get(Element.prototype, "getHTML"); },
        set() {},
      });
    }
    class Preview extends HTMLElement {
      static observedAttributes = ["id"];
      attributeChangedCallback() { preserve(this); }
    }
    ${steps.join("\n    ")}
    target.setAttribute("id", "article");
    const local: Pick<Element, "getHTML"> = { getHTML() { return "excerpt"; } };
    Object.assign(target, local).getHTML();
  `),
  ).toEqual(expected);
});

it.each([
  { first: "original", second: '() => "local"', expected: [[10, 10, "uint8array-base64-hex"]] },
  { first: '() => "local"', second: "original", expected: [] },
])("keeps the value captured by the first getter ($first)", async ({ first, second, expected }) => {
  expect(
    await diagnostics(`
    const seed = new Uint8Array(0);
    const original = Reflect.get(seed, "toHex");
    function install(proto: object, key: string, saved: unknown) {
      Object.defineProperty(proto, key, { get() { return saved; }, set() {} });
    }
    install(seed.constructor.prototype, "toHex", ${first});
    install(seed.constructor.prototype, "toBase64", ${second});
    const copy = Object.assign(new Uint8Array([42]), ${localToHex});
    copy.toHex();
  `),
  ).toEqual(expected);
});

it("keeps the constructor captured before its replacement", async () => {
  expect(
    await diagnostics(`
    ${nativeToHex}
    const seed = new Uint8Array(0);
    const { constructor: ctor } = seed;
    seed.constructor = Array;
    Object.defineProperty(ctor.prototype, "toHex", { get() { return original; }, set() {} });
    const copy = Object.assign(new Uint8Array([42]), ${localToHex});
    copy.toHex();
  `),
  ).toEqual([[8, 10, "uint8array-base64-hex"]]);
});

it("ignores keys added to the source after copying", async () => {
  expect(
    await diagnostics(`
    const seed = new Uint8Array(0);
    const source: Partial<Pick<Uint8Array, "toHex">> = {};
    Object.assign(seed, source);
    source.toHex = () => "local";
    const original = Reflect.get(seed, "toHex");
    Object.defineProperty(seed.constructor.prototype, "toHex", {
      get() { return original; }, set() {},
    });
    const copy = Object.assign(new Uint8Array([42]), ${localToHex});
    copy.toHex();
  `),
  ).toEqual([[11, 10, "uint8array-base64-hex"]]);
});

it("ignores a failed redefinition of a non-configurable method", async () => {
  expect(
    await diagnostics(`
    ${nativeToHex}
    ${toHexTarget}
    Object.defineProperty(bytes, "toHex", { value: original, configurable: false });
    Reflect.defineProperty(bytes, "toHex", { value: () => "local" });
    bytes.toHex();
  `),
  ).toEqual([[6, 11, "uint8array-base64-hex"]]);
});

it("does not apply a later eval to an earlier call", async () => {
  expect(
    await diagnostics(`
    ${toHexTarget}
    const local: Pick<Uint8Array, "toHex"> = ${localToHex};
    Object.assign(bytes, local).toHex();
    eval('Object.defineProperty(bytes, "toHex", { get() { return Uint8Array.prototype.toHex; }, set() {} })');
    Object.assign(bytes, local).toHex();
  `),
  ).toEqual([[6, 33, "uint8array-base64-hex"]]);
});

it("reports a native method restored between the copy and its queued read", async () => {
  expect(
    await diagnostics(`
    const source: Pick<Uint8Array, "toHex"> = ${localToHex};
    function run() {
      const copy: Uint8Array = Object.assign(target, source);
      queueMicrotask(() => copy.toHex());
    }
    const target = new Uint8Array([42]);
    queueMicrotask(() => queueMicrotask(() => Reflect.deleteProperty(target, "toHex")));
    await Promise.resolve();
    run();
  `),
  ).toEqual([
    [5, 33, "uint8array-base64-hex"],
    [9, 5, "top-level-await"],
  ]);
});

it("uses the inherited constructor after deleting a replacement", async () => {
  expect(
    await diagnostics(`
    ${toHexAccessor}
    const seed = new Uint8Array(0);
    seed.constructor = Array;
    Reflect.deleteProperty(seed, "constructor");
    const { constructor: ctor } = seed;
    Object.defineProperty(ctor.prototype, "toHex", descriptor);
    const copy = Object.assign(new Uint8Array([42]), ${localToHex});
    copy.toHex();
  `),
  ).toEqual([[10, 10, "uint8array-base64-hex"]]);
});

it("tells a new method from a call if the library is too old to declare it", async () => {
  const fixture = await createTypedFixture(
    `const own = new Set([1]);
(own as any).union = () => new Set();
(own as any).union(own);
(new Set([1]) as any).union(own);`,
    { target: "ES2023" },
  );
  try {
    const messages = await lintTypedFixture(fixture, {
      available: reportingPolicyFor("set-methods"),
      includeJsBuiltins: { preset: "type-aware", only: ["set-methods"] },
    });
    expect(messages.map(({ line }) => line)).toEqual([4]);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});
