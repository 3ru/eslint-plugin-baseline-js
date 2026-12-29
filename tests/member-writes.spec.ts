import { rm } from "node:fs/promises";
import { ESLint } from "eslint";
import { describe, expect, it, onTestFinished } from "vitest";
import plugin from "../src";
import type { CommonRuleOptions } from "../src/config";
import { reportingPolicyForCompat } from "./utils/policy";
import { createTypedFixture, lintTypedFixture } from "./utils/typed-fixture";

function optionsFor(feature: string, compatKey: string) {
  return {
    available: reportingPolicyForCompat(feature, compatKey),
    includeWebApis: { preset: "auto", only: [feature] },
    includeJsBuiltins: { preset: "auto", only: [feature] },
  } satisfies CommonRuleOptions;
}

/** The lines with a report in JavaScript that is linted without types. */
async function linesIn(
  code: string,
  feature: string,
  compatKey: string,
  sourceType: "module" | "script" = "module",
) {
  const eslint = new ESLint({
    overrideConfigFile: true,
    overrideConfig: {
      languageOptions: { sourceType },
      plugins: { "baseline-js": plugin as unknown as ESLint.Plugin },
      rules: { "baseline-js/use-baseline": ["error", optionsFor(feature, compatKey)] },
    },
  });
  const [{ messages }] = await eslint.lintText(code, { filePath: "test.js" });
  return messages.map(({ line, message, fatal }) => (fatal ? message : line));
}

async function typedLinesIn(code: string, feature: string, compatKey: string, lib = ["ESNext"]) {
  const fixture = await createTypedFixture(code, { target: "ESNext", lib: [...lib, "DOM"] });
  onTestFinished(() => rm(fixture.root, { recursive: true, force: true }));
  const messages = await lintTypedFixture(fixture, optionsFor(feature, compatKey));
  return messages.map(({ line }) => line);
}

describe("an assignment to a read-only member", () => {
  it.each([
    ["navigator.gpu = shim;\nnavigator.gpu;"],
    ['if (!("gpu" in navigator)) {\n  navigator.gpu = shim; navigator.gpu.requestAdapter();\n}'],
    ["Object.assign(navigator, { gpu: shim });\nnavigator.gpu;"],
    ["[navigator.gpu] = [shim];\nnavigator.gpu;"],
  ])("throws in strict code, so a later read finds the program's value: %s", async (code) => {
    expect(await linesIn(code, "webgpu", "api.Navigator.gpu")).toEqual([]);
  });

  it.each([
    ["navigator.gpu = shim;\nnavigator.gpu;", "webgpu", "api.Navigator.gpu"],
    [
      'if (!("gpu" in navigator)) navigator.gpu = shim;\nnavigator.gpu;',
      "webgpu",
      "api.Navigator.gpu",
    ],
    ["trustedTypes = shim;\nwindow.trustedTypes;", "trusted-types", "api.trustedTypes"],
    [
      'Notification.permission = "granted";\nNotification.permission;',
      "notifications",
      "api.Notification.permission_static",
    ],
    [
      'Symbol.dispose = Symbol("dispose");\nSymbol.dispose;',
      "explicit-resource-management",
      "javascript.builtins.Symbol.dispose",
    ],
  ])("changes nothing in a script, so a later read is reported: %s", async (code, feature, key) => {
    expect(await linesIn(code, feature, key, "script")).toEqual([2]);
  });

  it.each([
    ["function install() {\n'use strict'; navigator.gpu = shim; navigator.gpu;\n}\ninstall();"],
    ["class Gpu { install() {\nnavigator.gpu = shim; navigator.gpu;\n} }\nnew Gpu().install();"],
    ["Object.assign(navigator, { gpu: shim });\nnavigator.gpu;"],
  ])("throws where a script has strict code or a function that throws: %s", async (code) => {
    expect(await linesIn(code, "webgpu", "api.Navigator.gpu", "script")).toEqual([]);
  });

  it.each([
    ["try { navigator.gpu = shim; } catch {}\nnavigator.gpu;"],
    ["try { Object.assign(navigator, { gpu: shim }); } catch {}\nnavigator.gpu;"],
    ['Reflect.set(navigator, "gpu", shim);\nnavigator.gpu;'],
    [
      "function install() { try { navigator.gpu = shim; } finally {\nnavigator.gpu;\n} }\ninstall();",
    ],
    ["async function install() { navigator.gpu = shim; } install();\nnavigator.gpu;"],
  ])("leaves the platform's value where the code goes on: %s", async (code) => {
    expect(await linesIn(code, "webgpu", "api.Navigator.gpu")).toEqual([2]);
  });

  it.each([
    ["navigator = { gpu: shim };\nnavigator.gpu;"],
    ["window.navigator = { gpu: shim };\nnavigator.gpu;"],
    ["window = { navigator: { gpu: shim } };\nwindow.navigator.gpu;"],
  ])("leaves the global that leads to a member: %s", async (code) => {
    expect(await linesIn(code, "webgpu", "api.Navigator.gpu", "script")).toEqual([2]);
  });

  it.each([
    ["navigator = navigator || {};\nnavigator.share = shim;\nnavigator.share({});"],
    ["const navigator = {};\nnavigator.share = shim;\nnavigator.share({});"],
    ['Object.defineProperty(navigator, "share", { value: shim });\nnavigator.share({});'],
  ])("does not hide a member of the program: %s", async (code) => {
    expect(await linesIn(code, "share", "api.Navigator.share", "script")).toEqual([]);
  });

  it("means the same for an object that only its type identifies", async () => {
    const styles = `export function read(element: HTMLElement) {
      try { (element as any).attributeStyleMap = {}; } catch (error) {}
      return element.attributeStyleMap;
    }
    export function replace(element: HTMLElement) {
      (element as any).attributeStyleMap = {};
      return element.attributeStyleMap;
    }`;
    expect(await typedLinesIn(styles, "css-typed-om", "api.HTMLElement.attributeStyleMap")).toEqual(
      [3],
    );
    const buffers = `export function read(buffer: ArrayBuffer) {
      try { (buffer as any).resizable = true; } catch (error) {}
      return buffer.resizable;
    }`;
    expect(
      await typedLinesIn(buffers, "resizable-buffers", "javascript.builtins.ArrayBuffer.resizable"),
    ).toEqual([3]);
  });

  it("may do so on an object that nothing identifies", async () => {
    const code = `const own = { getDisplayMedia() {} };
    export function refuse(navigator: any) {
      try { navigator.mediaDevices = own; } catch (error) {}
      return (navigator.mediaDevices as MediaDevices).getDisplayMedia();
    }
    export function ignore(navigator: any) {
      Reflect.set(navigator, "mediaDevices", own);
      return (navigator.mediaDevices as MediaDevices).getDisplayMedia();
    }
    export function replace(navigator: any) {
      navigator.mediaDevices = own;
      return (navigator.mediaDevices as MediaDevices).getDisplayMedia();
    }
    export function mock(kit: { mediaDevices: MediaDevices }) {
      Reflect.set(kit, "mediaDevices", own);
      return kit.mediaDevices.getDisplayMedia();
    }`;
    expect(await typedLinesIn(code, "screen-capture", "api.MediaDevices.getDisplayMedia")).toEqual([
      4, 8,
    ]);
  });

  it("leaves the object that has the reported member", async () => {
    const code = `const own = { getDisplayMedia() {} };
    export function refuse(navigator: Navigator) {
      try { (navigator as any).mediaDevices = own; } catch (error) {}
      return navigator.mediaDevices.getDisplayMedia();
    }
    export function ignore(navigator: Navigator) {
      Reflect.set(navigator, "mediaDevices", own);
      return navigator.mediaDevices.getDisplayMedia();
    }
    export function replace(navigator: Navigator) {
      (navigator as any).mediaDevices = own;
      return navigator.mediaDevices.getDisplayMedia();
    }
    export function shadow(navigator: Navigator) {
      Object.defineProperty(navigator, "mediaDevices", { value: own });
      return navigator.mediaDevices.getDisplayMedia();
    }`;
    expect(await typedLinesIn(code, "screen-capture", "api.MediaDevices.getDisplayMedia")).toEqual([
      4, 8,
    ]);
  });
});

it.each(["assign", "reload", "replace"])(
  "reports a call of location.%s after an assignment, which the browser refuses",
  async (method) => {
    const code = `export function go(location: Location, visit: () => void) {
      try { (location as any).${method} = visit; } catch (error) {}
      (location as any).${method}("/");
    }
    export function visit(page: { ${method}(url: string): void }, visit: () => void) {
      page.${method} = visit;
      page.${method}("/");
    }`;
    expect(await typedLinesIn(code, "location", `api.Location.${method}`)).toEqual([3]);
  },
);

describe("a deleted member", () => {
  it.each([
    ["delete Symbol.asyncIterator;", "module", false],
    ["delete Symbol.asyncIterator;", "script", true],
    ['"use strict"; delete Symbol.asyncIterator;', "script", false],
    ['Reflect.deleteProperty(Symbol, "asyncIterator");', "module", true],
    ["try { delete Symbol.asyncIterator; } catch (error) {}", "module", true],
    [
      'delete Symbol.asyncIterator; Reflect.deleteProperty(Symbol, "asyncIterator");',
      "module",
      false,
    ],
    [
      "try { delete Symbol.asyncIterator; } catch (error) {} delete Symbol.asyncIterator;",
      "module",
      false,
    ],
    [
      'delete Symbol.asyncIterator; Object.defineProperty(Symbol, "asyncIterator", {});',
      "module",
      false,
    ],
    [
      'Object.defineProperty(Symbol, "asyncIterator", {}); delete Symbol.asyncIterator;',
      "module",
      false,
    ],
  ] as const)("checks a fixed constant after %s in a %s", async (setup, sourceType, isReported) => {
    const code = `${setup}\nSymbol.asyncIterator;`;
    const key = "javascript.builtins.Symbol.asyncIterator";
    expect(await linesIn(code, "async-iterators", key, sourceType)).toEqual(isReported ? [2] : []);
  });

  const trustedTypes = ["trusted-types", "api.trustedTypes", "script"] as const;
  it.each([
    ["delete window.trustedTypes;\nwindow.trustedTypes = shim;\nwindow.trustedTypes;"],
    ["delete trustedTypes;\nwindow.trustedTypes = shim;\nwindow.trustedTypes;"],
    ['Reflect.deleteProperty(self, "trustedTypes");\ntrustedTypes = shim;\nwindow.trustedTypes;'],
  ])("is gone from the window, so an assignment adds the program's own: %s", async (code) => {
    expect(await linesIn(code, ...trustedTypes)).toEqual([]);
  });

  it.each([
    ["delete document.trustedTypes;\nwindow.trustedTypes = shim;\nwindow.trustedTypes;"],
    ["if (isMocked) delete trustedTypes;\ntrustedTypes = shim;\nwindow.trustedTypes;"],
    ["let trustedTypes; delete trustedTypes;\nwindow.trustedTypes = shim;\nwindow.trustedTypes;"],
  ])("stays if the window can still have it: %s", async (code) => {
    expect(await linesIn(code, ...trustedTypes)).toEqual([3]);
  });

  it("stays if no program can delete it", async () => {
    const mock = "delete window.document;\nwindow.document = shim;\nwindow.document;";
    expect(await linesIn(mock, "dom", "api.Window.document", "script")).toEqual([3]);
  });

  it("stays if the object may be frozen", async () => {
    const code = `export function read(navigator: Navigator) {
      Object.freeze(Navigator.prototype); Reflect.deleteProperty(Navigator.prototype, "gpu");
      return navigator.gpu;
    }`;
    expect(await typedLinesIn(code, "webgpu", "api.Navigator.gpu")).toEqual([3]);
  });

  it("stays if the object only inherits it", async () => {
    const mock = "delete navigator.gpu;\nnavigator.gpu = shim;\nnavigator.gpu;";
    expect(await linesIn(mock, "webgpu", "api.Navigator.gpu", "script")).toEqual([3]);
  });

  it.each([
    ["Navigator", []],
    ["EventTarget", [3]],
  ])(
    "is gone from the objects that inherit it after a delete on %s.prototype",
    async (name, lines) => {
      const code = `export function read(navigator: Navigator, gpu: unknown) {
      delete (${name}.prototype as any).gpu; Reflect.set(navigator, "gpu", gpu);
      return navigator.gpu;
    }`;
      expect(await typedLinesIn(code, "webgpu", "api.Navigator.gpu")).toEqual(lines);
    },
  );

  it.each([
    ["PlainDate", false],
    ["PlainTime", true],
  ])("is gone after a delete on Temporal.%s.prototype", async (name, isReported) => {
    const code = `export function read(date: Temporal.PlainDate, year: unknown) {
      Reflect.deleteProperty(Temporal.${name}.prototype, "year"); Reflect.set(date, "year", year);
      return date.year;
    }`;
    const lines = await typedLinesIn(
      code,
      "temporal",
      "javascript.builtins.Temporal.PlainDate.year",
    );
    expect(lines.includes(3)).toBe(isReported);
  });

  it("can be a handler of the window", async () => {
    const code = "window.onscrollend = handle;";
    const event = ["scrollend", "api.Document.scrollend_event"] as const;
    expect(await linesIn(code, ...event)).toEqual([1]);
    expect(await linesIn(`delete window.onscrollend;\n${code}`, ...event)).toEqual([]);
  });
});

describe("a redefined member", () => {
  it("shadows an accessor of the prototype", async () => {
    const code = `Object.defineProperty(navigator, "gpu", { value: shim });
    navigator.gpu;
    Reflect.defineProperty(navigator, "gpu", { value: shim });
    navigator.gpu;`;
    expect(await linesIn(code, "webgpu", "api.Navigator.gpu")).toEqual([]);
  });

  it.each([
    ["PlainDate", false],
    ["PlainTime", true],
  ])("is the program's after a method for Temporal.%s.prototype", async (name, isReported) => {
    const code = `export function next(date: Temporal.PlainDate, add: () => Temporal.PlainDate) {
      Object.defineProperty(Temporal.${name}.prototype, "add", { value: add });
      return date.add({ days: 1 });
    }`;
    const lines = await typedLinesIn(
      code,
      "temporal",
      "javascript.builtins.Temporal.PlainDate.add",
    );
    expect(lines.includes(3)).toBe(isReported);
  });

  it.each([
    [
      'Reflect.defineProperty(Symbol, "dispose", { value: shim });\nSymbol.dispose;',
      "javascript.builtins.Symbol.dispose",
    ],
    [
      'try { Object.defineProperty(Symbol, "dispose", { value: shim }); } catch {}\nSymbol.dispose;',
      "javascript.builtins.Symbol.dispose",
    ],
  ])("stays the platform's if no program can redefine it: %s", async (code, key) => {
    expect(await linesIn(code, "explicit-resource-management", key)).toEqual([2]);
  });

  it("still leads to the platform's members if no program can redefine it", async () => {
    const code = `const own = { value: { startViewTransition() {} } };
    export function keep(view: Window) {
      Reflect.defineProperty(view, "document", own);
      return view.document.startViewTransition();
    }
    export function replace(frame: HTMLIFrameElement) {
      Reflect.defineProperty(frame, "ownerDocument", own);
      return frame.ownerDocument.startViewTransition();
    }`;
    const key = "api.Document.startViewTransition";
    expect(await typedLinesIn(code, "view-transitions", key)).toEqual([4]);
  });

  it("ends a run that throws", async () => {
    const code = 'Object.defineProperty(Symbol, "dispose", { value: shim });\nSymbol.dispose;';
    const key = "javascript.builtins.Symbol.dispose";
    expect(await linesIn(code, "explicit-resource-management", key)).toEqual([]);
  });

  it.each(["assign", "replace"])("keeps location.%s, which is no program's", async (name) => {
    const code = `export function go(location: Location, visit: PropertyDescriptor) {
      try { Object.defineProperty(location, "${name}", visit); } catch (error) {}
      location.${name}("/");
    }
    export function visit(page: { ${name}(url: string): void }, visit: PropertyDescriptor) {
      try { Object.defineProperty(page, "${name}", visit); } catch (error) {}
      page.${name}("/");
    }`;
    expect(await typedLinesIn(code, "location", `api.Location.${name}`)).toEqual([3]);
  });
});

it.each([
  ["window", "self"],
  ["globalThis", "window"],
])("knows that %s and %s name one object", async (one, other) => {
  const code = `${one}.trustedTypes = shim;\n${other}.trustedTypes;`;
  expect(await linesIn(code, "trusted-types", "api.trustedTypes")).toEqual([]);
  const local = `export function read(${one}) {\n${code}\n}`;
  expect(await linesIn(local, "trusted-types", "api.trustedTypes")).toEqual([3]);
});

it.each([
  ["with ({ trustedTypes: 1 }) trustedTypes = shim;", true],
  ["with ({ trustedTypes: 1 }) delete trustedTypes;", true],
  ["with (delete trustedTypes, {});", false],
])("knows that the object of a `with` statement can have a name: %s", async (code, isReported) => {
  const read = `${code}\nwindow.trustedTypes;`;
  const lines = await linesIn(read, "trusted-types", "api.trustedTypes", "script");
  expect(lines.includes(2)).toBe(isReported);
});

describe("a value that the program stores", () => {
  const own = "(value) => value";
  it.each([
    ["function keep() {} keep.x = native; window.structuredClone = keep.x;", true],
    [`function keep() {} keep.x = ${own}; window.structuredClone = keep.x;`, false],
    ["box.x = native; window.structuredClone = box.x;", true],
    [`box.x = ${own}; window.structuredClone = box.x;`, false],
    ["window.onkeydown = native; window.structuredClone = window.onkeydown;", true],
    [`window.onkeydown = ${own}; window.structuredClone = window.onkeydown;`, false],
    ["window.onkeydown = () => { window.structuredClone = native; }; window.onkeydown();", true],
  ])("is what a later read finds, also behind a setter: %s", async (code, isReported) => {
    const run = `export function run(box) {
      const native = window.structuredClone; window.structuredClone = ${own};
      ${code}
      structuredClone(1);
    }`;
    const lines = await linesIn(run, "structured-clone", "api.structuredClone");
    expect(lines.includes(4)).toBe(isReported);
  });

  it.each([
    ["list.length = 0;", false],
    ["list.length = 0; list.push(1);", true],
  ])("counts for the length of a list: %s", async (code, isReported) => {
    const run = `const native = window.structuredClone; const list = [1]; ${code}
    window.structuredClone = ${own}; if (list.length > 0) window.structuredClone = native;
    structuredClone(1);`;
    const lines = await linesIn(run, "structured-clone", "api.structuredClone");
    expect(lines.includes(3)).toBe(isReported);
  });
});

describe("an assignment that replaces a member", () => {
  it.each([
    ["window.open = shim;\nopen();\nwindow.open();", "window", "api.Window.open"],
    ["window.parent = shim;\nwindow.parent;", "window", "api.Window.parent"],
    ["navigator.share = shim;\nnavigator.share({});", "share", "api.Navigator.share"],
  ])("gives later reads the program's value: %s", async (code, feature, key) => {
    expect(await linesIn(code, feature, key)).toEqual([]);
  });

  it.each([[["ES2021"]], [["ES2022"]], [["ESNext"]]])(
    "is no use of an error's data, whatever library is loaded: %s",
    async (lib) => {
      const code = `export function wrap(message: string, cause: unknown) {
        const error = new Error(message);
        error.cause = cause;
        return error;
      }
      export class Failure extends Error {
        fail(cause: unknown) { this.cause = cause; }
      }
      export function read(error: Error) { return error.cause; }`;
      expect(
        await typedLinesIn(code, "error-cause", "javascript.builtins.Error.cause", lib),
      ).toEqual([9]);
    },
  );
});

it("reads the browser's value after an assignment that strict code can make without an effect", async () => {
  const fullscreen = `export function read(document: Document, element: Element) {
    (document as any).fullscreenElement = element;
    return document.fullscreenElement;
  }`;
  const key = "api.Document.fullscreenElement";
  expect(await typedLinesIn(fullscreen, "fullscreen", key)).toContain(3);
});

it("reads the engine's value after an assignment to regex.lastIndex", async () => {
  const code = `export function next(text: string) {
    var pattern = /a/g; pattern.lastIndex = 0; pattern.exec(text);
    return pattern.lastIndex;
  }`;
  const key = "javascript.builtins.RegExp.lastIndex";
  expect(await typedLinesIn(code, "regexp", key)).toContain(3);
});

it("reports an assignment that runs a setter, and the later read", async () => {
  const popover = `export function open(element: HTMLElement) {
    element.popover = "auto";
    return element.popover;
  }`;
  expect(await typedLinesIn(popover, "popover", "api.HTMLElement.popover")).toEqual([2, 3]);
});
