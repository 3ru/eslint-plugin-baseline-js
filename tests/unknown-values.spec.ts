import { describe, it } from "vitest";
import { expectNativeCalls, expectNativeCallsInScript } from "./utils/native-calls";

const el = 'const el: Element = document.createElement("div");';
const own = 'el.getHTML = () => "mine";';

describe("an operation that gets a name or a source which only a run can tell", () => {
  it.each([
    'declare const key: "getHTML" | "id"; Reflect.set(el, key, saved);',
    "declare const all: PropertyDescriptorMap; Object.defineProperties(el, all);",
    "declare const some: any; Object.assign(el, some);",
    "declare const some: Partial<Element>; Object.assign(el, some);",
    "declare const all: Partial<Element>[]; Object.assign(el, ...all);",
    'declare const flag: boolean; Object.defineProperty(el, "getHTML", Object.getOwnPropertyDescriptor(flag ? { getHTML: 1 } : { getHTML: saved }, "getHTML")!);',
  ])("may give the native method back: %s", async (change) => {
    await expectNativeCalls(`${el}
const saved: any = Element.prototype.getHTML; // native
${own}
el.getHTML();
${change}
el.getHTML(); // native`);
  });

  it("leaves the native method out of an unknown list whose type has no such member", async () => {
    await expectNativeCalls(`${el}
declare const all: { title: string }[];
${own}
Object.assign(el, ...all);
el.getHTML();`);
  });

  it("leaves the native method out of a source that visible code made", async () => {
    await expectNativeCalls(`${el}
const extra = { title: "a", ["la" + "ng"]: "en" };
${own}
Object.assign(el, extra);
el.getHTML();`);
  });
});

it("lets a method that is not visible change its object", async () => {
  await expectNativeCalls(`declare class Card extends HTMLElement { reset(): void; }
const card = new Card();
card.getHTML = () => "mine";
card.remove();
card.getHTML();
card.reset();
card.getHTML(); // native`);
});

describe("a test of an attribute", () => {
  const restore = 'Reflect.deleteProperty(el, "getHTML");';

  it.each([
    'el.id = "main"; if (el.hasAttribute("id")) RESTORE',
    'declare const flag: boolean; if (flag) el.setAttribute("x", "1"); if (el.hasAttribute("x")) RESTORE',
    'declare const flag: boolean; el.toggleAttribute("x", flag); if (el.hasAttribute("x")) RESTORE',
    'declare const name: string; el.setAttribute(name, ""); if (el.hasAttribute("x")) RESTORE',
    'const all = [el, document.body]; for (const it of all) if (it.hasAttribute("x")) RESTORE',
  ])("can succeed: %s", async (test) => {
    await expectNativeCalls(`${el}
${own}
${test.replace("RESTORE", restore)}
el.getHTML(); // native`);
  });

  it("fails on an element that the file made without the attribute", async () => {
    await expectNativeCalls(`${el}
${own}
el.setAttribute("x", "1");
if (el.hasAttribute("y")) ${restore}
if (!el.hasAttribute("x")) ${restore}
el.getHTML();`);
  });

  it("can succeed on an element that comes from elsewhere", async () => {
    await expectNativeCalls(`export function show(el: Element) {
  el.getHTML = () => "mine";
  if (el.hasAttribute("data-native")) ${restore}
  return el.getHTML(); // native
}`);
  });
});

describe("a custom element", () => {
  const classes = `class Plain extends HTMLElement {}
class Tip extends HTMLElement { getHTML() { return "tip"; } }
declare const flag: boolean;`;

  it.each([
    'if (flag) customElements.define("x-tip", Tip);',
    'if (flag) customElements.define("x-tip", Plain); else customElements.define("x-tip", Tip);',
    'if (flag) customElements.define("x-tip", Tip); else customElements.define("x-tip", Plain);',
    'export function register() { customElements.define("x-tip", Tip); }',
  ])("may have the native method: %s", async (define) => {
    await expectNativeCalls(`${classes}
${define}
export const show = () => document.createElement("x-tip").getHTML(); // native`);
  });

  it("may be made for one of two names", async () => {
    await expectNativeCalls(`${classes}
customElements.define("x-tip", Tip);
document.createElement(flag ? "x-tip" : "p").getHTML(); // native
document.createElement("x-tip").getHTML();`);
  });
});

describe("a value that nothing identifies", () => {
  const lines = (last: string) => `const native = Object.groupBy; // native
Object.groupBy = () => ({});
${last}
Object.groupBy([], (value) => value);`;

  it.each([
    'const table = new Map([["f", native]]); for (const [, f] of table) Object.groupBy = f;',
    "Object.groupBy = [native].slice()[0];",
    "Object.groupBy = [].concat(native)[0];",
    "Object.groupBy = new Set([native]).values().next().value;",
    "const give = ((value) => () => value)(native); Object.groupBy = give();",
    "Object.groupBy = identity(native);",
    "Object.groupBy = new Proxy(native, {});",
    'Object.groupBy = new Proxy(native, { get: () => "x" });',
  ])("can be the platform's function that went into it: %s", (store) => {
    expectNativeCallsInScript("array-group", `${lines(store)} // native`);
  });

  it.each([
    "Object.groupBy = vi.fn();",
    "Object.groupBy = [() => ({})].slice()[0];",
    "Object.groupBy = [].concat(() => ({}))[0];",
    "const mine = () => ({}); Object.groupBy = new (class { groupBy = mine })().groupBy;",
    "Object.groupBy = new Proxy(native, { apply: () => ({}) });",
    "function patch(groupBy) { Object.groupBy = groupBy; } patch(() => ({}));",
  ])("is the program's if the platform's function did not go there: %s", (store) => {
    expectNativeCallsInScript("array-group", lines(store));
  });
});

describe("a global that the program replaces", () => {
  it.each([
    "window.URL = class extends window.URL {};",
    "const Native = URL; window.URL = class extends Native { static create() {} };",
    "window.URL = { canParse: URL.canParse }; // native",
    "window.URL = new Proxy(window.URL, {});",
  ])("keeps the native members that it takes over: %s", (replace) => {
    expectNativeCallsInScript("url-canparse", `${replace}\nURL.canParse("x"); // native`);
  });

  it.each([
    "window.URL = class {};",
    "window.URL = class extends URL { static canParse() {} };",
    "window.URL = { canParse: () => true };",
    "window.URL = createURL();",
  ])("has no native member of its own: %s", (replace) => {
    expectNativeCallsInScript("url-canparse", `${replace}\nURL.canParse("x");`);
  });

  it("is the global object itself", () => {
    expectNativeCallsInScript(
      "structured-clone",
      "self.window = self;\nwindow.structuredClone(1); // native",
    );
  });
});
