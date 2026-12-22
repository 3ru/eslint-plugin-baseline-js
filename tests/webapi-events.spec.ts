import { promises as fs } from "node:fs";
import { ESLint } from "eslint";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import plugin from "../src";
import apiDescriptors from "../src/baseline/data/descriptors.api";
import type { EventDescriptor, InstanceMemberDescriptor } from "../src/baseline/types";
import { lintWithBaseline } from "./helpers";
import { compatReportedUnder, reportingPolicyForCompat } from "./utils/policy";
import { createTypedFixture, lintTypedFixture, lintTypedSource } from "./utils/typed-fixture";

type GeneratedEvent = EventDescriptor & { compatKey: string };

const NO_BASELINE = 0;
const events = apiDescriptors.filter(
  (descriptor): descriptor is GeneratedEvent => descriptor.kind === "event",
);
const reported = events.filter(({ featureId, compatKey }) =>
  compatReportedUnder(featureId, compatKey, NO_BASELINE),
);
const reportedHandlers = apiDescriptors.filter(
  (descriptor) =>
    descriptor.kind === "instanceMember" &&
    descriptor.globals !== undefined &&
    compatReportedUnder(descriptor.featureId, descriptor.compatKey, NO_BASELINE),
) as (InstanceMemberDescriptor & { compatKey: string })[];

function featureIdOf(message: string) {
  return message.match(/Feature ID: ([\w-]+)\.$/)?.[1];
}

function linesReporting(
  features: readonly string[],
  messages: readonly { line: number; message: string }[],
) {
  return messages.flatMap(({ line, message }) => {
    const feature = featureIdOf(message);
    return feature && features.includes(feature) ? [[line, feature]] : [];
  });
}

function featuresByLine(messages: readonly { line: number; message: string }[]) {
  const lines = new Map<number, Set<string | undefined>>();
  for (const { line, message } of messages) {
    const features = lines.get(line) ?? new Set();
    lines.set(line, features.add(featureIdOf(message)));
  }
  return lines;
}

async function lintWithoutTypes(featureId: string, compatKey: string, code: string) {
  const messages = await lintWithBaseline(
    code,
    reportingPolicyForCompat(featureId, compatKey),
    { sourceType: "module" },
    { includeWebApis: { preset: "auto", only: [featureId] }, includeJsBuiltins: false },
  );
  return messages.map(featureIdOf);
}

describe("events on global objects without type information", () => {
  it.each([
    ["scrollend", "api.Document.scrollend_event", "document.addEventListener('scrollend', run);"],
    ["scrollend", "api.Document.scrollend_event", "window.addEventListener('scrollend', run);"],
    ["scrollend", "api.Element.scrollend_event", "document.body.onscrollend = run;"],
    [
      "scrollend",
      "api.Element.scrollend_event",
      "window['document']?.documentElement?.addEventListener?.('scrollend', run);",
    ],
    ["beforeunload", "api.Window.beforeunload_event", "addEventListener('beforeunload', run);"],
    ["beforeunload", "api.Window.beforeunload_event", "globalThis.onbeforeunload = run;"],
    ["touch-events", "api.Element.touchmove_event", "document.ontouchmove = run;"],
    [
      "navigation",
      "api.Navigation.navigate_event",
      "navigation.addEventListener('navigate', run);",
    ],
    [
      "notifications",
      "api.ServiceWorkerGlobalScope.notificationclick_event",
      "self.addEventListener('notificationclick', run);",
    ],
    [
      "messageerror",
      "api.ServiceWorkerContainer.messageerror_event",
      "navigator.serviceWorker.onmessageerror = run;",
    ],
    [
      "navigation",
      "api.Navigation.navigate_event",
      "navigation.dispatchEvent(new Event('custom')); navigation.addEventListener('navigate', run);",
    ],
    [
      "page-lifecycle",
      "api.Document.freeze_event",
      "window.dispatchEvent(new CustomEvent('freeze')); document.addEventListener('freeze', run);",
    ],
    [
      "navigation",
      "api.Navigation.navigate_event",
      "document.dispatchEvent(new CustomEvent('navigate')); navigation.addEventListener('navigate', run);",
    ],
    [
      "resource-timing",
      "api.Performance.resourcetimingbufferfull_event",
      "app.performance = null; performance.onresourcetimingbufferfull = run;",
    ],
    [
      "scrollend",
      "api.Element.scrollend_event",
      "document.body.addEventListener = wrap; document.documentElement.addEventListener('scrollend', run);",
    ],
    [
      "scrollend",
      "api.Element.scrollend_event",
      "const { body } = document; body.addEventListener('scrollend', run);",
    ],
  ])("[%s] reports %s: %s", async (featureId, compatKey, code) => {
    expect(await lintWithoutTypes(featureId, compatKey, code)).toEqual([featureId]);
  });

  it.each([
    ["an unknown receiver", "scrollend", "el.addEventListener('scrollend', run);"],
    [
      "an element looked up by selector",
      "scrollend",
      "document.querySelector('a').onscrollend = run;",
    ],
    [
      "a node that can be a custom element",
      "scrollend",
      "document.activeElement.onscrollend = run;",
    ],
    ["a property named after a global", "scrollend", "app.document.onscrollend = run;"],
    [
      "a shadowed global",
      "scrollend",
      "import document from './document.js'; document.addEventListener('scrollend', run);",
    ],
    [
      "a local function",
      "beforeunload",
      "function addEventListener() {} addEventListener('beforeunload', run);",
    ],
    ["an event name from a variable", "scrollend", "document.addEventListener(type, run);"],
    [
      "an event name with a variable part",
      "scrollend",
      "document.addEventListener('scroll' + suffix, run);",
    ],
    ["another method", "scrollend", "document.on('scrollend', run);"],
    ["a call without a listener", "scrollend", "document.addEventListener('scrollend');"],
    ["removal", "scrollend", "document.removeEventListener('scrollend', run);"],
    [
      "a global that the file assigns",
      "navigation",
      "navigation = createNavigation(); navigation.addEventListener('navigate', run);",
    ],
    [
      "a global that the file replaces",
      "resource-timing",
      "self.performance = createTimer(); performance.onresourcetimingbufferfull = run;",
    ],
    [
      "a method that the file replaces",
      "scrollend",
      "document.body.addEventListener = record; document.body.addEventListener('scrollend', run);",
    ],
    [
      "an event that the file dispatches on the same object",
      "page-lifecycle",
      "document.dispatchEvent(new CustomEvent('freeze', { detail: 1 })); document.addEventListener('freeze', run);",
    ],
    [
      "an event that the file dispatches below the listener",
      "page-lifecycle",
      "el.dispatchEvent(new CustomEvent('freeze')); document.addEventListener('freeze', run);",
    ],
    [
      "an event the object does not hear",
      "notifications",
      "document.addEventListener('notificationclick', run);",
    ],
    [
      "an event other scopes also hear",
      "messageerror",
      "self.addEventListener('messageerror', run); self.onmessageerror = run;",
    ],
    ["the event label as a property", "scrollend", "document.scrollend_event;"],
    ["a handler the object does not have", "focus-events", "document.body.onfocusin = run;"],
    [
      "an event of the same name in Cordova",
      "page-lifecycle",
      "document.addEventListener('resume', run);",
    ],
  ])("ignores %s", async (_reason, featureId, code) => {
    expect(
      await lintWithBaseline(
        code,
        NO_BASELINE,
        { sourceType: "module" },
        {
          includeWebApis: { preset: "auto", only: [featureId] },
          includeJsBuiltins: false,
        },
      ),
    ).toEqual([]);
  });

  it("covers every global that the data lists", async () => {
    const rows = [...reported, ...reportedHandlers].flatMap((descriptor) =>
      (descriptor.globals ?? []).flatMap((path) => {
        const code =
          descriptor.kind === "event"
            ? `${path}.addEventListener(${JSON.stringify(descriptor.type)}, run);`
            : `${path}.${descriptor.prop} = run;`;
        return [
          { code, featureId: descriptor.featureId },
          { code: `(function (${path.split(".")[0]}) { ${code} });`, featureId: undefined },
        ];
      }),
    );
    expect(rows.length).toBeGreaterThan(0);
    const eslint = new ESLint({
      overrideConfigFile: true,
      overrideConfig: {
        languageOptions: { ecmaVersion: 2022, sourceType: "module" },
        plugins: { "baseline-js": plugin as unknown as ESLint.Plugin },
        rules: {
          "baseline-js/use-baseline": [
            "error",
            {
              available: NO_BASELINE,
              includeWebApis: {
                preset: "safe",
                only: [...new Set([...reported, ...reportedHandlers].map((d) => d.featureId))],
              },
            },
          ],
        },
      },
    });
    const [result] = await eslint.lintText(rows.map(({ code }) => code).join("\n"));
    const onEvents = result.messages.filter(({ message }) =>
      /The '\w+' event on |The 'on\w+' member of /.test(message),
    );
    const lines = featuresByLine(onEvents);
    const wrong = rows.filter(({ featureId }, index) => {
      const features = lines.get(index + 1);
      return featureId ? !features?.has(featureId) : features !== undefined;
    });
    expect(wrong).toEqual([]);
  });
});

describe("events on typed receivers", () => {
  it.each([
    ["DOM", "lib.dom.d.ts"],
    ["WebWorker", "lib.webworker.d.ts"],
  ])("finds a listener on every interface that the %s library declares", async (lib) => {
    const source = events.map(
      ({ iface, type }, index) =>
        `declare const value${index}: ${iface}; value${index}.addEventListener(${JSON.stringify(type)}, () => {});`,
    );
    const fixture = await createTypedFixture(source.join("\n"), { lib: ["ES2023", lib] });
    try {
      const program = ts.createProgram([fixture.samplePath], fixture.compilerOptions);
      const file = program.getSourceFile(fixture.samplePath);
      const undeclared = new Set(
        ts
          .getPreEmitDiagnostics(program, file)
          .map(({ start = 0 }) => file?.getLineAndCharacterOfPosition(start).line),
      );
      const declared = events
        .map((event, index) => ({ event, line: index + 1 }))
        .filter(({ line }) => !undeclared.has(line - 1));
      expect(declared.length).toBeGreaterThan(0);

      const messages = await lintTypedFixture(fixture, {
        available: NO_BASELINE,
        includeWebApis: {
          preset: "type-aware",
          only: [...new Set(events.map((e) => e.featureId))],
        },
      });
      const lines = featuresByLine(messages);
      const missing = declared.filter(
        ({ event, line }) => reported.includes(event) && !lines.get(line)?.has(event.featureId),
      );
      expect(missing).toEqual([]);
    } finally {
      await fs.rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("uses the closest interface that receives the event", async () => {
    const source = `
      declare const video: HTMLVideoElement;
      video.addEventListener("error", () => {});
      document.body.addEventListener("error", () => {});
    `;
    const lines = async (...only: string[]) => {
      const messages = await lintTypedSource(source, {
        available: NO_BASELINE,
        includeWebApis: { preset: "type-aware", only },
      });
      return messages
        .filter(({ message }) => message.includes("'error' event"))
        .map(({ line, message }) => [line, featureIdOf(message)]);
    };
    expect(await lines("video")).toEqual([[3, "video"]]);
    expect(await lines("dom")).toEqual([[4, "dom"]]);
  });

  it("does not take `self` for a window when workers hear the same event", async () => {
    const only = ["postmessage", "hashchange"];
    const messages = await lintTypedSource(
      `
        window.addEventListener("message", () => {});
        window.onmessage = () => {};
        self.addEventListener("message", () => {});
        self.onmessage = () => {};
        globalThis.onmessage = () => {};
        const scope = self;
        scope.addEventListener("message", () => {});
        scope.onmessage = () => {};
        self.addEventListener("hashchange", () => {});
        self.onhashchange = () => {};
        scope.onhashchange = () => {};
      `,
      { available: NO_BASELINE, includeWebApis: { preset: "type-aware", only } },
    );
    expect(linesReporting(only, messages)).toEqual([
      [2, "postmessage"],
      [3, "postmessage"],
      [10, "hashchange"],
      [11, "hashchange"],
      [12, "hashchange"],
    ]);
  });

  it.each([
    {
      owner: "the platform",
      lib: ["ESNext", "DOM"],
      declarations: "",
      expected: [
        [2, "navigation"],
        [3, "navigation"],
        [4, "customized-built-in-elements"],
        [5, "customized-built-in-elements"],
        [6, "hashchange"],
        [7, "hashchange"],
      ],
    },
    {
      owner: "the program",
      lib: ["ESNext"],
      declarations: `
        interface Listens { addEventListener(type: string, listener: () => void): void }
        declare const navigation: Listens & { onnavigate: unknown };
        declare const document: { createElement(tag: string, options: { is: string }): unknown };
        declare const customElements: { define(...args: unknown[]): void };
        declare function addEventListener(type: string, listener: () => void): void;
        declare var onhashchange: unknown;
      `,
      expected: [],
    },
  ])("asks the types who declares a global: $owner", async ({ lib, declarations, expected }) => {
    const only = ["customized-built-in-elements", "hashchange", "navigation"];
    const fixture = await createTypedFixture(
      `/// <reference path="./globals.d.ts" />
navigation.addEventListener("navigate", () => {});
navigation.onnavigate = null;
document.createElement("button", { is: "x-button" });
customElements.define("x-button", class {} as never, { extends: "button" });
addEventListener("hashchange", () => {});
globalThis.onhashchange = null;`,
      { lib, files: { "globals.d.ts": declarations } },
    );
    try {
      const program = ts.createProgram([fixture.samplePath], fixture.compilerOptions);
      expect(ts.getPreEmitDiagnostics(program)).toEqual([]);
      const messages = await lintTypedFixture(fixture, {
        available: NO_BASELINE,
        includeWebApis: { preset: "type-aware", only },
      });
      expect(linesReporting(only, messages)).toEqual(expected);
    } finally {
      await fs.rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("reports a browser API that no declaration describes", async () => {
    const only = ["webusb"];
    const fixture = await createTypedFixture(
      `navigator.usb.addEventListener("connect", () => {});
navigator.usb.onconnect = null;`,
      { sample: "sample.js" },
    );
    try {
      const messages = await lintTypedFixture(fixture, {
        available: NO_BASELINE,
        includeWebApis: { preset: "type-aware", only },
      });
      expect(messages.filter(({ message }) => message.includes("connect'"))).toMatchObject([
        { line: 1 },
        { line: 2 },
      ]);
    } finally {
      await fs.rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("names a listener by its event and a handler by its property on every receiver", async () => {
    const messages = await lintTypedSource(
      `
        window.addEventListener("scrollend", () => {});
        window.onscrollend = null;
        document.createElement("div").addEventListener("scrollend", () => {});
        document.createElement("div").onscrollend = null;
      `,
      {
        available: NO_BASELINE,
        includeWebApis: { preset: "type-aware", only: ["scrollend"] },
        ignoreFeatures: ["functions"],
      },
    );
    expect(messages.map(({ message }) => message.split(" does not meet")[0])).toEqual([
      "The 'scrollend' event on Window",
      "The 'onscrollend' member of Window instances",
      "The 'scrollend' event on Element",
      "The 'onscrollend' member of HTMLElement instances",
    ]);
  });

  it("keeps types out of the check when Web API types are off", async () => {
    const messages = await lintTypedSource(
      `
        declare var list: HTMLUListElement;
        list.addEventListener("scrollend", () => {});
        list.ownerDocument.createElement("button", { is: "fancy-button" });
        document.addEventListener("scrollend", () => {});
      `,
      {
        available: NO_BASELINE,
        includeWebApis: { preset: "safe", only: ["scrollend", "customized-built-in-elements"] },
        includeJsBuiltins: { preset: "type-aware" },
        ignoreFeatures: ["functions"],
      },
    );
    expect(messages.map(({ line, message }) => [line, featureIdOf(message)])).toEqual([
      [5, "scrollend"],
    ]);
  });
});

describe("[customized-built-in-elements] without type information", () => {
  const featureId = "customized-built-in-elements";
  const compatKey = "api.CustomElementRegistry.builtin_element_support";

  it.each([
    "customElements.define('fancy-button', FancyButton, { extends: 'button' });",
    "window.customElements.define('fancy-button', class extends HTMLButtonElement {}, { extends: 'button' });",
    "const options = { extends: 'button' }; customElements.define('fancy-button', FancyButton, options);",
    "document.createElement('button', { is: 'fancy-button' });",
    "document.createElementNS('http://www.w3.org/1999/xhtml', 'button', { is: 'fancy-button' });",
  ])("reports %s", async (code) => {
    expect(await lintWithoutTypes(featureId, compatKey, code)).toEqual([featureId]);
  });

  it.each([
    "customElements.define('x-panel', Panel);",
    "customElements.define('x-panel', Panel, {});",
    "customElements.define('x-panel', Panel, { extends: tag });",
    "registry.define('fancy-button', FancyButton, { extends: 'button' });",
    "document.createElement('button', { customElementRegistry: registry });",
    "document.createElement('button', { is: undefined });",
    "document.createElement('button', { is: '' });",
    "document.createElement('button', { is: null });",
    "React.createElement('button', { is: 'fancy-button' });",
    "function render(document) { document.createElement('button', { is: 'fancy-button' }); }",
    "document.createElement = create; document.createElement('button', { is: 'fancy-button' });",
  ])("ignores %s", async (code) => {
    expect(await lintWithoutTypes(featureId, compatKey, code)).toEqual([]);
  });
});
