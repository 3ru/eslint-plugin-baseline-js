import { rm } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { features } from "web-features";
import type { CommonRuleOptions } from "../src/config";
import { lintWithBaseline } from "./helpers";
import { compatYearPolicyMessage, reportingPolicyForCompat } from "./utils/policy";
import { createTypedFixture, lintTypedFixture, lintTypedPrograms } from "./utils/typed-fixture";

const feature = "scroll-promises";
const data = features[feature];
if (data.kind !== "feature" || !data.compat_features?.length)
  throw new Error(`Missing compatibility keys for ${feature}`);
const available = Math.min(
  ...data.compat_features.map((key) => reportingPolicyForCompat(feature, key)),
);
const options = {
  available,
  includeWebApis: { preset: "auto", only: [feature] },
} satisfies CommonRuleOptions;

function report(method: string) {
  return compatYearPolicyMessage(
    feature,
    `api.${method}.returns_promise`,
    available,
    `The promise returned by ${method}()`,
  );
}

function lint(code: string, overrides: CommonRuleOptions = {}) {
  return lintWithBaseline(code, available, { sourceType: "module" }, { ...options, ...overrides });
}

describe("[scroll-promises] using a scroll result as a promise", () => {
  it.each([
    ["scroll(0, 100).then(done).catch(fail);", "scroll"],
    ['window.scrollTo({ top: 20, behavior: "smooth" }).finally(done);', "scrollTo"],
    ['self["scrollBy"]({ left: 10 })["catch"](fail);', "scrollBy"],
    ["globalThis.scroll?.().then(done);", "scroll"],
    ['const key = "then"; (window.scrollBy()[key])(done);', "scrollBy"],
    ["const { scrollTo: go } = window; go().then(done);", "scrollTo"],
    ["const go = scroll; window.scroll = fn; go().then(done);", "scroll"],
    ["window.scroll().then(done); window.scroll = fn;", "scroll"],
  ])("reports the native call once in %s", async (code, method) => {
    expect(await lint(code)).toEqual([report(`Window.${method}`)]);
  });

  it.each([
    'window.scroll({ behavior: "smooth" });',
    "await window.scrollTo(0, 1);",
    "Promise.resolve(scrollBy()).then(done);",
    "const pending = scroll(); if (pending) pending.then(done);",
    "typeof scroll()?.then;",
    "consume(scroll().then);",
    "scroll()[method](done);",
    "scroll().cancel();",
    "window.scrollIntoView().then(done);",
    "document.body.scrollIntoView().then(done);",
    "function local(scroll) { scroll().then(done); }",
    "function local(window) { window.scroll().then(done); }",
    "const { scrollTo } = app; scrollTo().then(done);",
    "window.scroll = vi.fn(); scroll().then(done);",
    "scrollBy = fn; self.scrollBy().catch(fail);",
    'Object.defineProperty(window, "scrollTo", {value: fn}); window.scrollTo().then(done);',
    'const start = "scr"; window[start + "oll"] = fn; scroll().then(done);',
  ])("requires a native method and a direct promise method call in %s", async (code) => {
    expect(await lint(code)).toEqual([]);
  });

  it("honors the exact key, the feature and the reported node type", async () => {
    const code = "window.scroll().then(done); scrollTo().then(done);";
    expect(await lint(code, { ignoreFeatures: ["api.Window.scroll.returns_promise"] })).toEqual([
      report("Window.scrollTo"),
    ]);
    expect(await lint(code, { ignoreFeatures: [feature] })).toEqual([]);
    expect(await lint(code, { ignoreNodeTypes: ["CallExpression"] })).toEqual([]);
    expect(await lint(code, { includeWebApis: false })).toEqual([]);
  });

  it("checks all seven methods with types, even when lib.dom declares a void result", async () => {
    const code = [
      'const item = document.querySelector("div");',
      "item?.scrollIntoView().then(done);",
      "document.body.scroll(0, 10).catch(fail);",
      'document.documentElement["scrollBy"]().finally(done);',
      "item?.scrollTo().then(done);",
      "window.scroll().then(done);",
      "scrollBy().then(done);",
      "window.parent.scrollTo().then(done);",
      "await item?.scrollIntoView();",
      "item?.scrollBy();",
    ].join("\n");
    const fixture = await createTypedFixture(code, { sample: "sample.js" });
    try {
      const messages = await lintTypedFixture(fixture, options);
      expect(
        messages.map(({ line, column, endColumn, message }) => [line, column, endColumn, message]),
      ).toEqual([
        [2, 1, 23, report("Element.scrollIntoView")],
        [3, 1, 28, report("Element.scroll")],
        [4, 1, 39, report("Element.scrollBy")],
        [5, 1, 17, report("Element.scrollTo")],
        [6, 1, 16, report("Window.scroll")],
        [7, 1, 11, report("Window.scrollBy")],
        [8, 1, 25, report("Window.scrollTo")],
      ]);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects other APIs, custom types, mocks and replaced native methods", async () => {
    const sources = [
      "declare const item: NavigateEvent;",
      "interface Element { scroll(): Promise<void> } declare const item: Element;",
      "declare const item: Pick<Element, 'scroll'>;",
      "declare const item: Element | { scroll(): Promise<void> };",
      "declare const item: any;",
      "const item = { scroll() { return Promise.resolve(); } };",
      "class Panel extends HTMLElement { override scroll() { return Promise.resolve(); } } const item: Element = new Panel();",
      "declare const item: Element; item.scroll = () => Promise.resolve();",
      "declare const item: Element; Element.prototype.scroll = () => Promise.resolve();",
      "declare const item: Window; Object.assign(item, { scroll: () => Promise.resolve() });",
    ].map((setup) => `${setup}\n(item.scroll() as unknown as Promise<void>).then();`);
    sources.push(
      "declare function scroll(): Promise<void>; scroll().then();",
      "declare const window: { scroll(): Promise<void> }; window.scroll().then();",
      "window.scroll = () => Promise.resolve(); (scroll() as unknown as Promise<void>).then();",
    );
    expect((await lintTypedPrograms(sources, options)).flat()).toEqual([]);
  });
});
