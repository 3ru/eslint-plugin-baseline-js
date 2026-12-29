import { describe, expect, it } from "vitest";
import { lintWithBaseline, reportingPolicyFor } from "./helpers";
import { reportingPolicyForCompat } from "./utils/policy";

async function messages(
  code: string,
  featureId: string,
  sourceType: "module" | "script" = "module",
  compatKey?: string,
) {
  return lintWithBaseline(
    code,
    compatKey ? reportingPolicyForCompat(featureId, compatKey) : reportingPolicyFor(featureId),
    { sourceType },
    {
      includeWebApis: { preset: "safe", only: [featureId] },
      includeJsBuiltins: false,
      ignoreFeatures: ["object-object"],
    },
  );
}

describe("Web API global access forms", () => {
  it.each([
    [
      "window",
      "structuredClone",
      "structuredClone(value)",
      "structured-clone",
      "api.structuredClone",
    ],
    ["window", "Request", "new Request(url)", "fetch", "api.Request.Request"],
    ["URL", "parse", "URL.parse(input)", "url", "api.URL.parse_static"],
    [
      "ClipboardItem",
      "supports",
      "ClipboardItem.supports(type)",
      "clipboard-supports",
      "api.ClipboardItem.supports_static",
    ],
  ])("preserves %s.%s when only flags change", async (holder, name, use, id, compat) => {
    const target = `${holder}, "${name}"`;
    const native = await messages(`${use};`, id, "module", compat);
    expect(native).toHaveLength(1);
    for (const setup of [
      `Reflect.defineProperty(${target}, {});`,
      `Object.defineProperty(${target}, { writable: false }); Reflect.set(${target}, shim);`,
      `Object.defineProperty(${target}, { configurable: false }); Reflect.deleteProperty(${target});`,
      `Object.defineProperties(${holder}, { ${name}: { enumerable: true } });`,
    ])
      expect(await messages(`${setup} ${use};`, id, "module", compat), setup).toEqual(native);

    for (const setup of [
      `Reflect.deleteProperty(${target}); Object.defineProperty(${target}, {});`,
      `Object.defineProperty(${target}, { value: shim });`,
      `Object.defineProperty(${target}, { get() { return shim; } });`,
      `Reflect.defineProperty(${target}, { enumerable: false }); Reflect.set(${target}, shim);`,
    ])
      expect(await messages(`${setup} ${use};`, id, "module", compat), setup).toEqual([]);
  });

  it.each([
    "window.fetchLater('/collect');",
    "globalThis.fetchLater('/collect');",
    "self.fetchLater('/collect');",
    "window['fetchLater']('/collect');",
    "(window?.fetchLater)('/collect');",
  ])("reports overlapping global and Window descriptors once: %s", async (code) => {
    expect(await messages(code, "fetchlater")).toHaveLength(1);
  });

  it("keeps different feature reports at the same constructor", async () => {
    const result = await lintWithBaseline(
      "new window.Worker('worker.js', { type: 'module' });",
      reportingPolicyFor("dedicated-workers", "js-modules-workers"),
      { sourceType: "module" },
      {
        includeWebApis: { preset: "safe", only: ["dedicated-workers", "js-modules-workers"] },
        includeJsBuiltins: false,
      },
    );
    expect(result).toHaveLength(2);
    expect(result.some((message) => message.includes("Feature ID: dedicated-workers."))).toBe(true);
    expect(result.some((message) => message.includes("Feature ID: js-modules-workers."))).toBe(
      true,
    );
  });

  it.each([
    "new SharedWorker('worker.js', { type: 'module' });",
    "new self['SharedWorker']('worker.js', { ['type']: 'module' });",
  ])("reports shared worker modules: %s", async (code) => {
    expect(await messages(code, "js-modules-shared-workers")).toHaveLength(1);
  });

  it.each([
    "new TransformStream({ cancel() {} });",
    "new globalThis['TransformStream']({ ['cancel']() {} });",
  ])("reports TransformStream cancellation: %s", async (code) => {
    expect(await messages(code, "transformstream-transformer-cancel")).toHaveLength(1);
  });

  it.each([
    "structuredClone({});",
    "window.structuredClone({});",
    "globalThis.structuredClone({});",
    "(self.globalThis).structuredClone({});",
    "self.structuredClone({});",
    'window["structuredClone"]({});',
    'globalThis["structuredClone"]({});',
    'self?.["structuredClone"]?.({});',
    '(window?.["structuredClone"])({});',
    "const structuredClone = () => {}; window.structuredClone({});",
  ])("reports a global function once: %s", async (code) => {
    const result = await messages(code, "structured-clone");
    expect(result).toHaveLength(1);
    expect(result[0]).toContain("Feature ID: structured-clone.");
  });

  it.each([
    "new BroadcastChannel('channel');",
    "new window.BroadcastChannel('channel');",
    "new globalThis.BroadcastChannel('channel');",
    "new globalThis.window.BroadcastChannel('channel');",
    "new self.BroadcastChannel('channel');",
    'new window["BroadcastChannel"]("channel");',
    "new (window?.BroadcastChannel)('channel');",
    "const BroadcastChannel = class {}; new window.BroadcastChannel('channel');",
  ])("reports a qualified constructor once: %s", async (code) => {
    expect(await messages(code, "broadcast-channel")).toHaveLength(1);
  });

  it.each([
    "AbortSignal.any([]);",
    "window.AbortSignal.any([]);",
    "globalThis.AbortSignal.any([]);",
    "self.AbortSignal.any([]);",
    'AbortSignal["any"]([]);',
    'window["AbortSignal"]["any"]([]);',
    'globalThis?.["AbortSignal"]?.["any"]?.([]);',
    '(AbortSignal?.["any"])([]);',
    '(window?.["AbortSignal"])["any"]([]);',
    "const AbortSignal = {}; self.AbortSignal.any([]);",
  ])("reports a static API once: %s", async (code) => {
    expect(await messages(code, "abortsignal-any")).toHaveLength(1);
  });

  it.each([
    "window.navigation;",
    "globalThis.navigation;",
    "self.navigation;",
    'window["navigation"];',
    'globalThis?.["navigation"];',
    'globalThis["window"]["navigation"];',
    "const window = {}; globalThis.navigation;",
  ])("recognizes the Window global aliases: %s", async (code) => {
    expect(await messages(code, "navigation")).toHaveLength(1);
  });

  it.each([
    "navigator.clipboard;",
    "self.navigator.clipboard;",
    "self['window'].navigator.clipboard;",
    'globalThis["navigator"]["clipboard"];',
    'window?.["navigator"]?.["clipboard"];',
    "const navigator = {}; globalThis.navigator.clipboard;",
  ])("recognizes a qualified global instance: %s", async (code) => {
    // The clipboard floor also predates globalThis; count this API's diagnostics only.
    const result = await messages(code, "async-clipboard", "module", "api.Navigator.clipboard");
    expect(
      result.filter((message) => message.includes("Feature ID: async-clipboard.")),
    ).toHaveLength(1);
  });

  it.each([
    "new Worker('worker.js', { type: 'module' });",
    "new window.Worker('worker.js', { type: 'module' });",
    'new globalThis["Worker"]("worker.js", { ["type"]: "module" });',
    "new self.Worker('worker.js', { ['type']: 'module' });",
    "const Worker = class {}; new window.Worker('worker.js', { type: 'module' });",
  ])("reports qualified constructor options: %s", async (code) => {
    expect(await messages(code, "js-modules-workers")).toHaveLength(1);
  });

  it.each([
    "canvas.getContext('2d', { alpha: true });",
    "canvas['getContext']('2d', { ['alpha']: true });",
    "canvas?.['getContext']?.('2d', { ['alpha']: true });",
    "(canvas?.['getContext'])('2d', { ['alpha']: true });",
  ])("skips instance options without type services: %s", async (code) => {
    expect(await messages(code, "canvas-2d-alpha")).toEqual([]);
  });

  it.each([
    "gl.getSupportedExtensions().includes('EXT_sRGB');",
    "gl['getSupportedExtensions']()['includes']('EXT_sRGB');",
    "gl?.['getSupportedExtensions']?.()?.['includes']?.('EXT_sRGB');",
    "(gl?.['getSupportedExtensions'])()['includes']('EXT_sRGB');",
  ])("skips instance call chains without type services: %s", async (code) => {
    expect(await messages(code, "ext-srgb")).toEqual([]);
  });

  it.each([
    ["function f(structuredClone) { structuredClone({}); }", "structured-clone"],
    ["const window = {}; window.structuredClone({});", "structured-clone"],
    ["const globalThis = {}; globalThis.structuredClone({});", "structured-clone"],
    ["const self = {}; self.structuredClone({});", "structured-clone"],
    ["const self = {}; self.globalThis.structuredClone({});", "structured-clone"],
    ["self[window].structuredClone({});", "structured-clone"],
    ["globalThis.custom.window.structuredClone({});", "structured-clone"],
    ["window[structuredClone]({});", "structured-clone"],
    ["const self = {}; self.AbortSignal.any([]);", "abortsignal-any"],
    ["window[AbortSignal].any([]);", "abortsignal-any"],
    ["AbortSignal[any]([]);", "abortsignal-any"],
    ["const self = {}; self.navigation;", "navigation"],
    ["globalThis[navigator].clipboard;", "async-clipboard"],
    ["const self = {}; new self.BroadcastChannel('channel');", "broadcast-channel"],
    ['new window[BroadcastChannel]("channel");', "broadcast-channel"],
    ["function f(Worker) { new Worker('w.js', { type: 'module' }); }", "js-modules-workers"],
    [
      "const globalThis = {}; new globalThis.Worker('w.js', { type: 'module' });",
      "js-modules-workers",
    ],
    ["new Worker('w.js', { [type]: 'module' });", "js-modules-workers"],
    ["canvas[getContext]('2d', { alpha: true });", "canvas-2d-alpha"],
    ["canvas.getContext('2d', { [alpha]: true });", "canvas-2d-alpha"],
    ["gl.getSupportedExtensions()[includes]('EXT_sRGB');", "ext-srgb"],
    ["gl[getSupportedExtensions]().includes('EXT_sRGB');", "ext-srgb"],
  ])("ignores shadowed globals and dynamic keys: %s", async (code, featureId) => {
    expect(await messages(code, featureId)).toEqual([]);
  });

  it.each([
    ["window.navigation = shim;", "navigation"],
    ["window.navigation = shim; window.navigation;", "navigation"],
    ["({ a: window.navigation } = shims); window.navigation;", "navigation"],
    ["(window.navigation) = shim; window.navigation;", "navigation"],
    ["(structuredClone) = clone; structuredClone({});", "structured-clone"],
    ["[structuredClone] = [clone]; structuredClone({});", "structured-clone"],
    ["for (window.navigation of shims) window.navigation;", "navigation"],
    ["for (window.navigation in shims) window.navigation;", "navigation"],
    [
      "({ structuredClone } = { structuredClone: clone }); structuredClone({});",
      "structured-clone",
    ],
    ["({ structuredClone = clone } = {}); structuredClone({});", "structured-clone"],
    ["globalThis.structuredClone = clone; structuredClone({});", "structured-clone"],
    [
      "Object.assign(globalThis, { structuredClone: (x) => x }); structuredClone({});",
      "structured-clone",
    ],
    ["AbortSignal.any = any; AbortSignal.any([]);", "abortsignal-any"],
  ])("ignores a global that the file replaces: %s", async (code, featureId) => {
    expect(await messages(code, featureId)).toEqual([]);
  });

  it.each([
    ["window.navigation; window.navigation = shim;", "navigation"],
    ["app.navigation = null; window.navigation;", "navigation"],
    ["[app.navigation] = [null]; window.navigation;", "navigation"],
    ["if (app.navigation) { (window.navigation); }", "navigation"],
    ["({ app = structuredClone } = {}); structuredClone({});", "structured-clone"],
    ["/* global structuredClone */ structuredClone({});", "structured-clone"],
    [
      "if (typeof structuredClone !== 'function') globalThis.structuredClone = clone; structuredClone({});",
      "structured-clone",
    ],
    ["globalThis.structuredClone ??= clone; structuredClone({});", "structured-clone"],
    [
      "globalThis.structuredClone = globalThis.structuredClone || clone; structuredClone({});",
      "structured-clone",
    ],
  ])("reports a global that can still be the browser's: %s", async (code, featureId) => {
    expect(await messages(code, featureId)).toHaveLength(1);
  });

  it("follows a computed pattern for each call but not a nested local method", async () => {
    const direct = "const key = 'structuredClone'; const { [key]: copy } = self;";
    expect(await messages(`${direct} copy({}); copy({});`, "structured-clone")).toHaveLength(2);
    const nested = "const { box: { structuredClone: copy } } = window;";
    expect(await messages(`${nested} copy({}); copy({});`, "structured-clone")).toEqual([]);
  });

  it("keeps a deletion separate from other prefix operations on the same key", async () => {
    const use = "structuredClone({});";
    const before = "const key = 'structuredClone'; ++local.structuredClone;";
    const after = "--local[key];";
    const lint = (operation: string) =>
      messages(`${before} ${operation} ${after} ${use}`, "structured-clone");
    expect(await lint("delete window[key];")).toEqual([]);
    expect(await lint("delete (window.structuredClone);")).toEqual([]);
    expect(await lint("delete other.structuredClone;")).toHaveLength(1);
    expect(await lint("if (reset) delete window.structuredClone;")).toHaveLength(1);
  });

  it("follows a path of any length to a global", async () => {
    const length = 8000;
    const patterns = Array.from({ length }, (_, i) => `const { window: w${i + 1} } = w${i};`);
    const program = (start: string) =>
      `const w0 = ${start}; ${patterns.join("")} w${length}.structuredClone({});`;
    expect(await messages(program("window"), "structured-clone")).toHaveLength(1);
    expect(await messages(program("shims"), "structured-clone")).toEqual([]);
  });

  /** The `with` statement has a report of its own. */
  async function reportsIn(code: string, featureId: string) {
    const all = await messages(code, featureId, "script");
    return all.filter((message) => message.endsWith(`Feature ID: ${featureId}.`));
  }

  it("checks the binding at each use of a cached global alias", async () => {
    const code = "const copy = structuredClone; copy({}); with ({ copy: shim }) copy({});";
    expect(await reportsIn(code, "structured-clone")).toHaveLength(1);
  });

  it.each([
    "with ({}) structuredClone({});",
    "with ({ clone: 1, 'copy': 2, 3: 4, [`text`]: 5 }) structuredClone({});",
    "with ([1]) structuredClone({});",
    "with (Math) structuredClone({});",
    "with (new Date()) structuredClone({});",
    "with (window.self) structuredClone({});",
    "with (settings) structuredClone({});",
    "const box = { clone: 1 }; with (box) structuredClone({});",
    "with ({ structuredClone }) structuredClone({});",
    "with ({ structuredClone: clone }) with (window) structuredClone({});",
    "with ({ structuredClone: clone }) {} with (settings) structuredClone({});",
    "const mock = { structuredClone: clone }; with (document) structuredClone({});",
    "const mock = {}; mock.structuredClone = clone; with (document) structuredClone({});",
    "Math.structuredClone = clone; with (document) structuredClone({});",
    "class Mock { structuredClone() {} } const box = {}; with (box) structuredClone({});",
    "with (document) structuredClone({}); window.structuredClone = clone;",
    "with ({ structuredClone: 1 }) structuredClone = clone; structuredClone({});",
    "with (settings) structuredClone = clone; structuredClone({});",
    "Object.prototype.structuredClone = clone; with ({}) structuredClone = clone; structuredClone({});",
  ])("reports a global that no object of a with statement hides: %s", async (code) => {
    expect(await reportsIn(code, "structured-clone")).toHaveLength(1);
  });

  it.each([
    "with ({ structuredClone: clone }) structuredClone({});",
    "with ({ 'structuredClone': clone }) structuredClone({});",
    "with ({ get [`structuredClone`]() { return clone; } }) structuredClone({});",
    "const key = 'structuredClone'; with ({ [key]: clone }) structuredClone({});",
    "const mock = { structuredClone: clone }; with (mock) structuredClone({});",
    "const mock = { structuredClone: clone }; with ({ ...mock }) structuredClone({});",
    "const mock = { structuredClone: clone }; with ({ __proto__: mock }) structuredClone({});",
    "const mock = { structuredClone: clone }; with (Object.create(mock)) structuredClone({});",
    "const mock = {}; mock.structuredClone = clone; with (mock) structuredClone({});",
    "const mock = {}, key = 'structuredClone'; mock[key] = clone; with (mock) structuredClone({});",
    "class Mock { structuredClone() {} } with (new Mock()) structuredClone({});",
    "function run(box) { with (box) structuredClone({}); } run({ structuredClone: clone });",
    "document.structuredClone = clone; with (document) structuredClone({});",
    "Object.assign(document, { structuredClone: clone }); with (document) structuredClone({});",
    "with (new Proxy({}, { has: () => true })) structuredClone({});",
    "const window = { structuredClone: clone }; with (window) structuredClone({});",
    "with ({ window: { structuredClone: clone } }) with (window) structuredClone({});",
    "with ({}) structuredClone = clone; structuredClone({});",
    "window.structuredClone = clone; with (window) structuredClone({});",
    "Object.prototype.structuredClone = clone; with ({}) structuredClone({});",
  ])("ignores a name that the object of a with statement gives: %s", async (code) => {
    expect(await reportsIn(code, "structured-clone")).toEqual([]);
  });

  it("asks the object of a with statement for the names of delegated checks too", async () => {
    const use = "Temporal.Now.instant();";
    expect(await reportsIn(`with (Math) ${use}`, "temporal")).toHaveLength(1);
    expect(
      await reportsIn(`const own = { Temporal: fake }; with (own) ${use}`, "temporal"),
    ).toEqual([]);
  });

  it.each([
    "var a = b; var b = a; with (a) structuredClone({});",
    "with (box) { var box = other; var other = box; structuredClone({}); }",
    "with (structuredClone) structuredClone({});",
    `${"with ({}) ".repeat(300)} structuredClone({});`,
    `with (box) { ${Array.from({ length: 3000 }, (_, i) => `n${i + 1}.n${i} = 1;`).join("")} structuredClone({}); n0.x; }`,
  ])("finishes on with statements that depend on each other: %.60s", async (code) => {
    expect(await reportsIn(code, "structured-clone")).toHaveLength(1);
  });

  it("reports the read that saves a method, and the call after the file puts it back", async () => {
    const save = "const native = AbortSignal.any; AbortSignal.any = any;";
    expect(await messages(`${save} AbortSignal.any([]);`, "abortsignal-any")).toHaveLength(1);
    const restore = "AbortSignal.any = native; AbortSignal.any([]);";
    expect(await messages(`${save} ${restore}`, "abortsignal-any")).toHaveLength(2);
  });

  it("reports an assignment that runs a setter, and a later read", async () => {
    expect(await messages("window.onscrollend = () => {};", "scrollend")).toHaveLength(1);
    expect(
      await messages("window.onscrollend = null; window.onscrollend;", "scrollend"),
    ).toHaveLength(2);
  });

  it("honors script-scope declarations of a qualified global root", async () => {
    expect(
      await messages("var self = {}; self.structuredClone({});", "structured-clone", "script"),
    ).toEqual([]);
  });

  it.each([
    "delete navigator.gpu;",
    "delete window.navigator['gpu'];",
    "typeof navigator.gpu;",
    "typeof navigator?.gpu === 'object';",
  ])("stays silent for a member that nothing reads: %s", async (code) => {
    expect(await messages(code, "webgpu")).toEqual([]);
  });

  it.each([
    "delete navigator.gpu.custom;",
    "typeof navigator.gpu.requestAdapter;",
    "delete cache[navigator.gpu];",
    "void navigator.gpu;",
  ])("reports a member that a delete or a check reads on the way: %s", async (code) => {
    expect(await messages(code, "webgpu")).toHaveLength(1);
  });
});
