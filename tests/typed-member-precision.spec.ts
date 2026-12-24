import { promises as fs } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import webApiDescriptors from "../src/baseline/data/descriptors.api";
import builtInDescriptors from "../src/baseline/data/descriptors.jsbi";
import type { CommonRuleOptions } from "../src/config";
import { lintWithBaseline } from "./helpers";
import { compatYearPolicyMessage, reportingPolicyFor } from "./utils/policy";
import {
  createTypedFixture,
  lintTypedSource as lint,
  lintTypedFixture,
} from "./utils/typed-fixture";

describe("typed member compatibility ownership", () => {
  it("uses the concrete Range and StaticRange histories for inherited fields", async () => {
    const code = [
      "declare const range: Range;",
      "declare const staticRange: StaticRange;",
      ...["collapsed", "startContainer", "startOffset", "endContainer", "endOffset"].flatMap(
        (member) => [`range.${member};`, `staticRange.${member};`],
      ),
    ].join("\n");
    expect(
      await lint(code, {
        available: 2020,
        includeWebApis: { preset: "type-aware", only: ["selection-api"] },
      }),
    ).toEqual([]);
  });

  it("reports the exact owner and year before and after the StaticRange boundary", async () => {
    const code =
      "declare const range: Range;\ndeclare const staticRange: StaticRange;\ndeclare const abstractRange: AbstractRange;\nrange.collapsed;\nstaticRange.collapsed;\nabstractRange.collapsed;";
    const messages = await lint(code, {
      available: 2019,
      includeWebApis: { preset: "type-aware", only: ["selection-api"] },
    });
    expect(messages).toHaveLength(2);
    expect(messages).toMatchObject([
      {
        message: compatYearPolicyMessage(
          "selection-api",
          "api.StaticRange.collapsed",
          2019,
          "The 'collapsed' member of StaticRange instances",
        ),
        line: 5,
        column: 13,
        endLine: 5,
        endColumn: 22,
      },
      {
        message: compatYearPolicyMessage(
          "selection-api",
          "api.AbstractRange.collapsed",
          2019,
          "The 'collapsed' member of AbstractRange instances",
        ),
        line: 6,
        column: 15,
        endLine: 6,
        endColumn: 24,
      },
    ]);
  });

  it("preserves exact ownership through aliases, inheritance and constraints", async () => {
    const code = `
      type Alias = Range;
      declare const alias: Alias;
      alias.collapsed;
      interface CustomRange extends Range {}
      declare const custom: CustomRange;
      custom.collapsed;
      class DerivedRange extends Range {}
      new DerivedRange().collapsed;
      function constrained<T extends Range>(range: T) { range.collapsed; }
    `;
    const options: CommonRuleOptions = {
      available: 0,
      includeWebApis: { preset: "type-aware", only: ["selection-api"] },
    };
    const messages = await lint(code, options);
    const expected = compatYearPolicyMessage(
      "selection-api",
      "api.Range.collapsed",
      0,
      "The 'collapsed' member of Range instances",
    );
    expect(
      messages
        .filter(({ message }) => message.startsWith("The 'collapsed' "))
        .map(({ line, message }) => [line, message]),
    ).toEqual([4, 7, 9, 10].map((line) => [line, expected]));
    expect(await lint(code, { ...options, available: 2020 })).toEqual([]);
  });

  it("resolves each union branch before applying the target", async () => {
    const messages = await lint(
      `
      declare const concrete: Range | StaticRange;
      concrete.collapsed;
      declare const abstract: Range | AbstractRange;
      abstract.collapsed;
      function constrained<T extends Range | AbstractRange>(find: () => T) { find().collapsed; }
    `,
      {
        available: 2020,
        includeWebApis: { preset: "type-aware", only: ["selection-api"] },
      },
    );
    expect(messages.map((message) => message.line)).toEqual([5, 6]);
    expect(messages[0].message).toBe(
      compatYearPolicyMessage(
        "selection-api",
        "api.AbstractRange.collapsed",
        2020,
        "The 'collapsed' member of AbstractRange instances",
      ),
    );
    expect(messages[1].message).toBe(messages[0].message);
  });

  it("rejects own overrides while keeping inherited and restated members", async () => {
    const messages = await lint(
      `
      class CustomElement extends HTMLElement { checkVisibility() { return true; } }
      declare const element: CustomElement;
      element.checkVisibility();
      element.getRootNode();
      declare const restated: Element & { checkVisibility(): boolean };
      restated.checkVisibility();
      declare const harmless: Element & { marker: true };
      harmless.checkVisibility();
    `,
      {
        available: reportingPolicyFor("check-visibility", "shadow-dom"),
        includeWebApis: { preset: "type-aware", only: ["check-visibility", "shadow-dom"] },
      },
    );
    expect(
      messages.map((message) => [
        message.line,
        message.message.match(/Feature ID: ([\w-]+)\./)?.[1],
      ]),
    ).toEqual([
      [5, "shadow-dom"],
      [7, "check-visibility"],
      [9, "check-visibility"],
    ]);
    expect(messages[1]).toMatchObject({ line: 7, column: 16, endLine: 7, endColumn: 31 });
  });

  it("skips methods supplied by Object.assign even when their types match the native method", async () => {
    const code = [
      "declare const element: Element, untouched: Element;",
      "const custom: Pick<Element, 'checkVisibility'> = { checkVisibility: () => true };",
      "declare const restated: Element & typeof custom;",
      "restated.checkVisibility();",
      "Object.assign(element, custom).checkVisibility();",
      "Object.assign(untouched, { label: 'custom' }).checkVisibility();",
      "declare const local: { assign(element: Element, source: typeof custom): Element };",
      "local.assign(untouched, custom).checkVisibility();",
      "const patched = Object.assign(element, custom);",
      "patched.checkVisibility();",
      "const assign = Object.assign;",
      "assign(element, custom).checkVisibility();",
      "declare const target: HTMLDivElement | HTMLSpanElement;",
      "Object.assign(target, custom).checkVisibility();",
      "const alias = (Object.assign(target, custom));",
      "alias.checkVisibility();",
      "Object.assign(element, custom)!.checkVisibility();",
      "const wrapped = Object.assign(element, custom) satisfies Element;",
      "wrapped.checkVisibility();",
      "const second = patched;",
      "second.checkVisibility();",
      "Object.assign(patched, { id: 'test' }).checkVisibility();",
      "function update<T extends { checkVisibility(): boolean }>(patch: T) {",
      "  return Object.assign(element, patch).checkVisibility();",
      "}",
    ];
    const messages = await lint(code.join("\n"), {
      available: reportingPolicyFor("check-visibility"),
      includeWebApis: { preset: "type-aware", only: ["check-visibility"] },
      includeJsBuiltins: false,
    });
    expect(messages.map(({ line }) => line)).toEqual([4, 6, 8]);
  });

  it("reports a native method if an Object.assign source only sometimes replaces it", async () => {
    const messages = await lint(
      [
        "declare const enabled: boolean, element: HTMLDivElement, other: HTMLDivElement;",
        "const custom = { checkVisibility: () => true };",
        "Object.assign(element, enabled && custom).checkVisibility();",
        "Object.assign(element, enabled ? custom : { id: 'test' }).checkVisibility();",
        "const replacement: Pick<Element, 'checkVisibility'> = custom;",
        "Object.assign(element, enabled ? replacement : custom).checkVisibility();",
        "type Patch = { kind: 'custom'; checkVisibility(): boolean } | { kind: 'native'; id: string };",
        "declare const patch: Patch;",
        "const result = Object.assign(other, patch);",
        "result.checkVisibility();",
        "if (result.kind === 'native') result.checkVisibility();",
        "if (result.kind === 'custom') result.checkVisibility();",
        "const args: [Element, typeof replacement] = [element, replacement];",
        "Object.assign(...args).checkVisibility();",
      ].join("\n"),
      {
        available: reportingPolicyFor("check-visibility"),
        includeWebApis: { preset: "type-aware", only: ["check-visibility"] },
        includeJsBuiltins: false,
      },
    );
    expect(messages.map(({ line }) => line)).toEqual([3, 4, 10, 11]);
  });

  it("retains the target's native methods when Object.assign only copies data", async () => {
    const messages = await lint(
      [
        "class Numbers extends Array<number> {}",
        "const values = Object.assign([1, 2], new Numbers(3, 4));",
        "values.toReversed();",
        "declare const div: HTMLDivElement, span: HTMLSpanElement;",
        "Object.assign(div, span).checkVisibility();",
        "const array: number[] & Pick<number[], 'toReversed'> = [1, 2];",
        "Object.assign([3], array).toReversed();",
        "const view: HTMLDivElement & { checkVisibility(): boolean } = div;",
        "Object.assign(span, view).checkVisibility();",
      ].join("\n"),
      {
        available: reportingPolicyFor("array-by-copy", "check-visibility"),
        includeWebApis: { preset: "type-aware", only: ["check-visibility"] },
        includeJsBuiltins: { preset: "type-aware", only: ["array-by-copy"] },
      },
    );
    expect(messages.map(({ line }) => line)).toEqual([3, 5, 7, 9]);
  });

  it("reports DOM accessors on the Object.assign target", async () => {
    const features = ["speculation-rules", "dialog-closedby"];
    const messages = await lint(
      `
      declare global { interface PerformanceNavigationTiming { readonly activationStart: number } }
      declare const timing: PerformanceNavigationTiming;
      const defaults: { activationStart: number } = { activationStart: 0 };
      Object.assign(defaults, timing).activationStart;
      Object.assign({}, timing).activationStart;
      Object.assign(timing, { label: "navigation" }).activationStart;
      const dialog: HTMLDialogElement = Object.assign(document.createElement("dialog"), {
        closedBy: "any",
      });
      dialog.closedBy;
      function read(value = timing.activationStart) {
        const timing = Object.assign({}, entry);
        return [value, timing.activationStart];
      }
      declare const entry: PerformanceNavigationTiming;
      const json: PerformanceNavigationTiming = timing.toJSON();
      Object.assign({}, json).activationStart;
      const current = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
      Object.assign({}, current).activationStart;
      current.activationStart;
    `,
      {
        available: reportingPolicyFor(...features),
        includeWebApis: { preset: "type-aware", only: features },
        includeJsBuiltins: false,
      },
    );
    expect(
      messages.map(({ line, message }) => [line, message.match(/Feature ID: ([\w-]+)\./)?.[1]]),
    ).toEqual([
      [7, "speculation-rules"],
      [11, "dialog-closedby"],
      [12, "speculation-rules"],
      [18, "speculation-rules"],
      [21, "speculation-rules"],
    ]);
  });

  it("reports responseStatus on typed copies of serialized navigation timing", async () => {
    const feature = "resource-timing";
    const messages = await lint(
      `
      declare global {
        interface PerformanceEntry { readonly responseStatus?: number }
        interface PerformanceResourceTiming { readonly responseStatus: number }
      }
      declare const timing: PerformanceNavigationTiming;
      const json: PerformanceEntry = timing.toJSON();
      const alias = json;
      function merge<A extends object, B extends object>(a: A, b: B) { return { ...a, ...b }; }
      const merged: PerformanceNavigationTiming = merge(timing, alias);
      merged.responseStatus;
      type Cached = PerformanceNavigationTiming & { cached: boolean };
      const assigned: Cached = Object.assign({ cached: true }, timing, alias);
      assigned.responseStatus;
      timing.responseStatus;
      const entry: PerformanceEntry = timing;
      const raw = entry;
      merge(timing, raw).responseStatus;
      Object.assign({}, timing, raw).responseStatus;
      type Snapshot = PerformanceNavigationTiming & Pick<PerformanceNavigationTiming, "responseStatus">;
      interface Saved extends Snapshot {}
      const snapshot: Snapshot = merge(timing, raw);
      const saved: Saved = merge(timing, raw);
      snapshot.responseStatus;
      saved.responseStatus;
    `,
      {
        available: reportingPolicyFor(feature),
        includeWebApis: { preset: "type-aware", only: [feature] },
        includeJsBuiltins: false,
      },
    );
    expect(
      messages
        .filter(({ message }) => message.endsWith(`Feature ID: ${feature}.`))
        .map(({ line }) => line),
    ).toEqual([11, 14, 15]);
  });

  it("keeps library members on copies even when the program redeclares them", async () => {
    const messages = await lint(
      `
      interface PageLocation extends Location { readonly ancestorOrigins: DOMStringList }
      const source: PageLocation = location;
      Object.assign({}, source).ancestorOrigins;

      interface Visibility { checkVisibility(options?: CheckVisibilityOptions): boolean }
      interface Panel extends HTMLDivElement, Visibility {}
      const panel: Panel = document.createElement("div");
      Object.defineProperty(panel, "checkVisibility", {
        enumerable: true, value: panel.checkVisibility.bind(panel),
      });
      function copy<T extends object>(source: T) { return { ...source }; }
      copy(panel).checkVisibility();
      Object.assign({}, panel).checkVisibility();
      const defaults: { checkVisibility?: () => boolean } = {};
      function merge<T extends object, U extends object>(a: T, b: U) { return { ...a, ...b }; }
      merge(defaults, panel).checkVisibility();
      const fallback: { ancestorOrigins: DOMStringList } = { ancestorOrigins: source.ancestorOrigins };
      merge(fallback, source).ancestorOrigins;
      const overrides: Partial<{ checkVisibility(): boolean }> = {};
      merge(overrides, panel).checkVisibility();
      const methods: Visibility = { checkVisibility: () => false };
      merge(methods, panel).checkVisibility();
      merge(panel, methods).checkVisibility();
      class Prototype { checkVisibility() { return false; } }
      const inherited: Visibility = new Prototype();
      merge(panel, inherited).checkVisibility();
      merge(panel, overrides).checkVisibility();
      function bind<T extends HTMLDivElement>(element: T, patch?: Visibility) {
        const { checkVisibility } = element;
        const bound = { checkVisibility: checkVisibility.bind(element) };
        const result: T = { ...element, ...bound, ...patch };
        return result.checkVisibility();
      }
    `,
      {
        available: 2020,
        includeWebApis: { preset: "type-aware", only: ["location", "check-visibility"] },
        includeJsBuiltins: false,
      },
    );
    expect(messages.map(({ line }) => line)).toEqual([
      4, 10, 13, 14, 17, 18, 19, 21, 23, 27, 28, 30, 33,
    ]);
  });

  it("ignores generic spread copies and reports the original DOM element", async () => {
    const features = ["html-setters", "sanitizer", "input-color-alpha"];
    const messages = await lint(
      `
      interface Formatter { setHTML(markup: string): string }
      const formatter: Formatter = { setHTML(markup) { return markup.toUpperCase(); } };
      function format<T extends HTMLDivElement>(source: T, methods: Formatter) {
        ({ ...source, ...methods }).setHTML("inline");
        const snapshot = { ...source, ...methods };
        snapshot.setHTML("stored");
        return snapshot;
      }
      function copy<T extends object, U extends object>(source: T, extra: U) {
        return { ...source, ...extra };
      }
      copy(document.createElement("div"), formatter).setHTML("copied");
      type CanvasAlpha = { [K in "alpha"]: CanvasRenderingContext2DSettings[K] };
      function readAlpha<T extends HTMLInputElement>(source: T, options: CanvasAlpha) {
        return ({ ...source, ...options }).alpha;
      }
      const options: CanvasAlpha = { alpha: true };
      copy(document.createElement("input"), options).alpha;
      type Native = HTMLDivElement & { setHTML(markup: string): void };
      declare const element: Native;
      function identity<T extends Native>(value: T) { return value; }
      identity(element).setHTML("native");
    `,
      {
        available: reportingPolicyFor(...features),
        includeWebApis: { preset: "type-aware", only: features },
        includeJsBuiltins: false,
      },
    );
    expect(
      messages.map(({ line, column, message }) => [
        line,
        column,
        message.match(/Feature ID: ([\w-]+)\./)?.[1],
      ]),
    ).toEqual([
      [23, 25, "html-setters"],
      [23, 25, "sanitizer"],
    ]);
  });

  it("keeps the literal-argument check when the program augments the native method", async () => {
    const messages = await lint(
      `
      declare global {
        interface HTMLCanvasElement {
          getContext(contextId: "2d", options?: CanvasRenderingContext2DSettings): CanvasRenderingContext2D | null;
        }
        interface WebGL2RenderingContext {
          getExtension(name: "OVR_multiview2"): object | null;
          getExtension(name: string): any;
        }
      }
      declare var canvas: HTMLCanvasElement;
      canvas.getContext("2d", { colorSpace: "display-p3" });
      declare var gl: WebGL2RenderingContext;
      gl.getExtension("OVR_multiview2");
    `,
      {
        available: 0,
        includeWebApis: {
          preset: "type-aware",
          only: ["canvas-2d-color-management", "ovr-multiview2"],
        },
      },
    );
    expect(
      messages.map(({ line, message }) => [line, message.match(/Feature ID: ([\w-]+)\./)?.[1]]),
    ).toEqual([
      [12, "canvas-2d-color-management"],
      [14, "ovr-multiview2"],
    ]);
  });

  it("retains native members with compatible merged declarations", async () => {
    const messages = await lint(
      `
      declare global { interface Element { checkVisibility(options?: CheckVisibilityOptions): boolean; } }
      declare const element: Element;
      element.checkVisibility();
    `,
      {
        available: reportingPolicyFor("check-visibility"),
        includeWebApis: { preset: "type-aware", only: ["check-visibility"] },
      },
    );
    expect(messages).toHaveLength(1);
    expect(messages[0].message).toContain("Feature ID: check-visibility.");
  });

  it("retains native overloads, narrowed inherited properties and members that are also globals", async () => {
    const messages = await lint(
      [
        "declare var anchor: HTMLAnchorElement;",
        "anchor.addEventListener;",
        "declare var data: CDATASection;",
        "data.ownerDocument;",
        "data.textContent;",
        "window.addEventListener;",
        "interface AppState { ready: boolean } declare var AppState: { new (): AppState };",
        "Object.assign(window, new AppState()).addEventListener;",
        "declare var link: HTMLAnchorElement & GlobalEventHandlers;",
        "link.addEventListener;",
      ].join("\n"),
      {
        available: 0,
        includeWebApis: { preset: "type-aware", only: ["events", "dom"] },
      },
    );
    expect(
      messages.map((message) => [
        message.line,
        message.message.match(/Feature ID: ([\w-]+)\./)?.[1],
      ]),
    ).toEqual([
      [2, "events"],
      [4, "dom"],
      [5, "dom"],
      [6, "events"],
      [8, "events"],
      [10, "events"],
    ]);
  });

  it("abstains when the interface of a global object also owns the member", async () => {
    const statements = [
      "declare var element: Element, scrollTarget: Element & Window;",
      "element.scrollTo;",
      "scrollTarget.scrollTo;",
      "scrollTarget.scrollLeft;",
      "declare var port: MessagePort, windowPort: MessagePort & Window;",
      "port.postMessage;",
      "windowPort.postMessage;",
      "windowPort.start;",
      "declare var track: TextTrack, agentTrack: TextTrack & Navigator;",
      "track.language;",
      "agentTrack.language;",
      "agentTrack.mode;",
    ];
    const messages = await lint(statements.join("\n"), {
      available: 0,
      includeWebApis: {
        preset: "type-aware",
        only: ["scroll-elements", "channel-messaging", "text-tracks"],
      },
    });
    expect(messages.map(({ line }) => statements[line - 1])).toEqual([
      "element.scrollTo;",
      "scrollTarget.scrollLeft;",
      "port.postMessage;",
      "windowPort.start;",
      "track.language;",
      "agentTrack.mode;",
    ]);
  });

  it("reports a member that has the name of another interface's constructor entry", async () => {
    const messages = await lint("declare var page: Document & URL;\npage.URL;", {
      available: 0,
      includeWebApis: { preset: "type-aware", only: ["dom"] },
    });
    expect(messages.map(({ line }) => line)).toEqual([2]);
  });

  it("lists no member of a global object under an interface that the object extends", async () => {
    const fixture = await createTypedFixture("", { target: "ESNext" });
    try {
      const checker = ts
        .createProgram([fixture.samplePath], fixture.compilerOptions)
        .getTypeChecker();
      const ancestors = new Map<string, Set<string>>();
      const ancestorsOf = (owner: string) => {
        let names = ancestors.get(owner);
        if (names) return names;
        names = new Set();
        ancestors.set(owner, names);
        const symbol = checker.resolveName(owner, undefined, ts.SymbolFlags.Interface, false);
        const pending = symbol ? [checker.getDeclaredTypeOfSymbol(symbol)] : [];
        for (const type of pending) {
          for (const base of type.isClassOrInterface() ? checker.getBaseTypes(type) : []) {
            if (names.has(base.symbol.name)) continue;
            names.add(base.symbol.name);
            pending.push(base);
          }
        }
        return names;
      };
      const descriptors = [...webApiDescriptors, ...builtInDescriptors];
      const hidden = descriptors.flatMap((member) => {
        if (member.kind !== "member" || !member.compatKey) return [];
        const extended = ancestorsOf(member.compatKey.split(".")[1]);
        return descriptors
          .filter(
            (entry) =>
              entry.kind === "instanceMember" &&
              entry.prop === member.prop &&
              extended.has(entry.iface),
          )
          .map((entry) => `${member.compatKey} hides ${entry.compatKey}`);
      });
      expect(ancestors.get("Window")).toContain("EventTarget");
      expect(hidden).toEqual([]);
    } finally {
      await fs.rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("finds every member of the global object on another window", async () => {
    const members = webApiDescriptors.flatMap((entry) =>
      entry.kind === "member" && entry.base === "window" ? [entry.prop] : [],
    );
    const fixture = await createTypedFixture(
      members.map((name) => `(open() as any).${name};`).join("\n"),
    );
    try {
      const messages = await lintTypedFixture(fixture, {
        available: 0,
        includeWebApis: { preset: "type-aware" },
      });
      const reported = new Set(
        messages.map(({ message }) => message.match(/^'window\.(\w+)'/)?.[1]),
      );
      expect(members.filter((name) => !reported.has(name))).toEqual([]);
      expect(members).toContain("caches");
    } finally {
      await fs.rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("detects native iterator methods independently of the Iterator.from call", async () => {
    const messages = await lint(
      [
        "var iterator = Iterator.from([1, 2]);",
        "iterator.map(value => value + 1);",
        "[1, 2].values().map(value => value + 1);",
        "class Counter extends Iterator<number> { next(): IteratorResult<number, undefined> { return { value: 1, done: false }; } }",
        "new Counter().map(value => value + 1);",
      ].join("\n"),
      {
        available: reportingPolicyFor("iterator-methods"),
        includeJsBuiltins: { preset: "type-aware", only: ["iterator-methods"] },
      },
    );
    const members = messages.filter(({ message }) =>
      message.startsWith("The 'map' member of Iterator instances"),
    );
    expect(members.map(({ line }) => line)).toEqual([2, 3, 5]);
  });

  it("uses closer native histories without falling back to excluded or ignored ancestors", async () => {
    const code =
      "declare var script: HTMLScriptElement;\nscript.textContent;\ndeclare var link: SVGAElement;\nlink.className;";
    const options: CommonRuleOptions = {
      available: 0,
      includeWebApis: { preset: "type-aware", only: ["dom", "script", "svg-discouraged"] },
    };
    const messages = await lint(code, options);
    expect(
      messages.map((message) => [
        message.line,
        message.message.match(/Feature ID: ([\w-]+)\./)?.[1],
      ]),
    ).toEqual([
      [2, "script"],
      [4, "svg-discouraged"],
    ]);
    expect(messages[0].message).toContain(
      "The 'textContent' member of HTMLScriptElement instances",
    );
    expect(messages[1].message).toContain("The 'className' member of SVGElement instances");
    expect(
      await lint(code, { ...options, includeWebApis: { preset: "type-aware", only: ["dom"] } }),
    ).toEqual([]);
    expect(await lint(code, { ...options, ignoreFeatures: ["script", "svg-discouraged"] })).toEqual(
      [],
    );
  });
});

describe("argument pattern receiver ownership", () => {
  const features = ["canvas-2d-alpha", "ext-srgb"];
  const options: CommonRuleOptions = {
    available: reportingPolicyFor(...features),
    includeWebApis: { preset: "type-aware", only: features },
    ignoreFeatures: ["object-object"],
  };

  it("preserves native Canvas and WebGL call forms and ranges", async () => {
    const code = [
      "const canvas = document.createElement('canvas');",
      "canvas.getContext('2d', { alpha: true });",
      "canvas['getContext']('2d', { ['alpha']: false });",
      "declare const optional: HTMLCanvasElement | null;",
      "optional?.getContext?.('2d', { alpha: true });",
      "declare const gl: WebGLRenderingContext;",
      "gl.getExtension('EXT_sRGB');",
      "gl.getSupportedExtensions()?.includes('EXT_sRGB');",
      "declare const gl2: WebGL2RenderingContext;",
      "gl2['getExtension']?.('EXT_sRGB');",
      "gl2['getSupportedExtensions']()?.['includes']('EXT_sRGB');",
    ].join("\n");
    const messages = await lint(code, options);
    expect(messages.map((message) => message.line)).toEqual([2, 3, 5, 7, 8, 10, 11]);
    expect(messages.map((message) => message.message.match(/Feature ID: ([\w-]+)\./)?.[1])).toEqual(
      [
        "canvas-2d-alpha",
        "canvas-2d-alpha",
        "canvas-2d-alpha",
        "ext-srgb",
        "ext-srgb",
        "ext-srgb",
        "ext-srgb",
      ],
    );
    expect(messages[0]).toMatchObject({ column: 1, endColumn: 41, endLine: 2 });
  });

  it("reports a literal argument when every union branch has the native method", async () => {
    const messages = await lint(
      [
        "declare const gl: WebGLRenderingContext | WebGL2RenderingContext;",
        "gl.getExtension('EXT_sRGB');",
        "gl.getSupportedExtensions()?.includes('EXT_sRGB');",
        "declare const canvas: HTMLCanvasElement | (HTMLCanvasElement & { owner: string });",
        "canvas.getContext('2d', { alpha: true });",
      ].join("\n"),
      options,
    );
    expect(messages.map((message) => message.line)).toEqual([2, 3, 5]);
  });

  it("rejects custom, uncertain, overridden and wrong native receivers", async () => {
    expect(
      await lint(
        `
      const custom = {
        getContext(mode: string, options: object) { return { mode, options }; },
        getExtension(name: string) { return name; },
        getSupportedExtensions() { return ["EXT_sRGB"]; },
      };
      custom.getContext('2d', { alpha: true });
      custom.getExtension('EXT_sRGB');
      custom.getSupportedExtensions().includes('EXT_sRGB');
      declare const mixed: HTMLCanvasElement | typeof custom;
      mixed.getContext('2d', { alpha: true });
      declare const nativeFirst: HTMLCanvasElement | { getContext(id: string, options?: object): null; owner: string };
      nativeFirst.getContext('2d', { alpha: true });
      declare const anyValue: any;
      anyValue.getContext('2d', { alpha: true });
      declare const both: HTMLCanvasElement & OffscreenCanvas;
      both.getContext('2d', { alpha: true });
      const patch: { getContext(id: string, options?: object): null } = { getContext() { return null; } };
      declare const canvas: HTMLCanvasElement;
      Object.assign(canvas, patch).getContext('2d', { alpha: true });
      const mapped: Record<"getContext", typeof patch.getContext> = patch;
      Object.assign(canvas, mapped).getContext('2d', { alpha: true });
      declare const conflicted: HTMLCanvasElement & typeof mapped;
      conflicted.getContext('2d', { alpha: true });
      const mock: Pick<HTMLCanvasElement, "getContext"> = { getContext: () => null };
      Object.assign(canvas, mock).getContext("2d", { alpha: true });
      declare const maybeMock: typeof mock | { label: string };
      Object.assign(canvas, maybeMock).getContext("2d", { alpha: true });
      declare const ambiguous: HTMLCanvasElement & typeof mock;
      ambiguous.getContext("2d", { alpha: true });
      declare const gl: WebGL2RenderingContext;
      const extension: Record<"getExtension", (name: string) => null> = { getExtension: () => null };
      Object.assign(gl, extension).getExtension("EXT_sRGB");
      declare const base: WebGLRenderingContextBase;
      const methods: WebGLRenderingContextBase = Object.assign({}, base, {
        getExtension: () => null,
        getSupportedExtensions: () => ["EXT_sRGB"],
      });
      Object.assign(gl, methods).getExtension("EXT_sRGB");
      Object.assign(gl, methods).getSupportedExtensions()?.includes("EXT_sRGB");
      declare const offscreen: OffscreenCanvas;
      offscreen.getContext('2d', { alpha: true });
      class CustomCanvas extends HTMLCanvasElement { getContext(_contextId: string, _options?: unknown) { return null; } }
      new CustomCanvas().getContext('2d', { alpha: true });
    `,
        options,
      ),
    ).toEqual([]);
  });

  it.each([true, { preset: "safe" }, { preset: "type-aware" }] as const)(
    "abstains without type services under %j",
    async (includeWebApis) => {
      const messages = await lintWithBaseline(
        "object.getContext('2d', { alpha: true }); object.getExtension('EXT_sRGB'); object.getSupportedExtensions().includes('EXT_sRGB');",
        reportingPolicyFor(...features),
        {},
        { includeWebApis, includeJsBuiltins: false },
      );
      expect(messages).toEqual([]);
    },
  );

  it("keeps Web safe checks independent of typed JavaScript settings", async () => {
    expect(
      await lint(
        "declare const canvas: HTMLCanvasElement; canvas.getContext('2d', { alpha: true });",
        {
          ...options,
          includeWebApis: { preset: "safe", only: features },
          includeJsBuiltins: { preset: "type-aware" },
        },
      ),
    ).toEqual([]);
  });
});
