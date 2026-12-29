import { promises as fs } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CommonRuleOptions } from "../src/config";
import { reportingPolicyFor } from "./utils/policy";
import { lintTypedCopyDiagnostics as diagnostics } from "./utils/typed-copy-diagnostics";
import { createTypedFixture, lintTypedFixture, lintTypedSource } from "./utils/typed-fixture";

async function reportedLines(feature: string, source: string) {
  const options: CommonRuleOptions = {
    available: reportingPolicyFor(feature),
    includeWebApis: { preset: "type-aware", only: [feature] },
    includeJsBuiltins: { preset: "type-aware", only: [feature] },
  };
  const messages = await lintTypedSource(source, options);
  return messages
    .filter(({ message }) => message.endsWith(`Feature ID: ${feature}.`))
    .map(({ line }) => line);
}

const element = 'const element: Element = document.createElement("div");';
const local = 'const local: Pick<Element, "getHTML"> = { getHTML() { return "local"; } };';

describe("equal programs", () => {
  const installs = [
    "Object.assign(element, local);",
    "const { assign } = Object; assign(element, local);",
    "const tools = Object; tools.assign(element, local);",
    "const assign = Object.assign; assign(element, local);",
    "Object.assign.call(null, element, local);",
    "Reflect.apply(Object.assign, null, [element, local]);",
    "const target = element; Object.assign(target, local);",
    "function install(target: Element) { Object.assign(target, local); } install(element);",
    "((target: Element) => Object.assign(target, local))(element);",
    "for (const target of [element]) Object.assign(target, local);",
    "[element].forEach((target) => Object.assign(target, local));",
    "for (const key in local) (element as any)[key] = (local as any)[key];",
    "try { Object.assign(element, local); } finally { void 0; }",
    "element.getHTML = local.getHTML;",
    'element["getHTML"] = () => "local";',
    'const key = "getHTML"; element[key] = local[key];',
    'Reflect.set(element, "getHTML", local.getHTML);',
    'Object.defineProperty(element, "getHTML", { value: local.getHTML, configurable: true });',
    'Object.defineProperty(element, "getHTML", { get: () => local.getHTML, configurable: true });',
    "const holder = { element }; Object.assign(holder.element, local);",
  ];

  it.each(installs)("keeps a method installed by %s", async (install) => {
    expect(await diagnostics([element, local, install, "element.getHTML();"].join("\n"))).toEqual(
      [],
    );
  });

  it.each(installs)("reports the native method after a delete undoes %s", async (install) => {
    const restore = 'Reflect.deleteProperty(element, "getHTML");';
    expect(
      await diagnostics([element, local, install, restore, "element.getHTML();"].join("\n")),
    ).toEqual([[5, 9, "gethtml"]]);
  });

  it.each([
    'const element: Element = Object.assign(document.createElement("div"), { id: "x" });',
    'const element: Element = document.createElement("div"); element.id = "x";',
    'const element: Element = document.createElement("div"); Object.assign({ element }, { getHTML: 1 });',
    'const element: Element = document.createElement("div"); ({ getHTML() { return "other"; } }).getHTML();',
  ])("reports a native method that nothing replaced: %s", async (setup) => {
    expect(await diagnostics(`${setup}\nelement.getHTML();`)).toEqual([[2, 9, "gethtml"]]);
  });
});

describe("the only place that names a member", () => {
  it.each([
    'element.getHTML = () => "local";',
    '(element.getHTML as unknown) = () => "local";',
    '(element.getHTML satisfies unknown) = () => "local";',
    'element.getHTML! = () => "local";',
    '((element.getHTML) as unknown) = () => "local";',
    '[element.getHTML] = [() => "local"];',
    '({ made: element.getHTML } = { made: () => "local" });',
    'Object.assign(element, { getHTML<T>(value?: T) { return "local"; } });',
  ])("replaces it: %s", async (install) => {
    expect(await diagnostics(`${element}\n${install}\nelement.getHTML();`)).toEqual([]);
  });

  it.each([
    "const read = element.getHTML as unknown;",
    "const read = (element.getHTML);",
    "const read = [element.getHTML];",
    "if (Boolean(element.getHTML)) { void 0; }",
  ])("only reads it: %s", async (read) => {
    const reported = await diagnostics(`${element}\n${read}\nelement.getHTML();`);
    expect(reported.map(([line]) => line)).toEqual([2, 3]);
  });
});

describe("classes in the file", () => {
  const widget = `class Widget extends HTMLElement {}
interface Widget { getHTML(): string }
class Serializable { getHTML() { return "mixed"; } }`;
  const reads = `declare const widget: Widget;
widget.getHTML();
new Widget().getHTML();
export const serialize = (value: Widget) => value.getHTML();`;

  it.each([
    "Object.assign(Widget.prototype, { getHTML() { return 'mixed'; } });",
    "Widget.prototype.getHTML = Serializable.prototype.getHTML;",
    // The mixin helper from the TypeScript handbook.
    `function applyMixins(derived: any, constructors: any[]) {
  constructors.forEach((base) => {
    Object.getOwnPropertyNames(base.prototype).forEach((name) => {
      Object.defineProperty(
        derived.prototype,
        name,
        Object.getOwnPropertyDescriptor(base.prototype, name) || Object.create(null),
      );
    });
  });
}
applyMixins(Widget, [Serializable]);`,
  ])("stays silent for a member mixed into the class: %s", async (mixin) => {
    expect(await reportedLines("gethtml", [widget, mixin, reads].join("\n"))).toEqual([]);
  });

  it("reports an inherited member that only an interface announces", async () => {
    expect(
      await reportedLines(
        "gethtml",
        [widget, "Object.assign(Serializable.prototype, { getHTML: () => 'x' });", reads].join(
          "\n",
        ),
      ),
    ).toEqual([6, 7, 8]);
  });
});

it("lets a cast to a class decide, and looks behind every other cast", async () => {
  expect(
    await reportedLines(
      "gethtml",
      `class Panel extends HTMLElement { getHTML() { return "panel"; } }
      class Report { getHTML() { return "report"; } }
      interface Shape { getHTML(): string }
      const helper = { getHTML: () => "helper" };
      declare const el: HTMLElement;
      (el as Panel).getHTML();
      (el as unknown as Report).getHTML();
      (el as HTMLElement & typeof helper).getHTML();
      (el as any).getHTML();
      (el as unknown as Shape).getHTML();
      el!.getHTML();
      (el satisfies Element).getHTML();`,
    ),
  ).toEqual([9, 10, 11, 12]);
});

it.each([
  [
    "to one of its types",
    "string-at",
    `interface Cursor { at(index: number): number }
    declare const source: string | Cursor;
    (source as Cursor).at(0);
    (<Cursor>source).at(0);
    (source as unknown as Cursor).at(0);
    ((source as Cursor) as any).at(0);
    const { at } = source as Cursor;
    source.at(0);`,
    [8],
  ],
  [
    "to a description of one of its types",
    "string-at",
    `interface Cursor<Item> { at(index: number): Item }
    interface Reader extends Cursor<number> { size: number }
    declare const source: string | Cursor<number>;
    (source as Reader).at(0);
    (source as Cursor<any>).at(0);
    (source as { at(index: number): number }).at(0);
    (source as unknown as Record<string, () => void>).at();`,
    [],
  ],
  [
    "to a type with an optional member",
    "abortable-fetch",
    `interface Options { signal?: AbortSignal }
    declare const init: Options | Request;
    (init as Options).signal;
    (init as Request).signal;`,
    [4],
  ],
  [
    "to a description that all of its types fit",
    "gethtml",
    `interface Panel { getHTML(): string; size: number }
    declare const host: Element | Panel, target: Element | EventTarget;
    (host as { getHTML(): string }).getHTML();
    (target as EventTarget & { getHTML?(): string }).getHTML?.();
    const { getHTML } = host as { getHTML(): string };
    (host as Panel).getHTML();
    (host as { getHTML(): string; size: number }).getHTML();`,
    [3, 4, 5],
  ],
  [
    "to a type that says nothing about the member",
    "string-at",
    `interface Cursor { at(index: number): number }
    declare const source: string | Cursor;
    (source as any).at(0);
    (source as unknown as { length: number } as any).at(0);`,
    [3, 4],
  ],
  [
    "if all of its types have the platform's member",
    "string-at",
    `interface Cursor { at(index: number): string | undefined }
    declare const size: "small" | "large";
    (size as unknown as Cursor).at(0);`,
    [3],
  ],
])("reads a cast of a union %s", async (_name, feature, source, lines) => {
  expect(await reportedLines(feature, source)).toEqual(lines);
});

it.each([
  [
    "read-only views of platform collections",
    "set-methods",
    `declare const names: ReadonlySet<string>;
    names.union(new Set<string>());
    class Names { union(_other: Set<string>) { return this; } }
    declare const custom: Readonly<Names>, view: Readonly<Set<string>>;
    custom.union(new Set<string>());
    view.union(new Set<string>());`,
    [2, 6],
  ],
  [
    "tuples and read-only arrays",
    "array-by-copy",
    `declare const pair: [number, number], list: readonly number[];
    const sizes = [3, 1, 2] as const;
    pair.toSorted();
    list.toSorted();
    sizes.toSorted();
    const custom = { length: 2, toSorted() { return []; } } as const;
    custom.toSorted();`,
    [3, 4, 5],
  ],
  [
    "a source that may lack the method",
    "gethtml",
    `declare const options: { getHTML?(): string }, patch: { getHTML(): string };
    Object.assign(document.createElement("p"), options).getHTML();
    Object.assign(document.createElement("p"), patch).getHTML();`,
    [2],
  ],
  [
    "a pattern that takes a member out of a platform object",
    "gethtml",
    `const { getHTML } = document.body;
    const { getHTML: custom } = { getHTML() { return "local"; } };
    export { getHTML, custom };`,
    [1],
  ],
  [
    "a member that a statement deletes or tests for, instead of reading it",
    "gethtml",
    `declare const el: Element;
    delete (el as any).getHTML;
    delete (el as { getHTML?: unknown }).getHTML;
    if (typeof el.getHTML === "function") el.getHTML();
    typeof (el as any).getHTML;
    typeof el.getHTML();
    void (el as any).getHTML;`,
    [4, 6, 7],
  ],
  [
    "an object that each branch makes and changes",
    "gethtml",
    `declare const flag: boolean;
    let made: Element;
    if (flag) { made = document.createElement("p"); made.getHTML = () => "p"; }
    else { made = document.createElement("a"); made.getHTML = () => "a"; }
    made.getHTML();
    if (flag) made = document.createElement("b");
    made.getHTML();`,
    [7],
  ],
  [
    "an object that a class keeps in a parameter property",
    "gethtml",
    `class View {
      constructor(private readonly root: Element, readonly other = root) {}
      patch() { this.root.getHTML = () => ""; }
      reset() { Reflect.deleteProperty(this.other, "getHTML"); }
    }
    const root: Element = document.createElement("p");
    const view = new View(root);
    view.patch();
    root.getHTML();
    view.reset();
    root.getHTML();
    class Panel extends View { constructor(root: Element, public name: Element) { super(name); void root; } }
    const name: Element = document.createElement("a");
    new Panel(root, name).patch();
    root.getHTML();
    name.getHTML();`,
    [11, 15],
  ],
  [
    "the object that a constructor returns",
    "gethtml",
    `class Shared {
      static one?: Shared;
      readonly root: Element = document.createElement("p");
      constructor() { if (Shared.one) return Shared.one; Shared.one = this; }
    }
    const first = new Shared(), second = new Shared();
    first.root.getHTML = () => "";
    first.root.getHTML();
    Reflect.deleteProperty(second.root, "getHTML");
    first.root.getHTML();`,
    [10],
  ],
  [
    "a direct call after deleting a configurable built-in behind a cast",
    "math-sum-precise",
    `typeof (Math as any).sumPrecise;
    delete (Math as any).sumPrecise;
    (Math as any).sumPrecise([1]);`,
    [],
  ],
  [
    "a check and a deletion of a configurable built-in behind a cast",
    "math-sum-precise",
    `typeof (Math as any).sumPrecise;
    (Math as any).sumPrecise([1]);
    delete (Math as any).sumPrecise;
    (Math as any).sumPrecise?.([1]);`,
    [2],
  ],
  [
    "a key whose every value belongs to one feature",
    "set-methods",
    `declare const same: "union" | "difference", mixed: "union" | "add";
    const set = new Set([1]);
    set[same](new Set([1]));
    set[mixed];`,
    [3],
  ],
  [
    "an attribute that a library type does not declare",
    "attribution-reporting",
    `declare const anchor: HTMLAnchorElement & { attributionSrc: string };
    anchor.attributionSrc = "";
    declare const custom: { attributionSrc: string };
    custom.attributionSrc = "";`,
    [2],
  ],
  [
    "an assignment through a type assertion",
    "gethtml",
    `declare const panel: Element;
    (panel.getHTML as unknown) = () => "local";
    panel.getHTML();
    declare const list: Element;
    const read = list.getHTML as unknown;
    list.getHTML();`,
    [5, 6],
  ],
  [
    "an assignment that no run of the file reaches",
    "gethtml",
    `export const patch = () => function (this: Element) { this.getHTML = () => ""; };
    export function* later(element: Element) { [element.getHTML] = [() => ""]; }
    export const read = () => function (this: Element) { return this.getHTML; };
    export function* fallback(element: Element) { element.getHTML ||= () => ""; }`,
    [3, 4],
  ],
  [
    "an assignment to an attribute that no run of the file reaches",
    "popover",
    `export const open = () => function (this: HTMLElement) { this.popover = "auto"; };
    export function* later(element: HTMLElement) { ({ mode: element.popover } = { mode: "auto" }); }
    export const other = () => function (this: { popover: string }) { this.popover = "auto"; };`,
    [1, 2],
  ],
  [
    "the prototype that all typed arrays share",
    "array-by-copy",
    `const sorted = { value: () => new Uint8Array() };
    Object.defineProperty(Object.getPrototypeOf(Int8Array.prototype), "toSorted", sorted);
    new Uint8Array(1).toSorted();
    new Uint8Array(1).toReversed();
    [1].toSorted();
    Object.getPrototypeOf(Int16Array).prototype.toReversed = sorted.value;
    new Uint8Array(1).toReversed();`,
    [4, 5],
  ],
  [
    "a method that only one typed array has",
    "uint8array-base64-hex",
    `Object.defineProperty(Object.getPrototypeOf(Uint8Array.prototype), "toHex", { value: () => "" });
    new Uint8Array(1).toHex();
    Object.defineProperty(Uint8Array.prototype, "toHex", { value: () => "" });
    new Uint8Array(1).toHex();`,
    [2],
  ],
  [
    "an accessor on an object put above a typed array",
    "uint8array-base64-hex",
    `const local: Pick<Uint8Array, "toHex"> = { toHex: () => "local" };
    Object.assign(new Uint8Array(1), local).toHex();
    const target = new Uint8Array(1);
    (target as { __proto__?: unknown }).__proto__ = {
      get toHex() { return Reflect.get(Uint8Array.prototype, "toHex"); },
      set toHex(_value: unknown) {},
    };
    Object.assign(target, local).toHex();`,
    [8],
  ],
  [
    "a set that has the name of a built-in object",
    "set-methods",
    `export const both = (Math: Set<number>, other: Set<number>) => Math.union(other);
    export const custom = (JSON: { union(): void }) => JSON.union();`,
    [1],
  ],
  [
    "worker options after a spread of known length",
    "js-modules-workers",
    `const fixed = ["worker.js"] as const;
    new Worker(...fixed, { type: "module" });
    declare const open: string[];
    // @ts-expect-error The position of the options is unknown.
    new Worker(...open, { type: "module" });`,
    [2],
  ],
  [
    "options in a constant that has an assertion or other values",
    "canvas-2d-color-management",
    `declare const canvas: HTMLCanvasElement, alpha: boolean, given: CanvasRenderingContext2DSettings;
    const asserted = { colorSpace: "display-p3" } as const;
    canvas.getContext("2d", asserted);
    const mixed = { alpha, colorSpace: "display-p3" } satisfies CanvasRenderingContext2DSettings;
    canvas.getContext("2d", mixed);
    const replaced: CanvasRenderingContext2DSettings = { colorSpace: "display-p3", ...given };
    canvas.getContext("2d", replaced);`,
    [3, 5],
  ],
  [
    "a global of another window",
    "service-workers",
    `declare const frame: HTMLIFrameElement, app: { caches: Map<string, string> };
    frame.contentWindow!.caches;
    const { caches } = window.open("/app")!;
    app.caches;`,
    [2, 3],
  ],
  [
    "a global that the file replaces",
    "url",
    `URL.parse("a:");
    class Address { static parse(_value: string) { return null; } }
    Object.assign(globalThis, { URL: Address });
    URL.parse("a:");`,
    [1],
  ],
] as const)("tells the platform from a look-alike: %s", async (_name, feature, source, lines) => {
  expect(await reportedLines(feature, source)).toEqual(lines);
});

it("reads the initializer of a constant whose type is an inference cycle", async () => {
  const options: CommonRuleOptions = {
    available: reportingPolicyFor("url", "array-at"),
    includeWebApis: { preset: "type-aware", only: ["url"] },
    includeJsBuiltins: { preset: "type-aware", only: ["array-at"] },
  };
  const layer = `declare const done: boolean;
export function follow() {
  let next;
  while (!done) {
    const parsed = new URL(next ?? "a:");
    next = parsed.hostname;
  }
  return next;
}
const declared: any = new URL("a:");
declared.hostname;
{ const cycle = cycle; cycle.hostname; }`;
  const fixture = await createTypedFixture(`import { follow } from "./layer";\nfollow()?.at(0);`, {
    files: { "layer.ts": layer },
  });
  try {
    // TypeScript infers `any` for `parsed` once another file has asked for the type of `follow()`.
    await lintTypedFixture(fixture, options);
    const samplePath = join(fixture.root, "layer.ts");
    const messages = await lintTypedFixture({ ...fixture, samplePath }, options);
    const members = messages.filter(({ message }) => message.includes("hostname"));
    expect(members.map(({ line }) => line)).toEqual([6]);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

it("checks a custom element whose class has only an index signature", async () => {
  expect(
    await diagnostics(`
    customElements.define("x-a", class extends HTMLElement { [key: string]: unknown });
    const bytes: Uint8Array = Object.assign(new Uint8Array(1), { toHex: () => "" });
    bytes.toHex();
    new Uint8Array(1).toHex();
  `),
  ).toEqual([[5, 23, "uint8array-base64-hex"]]);
});

it("reports members that the loaded library is too old to declare", async () => {
  const fixture = await createTypedFixture(
    `[1].at(0);
new Uint8Array(1).toHex();
class List { at() { return 0; } }
new List().at(0);
/** @type {Record<string, any>} */
const record = {};
record.at(0);
/** @type {any} */
const unknown = [];
unknown.at(0);
/** @type {any} */
export const shared = [], /** @type {any} */ other = [];
shared.at(0);
other.at(0);`,
    { lib: ["ES2015"], sample: "sample.js" },
  );
  try {
    const features = ["array-at", "uint8array-base64-hex"];
    const messages = await lintTypedFixture(fixture, {
      available: reportingPolicyFor(...features),
      includeWebApis: false,
      includeJsBuiltins: { preset: "type-aware", only: features },
    });
    expect(messages.map(({ line }) => line)).toEqual([1, 2]);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

it.each([
  { lib: ["ES2015", "DOM"], lines: [2] },
  { lib: ["ES2015"], lines: [] },
])("needs a library that declares the interface: $lib", async ({ lib, lines }) => {
  const code = "declare const pattern: URLPattern;\npattern.hasRegExpGroups;";
  const fixture = await createTypedFixture(code, { lib });
  try {
    const messages = await lintTypedFixture(fixture, {
      available: reportingPolicyFor("urlpattern"),
      includeWebApis: { preset: "type-aware", only: ["urlpattern"] },
    });
    expect(messages.map(({ line }) => line)).toEqual(lines);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

it.each([
  { lib: ["ESNext"], reported: ["getOrInsert", "union"] },
  { lib: ["ES2023"], reported: ["getOrInsert"] },
])("needs a type for the result of a method: $lib", async ({ lib, reported }) => {
  const code = `declare const groups: Map<string, Set<number>>, other: Set<number>;
groups.getOrInsert("a", new Set()).union(other);`;
  const fixture = await createTypedFixture(code, { lib });
  const features = ["getorinsert", "set-methods"];
  try {
    const messages = await lintTypedFixture(fixture, {
      available: reportingPolicyFor(...features),
      includeJsBuiltins: { preset: "type-aware", only: features },
    });
    expect(messages.map(({ message }) => /^The '(\w+)' member/.exec(message)?.[1])).toEqual(
      reported,
    );
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

it("reads the DOM types that a project loads from @types/web", async () => {
  const fixture = await createTypedFixture(
    `/// <reference types="web" />
declare const element: Element;
element.getHTML();
element.addEventListener("scrollend", () => {});
document.addEventListener("scrollend", () => {});
declare const custom: { getHTML(): string; addEventListener(type: string): void };
custom.getHTML();
custom.addEventListener("scrollend");`,
    {
      lib: ["ES2022"],
      files: {
        "node_modules/@types/web/index.d.ts": `
          interface EventTarget { addEventListener(type: string, listener: () => void): void; }
          interface Element extends EventTarget { getHTML(): string; }
          interface Document extends EventTarget {}
          declare var document: Document;`,
      },
    },
  );
  try {
    const features = ["gethtml", "scrollend"];
    const messages = await lintTypedFixture(fixture, {
      available: reportingPolicyFor(...features),
      includeWebApis: { preset: "type-aware", only: features },
      includeJsBuiltins: false,
      ignoreFeatures: ["functions"],
    });
    expect(messages.map(({ line }) => line)).toEqual([3, 4, 5]);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});
