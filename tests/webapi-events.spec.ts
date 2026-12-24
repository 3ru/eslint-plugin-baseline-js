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

async function lintWithoutTypes(
  featureId: string,
  compatKey: string,
  code: string,
  options: { sourceType?: "script" | "module"; jsx?: boolean } = {},
) {
  const messages = await lintWithBaseline(
    code,
    reportingPolicyForCompat(featureId, compatKey),
    { sourceType: "module", ...options },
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
      "resource-timing",
      "api.Performance.resourcetimingbufferfull_event",
      "app.performance = null; performance.onresourcetimingbufferfull = run;",
    ],
    [
      "scrollend",
      "api.Element.scrollend_event",
      "const { body } = document; body.addEventListener('scrollend', run);",
    ],
    ["scrollend", "api.Document.scrollend_event", "document.addEventListener(`scrollend`, run);"],
    [
      "scrollend",
      "api.Document.scrollend_event",
      "const type = 'scrollend'; document.addEventListener(type, run);",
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
      "an event name that can change",
      "scrollend",
      "var type = 'scrollend'; type = next(); document.addEventListener(type, run);",
    ],
    [
      "an event name with a variable part",
      "scrollend",
      "document.addEventListener('scroll' + suffix, run);",
    ],
    ["another method", "scrollend", "document.on('scrollend', run);"],
    ["a call without a listener", "scrollend", "document.addEventListener('scrollend');"],
    [
      "a call with an empty listener",
      "scrollend",
      "document.addEventListener('scrollend', null); document.addEventListener('scrollend', undefined);",
    ],
    [
      "a call with a variable that is empty",
      "scrollend",
      "var none = null; document.addEventListener('scrollend', none); document.addEventListener('scrollend', void 0);",
    ],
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

  const [pageLifecycle, freezeEvent] = ["page-lifecycle", "api.Document.freeze_event"];
  const uses = ["document.addEventListener('freeze', run);", "document.onfreeze = run;"];

  it.each([
    [
      "sends the event",
      "document.dispatchEvent(new CustomEvent('freeze', { detail: 1 }));",
      "document.dispatchEvent(new CustomEvent('frozen', { detail: 1 }));",
    ],
    [
      "sends the event to another object",
      "slider.dispatchEvent(new CustomEvent('freeze'));",
      "slider.dispatchEvent(new CustomEvent('frozen'));",
    ],
    [
      "sends the event from a constant",
      "const event = new Event('freeze'); document.dispatchEvent(event);",
      "const event = new Event('frozen'); document.dispatchEvent(event);",
    ],
    [
      "names the event with a constant",
      "const type = 'freeze'; document.dispatchEvent(new Event(type));",
      "const type = 'frozen'; document.dispatchEvent(new Event(type));",
    ],
    [
      "names the event with a template",
      "document.dispatchEvent(new Event(`freeze`));",
      "document.dispatchEvent(new Event(`frozen`));",
    ],
    [
      "makes the event for another file",
      "import { send } from './send.js'; send(new window.CustomEvent('freeze'));",
      "import { send } from './send.js'; send(new window.CustomEvent('frozen'));",
    ],
    [
      "makes the event with another constructor of the platform",
      "document.dispatchEvent(new PageTransitionEvent('freeze'));",
      "document.dispatchEvent(new PageTransitionEvent('frozen'));",
    ],
    [
      "makes the event with `createEvent`",
      "const event = document.createEvent('Event'); event.initEvent('freeze', true, true); document.dispatchEvent(event);",
      "const range = document.createRange(); range.setStart(document, 0);",
    ],
    [
      "has a class of the event",
      "class Freeze extends Event { constructor() { super('freeze'); } } document.dispatchEvent(new Freeze());",
      "class Freeze extends Note { constructor() { super('frozen'); } } document.append(new Freeze());",
    ],
    [
      "gives the type to a function that sends events",
      "function emit(type) { document.dispatchEvent(new Event(type)); } emit('freeze');",
      "function emit(type) { document.title = type; } emit('frozen');",
    ],
    [
      "gives the type to a function of another file",
      "import { emit } from './emit.js'; emit(document, 'freeze');",
      "import { emit } from './emit.js'; emit(document, 'frozen');",
    ],
    [
      "puts a prefix before the type",
      "import { emit } from './emit.js'; export const pause = (prefix) => emit(prefix + 'freeze');",
      "import { emit } from './emit.js'; export const pause = () => emit('page:' + 'freeze');",
    ],
    [
      "puts a prefix before the type in a template",
      "import { emit } from './emit.js'; export const pause = (prefix) => emit(`${prefix}freeze`);",
      "import { emit } from './emit.js'; export const pause = (id) => emit(`page:${id}freeze`);",
    ],
    [
      "puts a suffix after the type",
      "import { emit } from './emit.js'; export const pause = (suffix) => emit('freeze' + suffix);",
      "import { emit } from './emit.js'; export const pause = () => emit('freeze' + ':page');",
    ],
    [
      "puts a constant with the type into a longer string",
      "const type = 'freeze'; export const pause = (prefix) => emit(prefix + type);",
      "const type = 'frozen'; export const pause = (prefix) => emit(prefix + type);",
    ],
    [
      "writes a letter of the type as an escape",
      "document.dispatchEvent(new Event('fr\\u0065eze'));",
      "document.dispatchEvent(new Event('fr\\u006fzen'));",
    ],
    ["exports the type", "export const type = 'freeze';", "export const type = 'frozen';"],
    [
      "keeps the type in an object",
      "const types = { hide: 'freeze' }; document.dispatchEvent(new Event(types.hide));",
      "const titles = { 'freeze': 'Page paused' }; document.title = titles['freeze']; document.dispatchEvent(new Event('frozen'));",
    ],
    [
      "sends events of a type that it does not show",
      "export const emit = (type) => document.dispatchEvent(new Event(type));",
      "export const emit = (type) => document.append(new Text(type));",
    ],
    [
      "makes events of a type that it does not show",
      "export const make = (name) => new CustomEvent('fr' + name);",
      "export const isOwn = (event) => event instanceof CustomEvent;",
    ],
    [
      "gives a constructor of events to another file",
      "import { build } from './build.js'; export const make = () => build(CustomEvent);",
      "export const isBubbling = (event) => event.eventPhase === Event.BUBBLING_PHASE;",
    ],
    [
      "makes events for another file with a type that it does not show",
      "import { send } from './send.js'; export const pause = (name) => send(new MouseEvent('fr' + name));",
      "import { send } from './send.js'; send(new MouseEvent('frozen'));",
    ],
    [
      "extends another event class of the platform",
      "class Pause extends UIEvent {} export const pause = (name) => send(new Pause(name));",
      "class Pause extends UserNote {} export const pause = (name) => send(new Pause(name));",
    ],
    [
      "takes one of several constructors",
      "const Pause = window.PointerEvent ?? window.MouseEvent; send(new Pause(name));",
      "const hasPointer = !!window.PointerEvent; if (window.MouseEvent) send(hasPointer);",
    ],
    [
      "makes a copy of an event",
      "export const again = (event) => send(new event.constructor(event.type, event));",
      "export const again = (event) => send(new event.constructor({ name: event.constructor.name }));",
    ],
    [
      "makes an event with `Reflect.construct`",
      "send(Reflect.construct(MouseEvent, [name]));",
      "if (event instanceof MouseEvent) send(event);",
    ],
    [
      "names an event for another file with a type that it does not show",
      "export const name = (event, suffix) => { event.initEvent('fr' + suffix, true, true); };",
      "export const name = (event) => { event.initEvent('frozen', true, true); };",
    ],
    [
      "names a mouse event with a type that it does not show",
      "export const name = (event, type) => { event.initMouseEvent(type, true, true); };",
      "export const name = (event) => { event.initMouseEvent('frozen', true, true); };",
    ],
    [
      "sends an event that it does not show",
      "export const forward = (event) => document.dispatchEvent(event);",
      "export const wrap = (event) => ({ dispatchEvent: event });",
    ],
    [
      "sends an event with a borrowed method",
      "EventTarget.prototype.dispatchEvent.call(document, event);",
      "if (typeof document.dispatchEvent === 'function') start(document);",
    ],
  ])("ignores a listener if the file %s", async (_name, own, other) => {
    for (const use of uses) {
      expect(await lintWithoutTypes(pageLifecycle, freezeEvent, `${own} ${use}`)).toEqual([]);
      expect(await lintWithoutTypes(pageLifecycle, freezeEvent, `${other} ${use}`)).toEqual([
        pageLifecycle,
      ]);
    }
  });

  it.each([
    [[], "<Trigger event='freeze' />"],
    [[pageLifecycle], "<Trigger event='frozen'>freeze</Trigger>"],
  ])("reports %j for a listener beside the element %s", async (expected, element) => {
    const code = `export const trigger = () => ${element}; ${uses[0]}`;
    expect(await lintWithoutTypes(pageLifecycle, freezeEvent, code, { jsx: true })).toEqual(
      expected,
    );
  });

  it.each([
    "document.removeEventListener('freeze', run);",
    "document.dispatchEvent; if ('dispatchEvent' in document) start();",
    "document.addEventListener('resume', ({ type }) => { if (type === 'freeze') run(); });",
    "document.addEventListener('resume', ({ type }) => { switch (type) { case 'freeze': run(); } });",
    "const type = 'freeze'; document.addEventListener(type, run); document.removeEventListener(type, run);",
    "if ('page:' + type === 'page:' + 'freeze') run();",
    "if (window.CustomEvent && !window.Event) start();",
  ])("reports a listener beside code that only waits for the event: %s", async (code) => {
    const features = await lintWithoutTypes(
      pageLifecycle,
      freezeEvent,
      `document.addEventListener('freeze', run); ${code}`,
    );
    expect(new Set(features)).toEqual(new Set([pageLifecycle]));
  });

  it.each([
    [
      "assigns the method",
      "document.body.addEventListener = wrap;",
      "document.body.listen = document.body.addEventListener;",
    ],
    [
      "assigns the method of a prototype",
      "EventTarget.prototype.addEventListener = wrap;",
      "const { addEventListener } = EventTarget.prototype;",
    ],
    [
      "defines the method by its name",
      "Object.defineProperty(document.body, 'addEventListener', { value: wrap });",
      "if ('addEventListener' in document) start();",
    ],
    [
      "assigns the method with a constant key",
      "const key = 'addEventListener'; document.body[key] = wrap;",
      "const key = 'addEventListener'; document.body[key]('click', wrap);",
    ],
    [
      "copies the method from an object",
      "Object.assign(document.body, { addEventListener: wrap });",
      "Object.assign(document.body, { listen: wrap });",
    ],
    [
      "joins the name of the method",
      "for (const verb of ['add', 'remove']) document.body[verb + 'EventListener'] = wrap;",
      "for (const state of ['hide', 'show']) document.body['on' + state] = wrap;",
    ],
    [
      "gives the joined name of the method to a function",
      "const patch = (target, name) => { target[name] = wrap(target); }; patch(document, 'add' + 'EventListener');",
      "const count = (seen, name) => { seen[name] = 1; }; count({}, 'add' + 'Event');",
    ],
    [
      "names the method with a template",
      "for (const verb of ['add', 'remove']) wrap(document, `${verb}EventListener`);",
      "for (const verb of ['add', 'remove']) document[`${verb}EventListener`]('click', wrap);",
    ],
    [
      "sets members that it does not show",
      "for (const key in mixin) document.body[key] = mixin[key];",
      "for (const key in mixin) document.body.style[key] = mixin[key];",
    ],
    [
      "sets members of an object that it does not show",
      "export const extend = (target, mixin) => { for (const key in mixin) target[key] = mixin[key]; };",
      "export const copy = (mixin) => { const made = {}; for (const key in mixin) made[key] = mixin[key]; };",
    ],
    [
      "sets a member by a changing key",
      "let key = 0; key = name; document.body[key] = wrap(key);",
      "for (let i = 0; i < pages.length; i++) pages[i] = wrap(i);",
    ],
    [
      "sets a member of a new object that gets its members elsewhere",
      "const made = clone(document.body); made[name] = wrap;",
      "const made = Object.create(null); made[name] = wrap;",
    ],
    [
      "gives a member that it does not show a function",
      "export const set = (target, name) => { target[name] ??= wrap; };",
      "export const count = (seen, name) => { seen[name]++; seen[name] += step; seen[name] = 1; };",
    ],
    [
      "sets a member with `Reflect.set`",
      "Reflect.set(document.body, name, wrap);",
      "cache.set(document.body, name, wrap);",
    ],
    [
      "defines a member that it does not show",
      "Reflect.defineProperty(document.body, name, { value: wrap });",
      "Reflect.defineProperty(document.body, 'on' + name, { value: wrap });",
    ],
    [
      "copies members that it does not show",
      "const { assign } = Object; assign(document.body, { id: 'page', ...mixin });",
      "const { assign } = Object; assign(document.body, { id: 'page', [Symbol.iterator]: wrap }); assign({}, mixin);",
    ],
    [
      "copies the members of a list of objects",
      "Object.assign(document.body, ...mixins);",
      "Object.assign({}, ...mixins);",
    ],
    [
      "copies members with a function that a variable or a pattern holds",
      "var { assign } = Object; assign(document.body, mixin);",
      "var { assign } = lodash; assign(document.body, mixin);",
    ],
    [
      "copies members with a pattern in a parameter",
      "const extend = (target, { assign } = Object) => assign(target, mixin);",
      "const extend = (target, { assign } = lodash) => assign(target, mixin);",
    ],
    [
      "copies members with `Object` behind another name",
      "var $Object = Object; $Object.assign(document.body, mixin);",
      "var $Object = lodash; $Object.assign(document.body, mixin); value instanceof Object;",
    ],
    [
      "passes `Object` on",
      "((O) => O.assign(document.body, mixin))(Object);",
      "((O) => O.assign(document.body, mixin))(lodash); Object.keys(mixin);",
    ],
    [
      "passes on a function that copies members",
      "mixins.reduce(Object.assign, document.body);",
      "mixins.reduce(Array.of, document.body);",
    ],
    [
      "gives an object another prototype",
      "Object.setPrototypeOf(document.body, stub);",
      "Object.setPrototypeOf(document.body, { id: 'page' });",
    ],
    [
      "answers for an object with a proxy",
      "const body = new Proxy(document.body, { get: () => wrap });",
      "const options = new Proxy({}, { set: () => false }); app.start(new app.Proxy(options));",
    ],
    [
      "takes `Proxy` out of the window",
      "let { Proxy: Mirror } = window; new Mirror(document.body, traps);",
      "let { Proxy: Mirror } = app; new Mirror(document.body, traps);",
    ],
    [
      "makes a proxy that it can revoke",
      "const { proxy, revoke } = Proxy.revocable(document.body, traps);",
      "if (window.Proxy) start(document.body);",
    ],
  ])("ignores a listener if the file %s", async (_name, own, other) => {
    const [listener] = uses;
    expect(await lintWithoutTypes(pageLifecycle, freezeEvent, `${own} ${listener}`)).toEqual([]);
    expect(await lintWithoutTypes(pageLifecycle, freezeEvent, `${other} ${listener}`)).toEqual([
      pageLifecycle,
    ]);
  });

  it("ignores a listener on an object that gets another prototype through `__proto__`", async () => {
    const code = `document.body.__proto__ = stub; ${uses[0]}`;
    const features = await lintWithoutTypes(pageLifecycle, freezeEvent, code);
    expect(features).not.toContain(pageLifecycle);
  });

  it.each([
    [[], "Object.defineProperty(document, 'onfreeze', { writable: true });"],
    [[], "Object.defineProperties(document, descriptors);"],
    [[], "Object.setPrototypeOf(document, stub);"],
    [[], "const page = new Proxy(document, { set: () => true });"],
    // These run the setter of the platform.
    [[pageLifecycle], "Object.assign(document, handlers);"],
    [[pageLifecycle], "for (const name in handlers) document['on' + name] = handlers[name];"],
    [[pageLifecycle, pageLifecycle], "document.onfreeze = null;"],
  ])("reports %j for a handler property beside: %s", async (expected, code) => {
    const [, handler] = uses;
    expect(await lintWithoutTypes(pageLifecycle, freezeEvent, `${code} ${handler}`)).toEqual(
      expected,
    );
  });

  it.each([
    [[], "function addEventListener() {} var onfreeze;"],
    [[pageLifecycle, pageLifecycle], "function listen() {} let addEventListener, onfreeze;"],
  ])("reports %j in a script with: %s", async (expected, code) => {
    const source = [code, ...uses].join(" ");
    const features = await lintWithoutTypes(pageLifecycle, freezeEvent, source, {
      sourceType: "script",
    });
    expect(features).toEqual(expected);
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
        plugins: { "baseline-js": plugin },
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

  it.each(["auto", "off"] as const)(
    "follows an alias of the window's method with useTypes %s",
    async (useTypes) => {
      const only = ["postmessage", "hashchange"];
      const fixture = await createTypedFixture(
        `const { addEventListener } = window;
addEventListener("hashchange", () => {});
const { addEventListener: on } = window;
on("message", () => {});
const listen = self.addEventListener;
listen("hashchange", () => {});
listen("message", () => {});
const { addEventListener: onBus } = window.bus;
onBus("hashchange", () => {});`,
        { sample: "sample.js" },
      );
      try {
        const messages = await lintTypedFixture(fixture, {
          available: NO_BASELINE,
          includeWebApis: { preset: "auto", only, useTypes },
        });
        expect(linesReporting(only, messages)).toEqual([
          [2, "hashchange"],
          [4, "postmessage"],
          [6, "hashchange"],
        ]);
      } finally {
        await fs.rm(fixture.root, { recursive: true, force: true });
      }
    },
  );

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
    "Document.prototype.createWidget = create; document.createElement('button', { is: 'fancy-button' });",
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
    "Document.prototype.createElement = create; document.createElement('button', { is: 'fancy-button' });",
    "CustomElementRegistry.prototype.define = define; customElements.define('fancy-button', FancyButton, { extends: 'button' });",
  ])("ignores %s", async (code) => {
    expect(await lintWithoutTypes(featureId, compatKey, code)).toEqual([]);
  });
});
