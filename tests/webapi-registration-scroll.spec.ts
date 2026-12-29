import { describe, expect, it } from "vitest";
import type { CommonRuleOptions } from "../src/config";
import { lintWithBaseline } from "./helpers";
import {
  compatReportedUnder,
  compatYearPolicyMessage,
  reportingPolicyForCompat,
} from "./utils/policy";
import { lintTypedPrograms, lintTypedSource } from "./utils/typed-fixture";

const workers = "js-modules-service-workers";
const workerKey = "api.ServiceWorker.ecmascript_modules";
const scroll = "scroll-into-view-container";
const containerKey = "api.Element.scrollIntoView.options_parameter.container_option";
const options = {
  available: Math.min(
    reportingPolicyForCompat(workers, workerKey),
    reportingPolicyForCompat(scroll, containerKey),
  ),
  includeWebApis: { preset: "auto", only: [workers, scroll] },
} satisfies CommonRuleOptions;

describe("service worker script types", () => {
  const call = `navigator.serviceWorker.register("/sw.js", { type: "module" });`;
  const subject = 'register(..., { type: "module" })';
  const report = compatYearPolicyMessage(workers, workerKey, options.available, subject);
  const lint = (code: string, overrides: CommonRuleOptions = {}) =>
    lintWithBaseline(
      code,
      options.available,
      { sourceType: "module" },
      { ...options, ...overrides },
    );

  it.each([
    call,
    `window.${call}`,
    'self.navigator.serviceWorker?.["register"]("/sw.js", { type: "module" });',
    'const { serviceWorker: sw } = navigator; sw.register("/sw.js", { type: "module" });',
    'const config = { type: "module" }; navigator.serviceWorker.register("/sw.js", config);',
    'navigator.serviceWorker.register(...["/sw.js"], { ...config, type: "module" });',
    `Reflect.set(navigator, "serviceWorker", custom); ${call}`,
    `if (flag) Object.defineProperty(navigator, "serviceWorker", { value: custom }); ${call}`,
    'const sw = navigator.serviceWorker; Object.defineProperty(navigator, "serviceWorker", { value: custom }); sw.register("/sw.js", { type: "module" });',
  ])("reports the option on the platform container in %s", async (code) => {
    expect(await lint(code)).toEqual([report]);
  });

  it.each([
    'navigator.serviceWorker.register("/sw.js");',
    'navigator.serviceWorker.register("/sw.js", { type: "classic" });',
    'navigator.serviceWorker.register("/sw.js", { type: "module", ...config });',
    'navigator.serviceWorker.register("/sw.js", { type: "module", type: "classic" });',
    'navigator.serviceWorker.register({ type: "module" });',
    'app.serviceWorker.register("/sw.js", { type: "module" });',
    `function local(navigator) { ${call} }`,
    `navigator.serviceWorker.register = register; ${call}`,
    `Object.defineProperty(navigator, "serviceWorker", { value: local }); ${call}`,
    `Object.defineProperty(Navigator.prototype, "serviceWorker", { value: local }); ${call}`,
    `Object.defineProperty(window, "navigator", { value: local }); ${call}`,
  ])("leaves non-module, uncertain and replaced registrations alone in %s", async (code) => {
    expect(await lint(code)).toEqual([]);
  });

  it("observes the script type's year and both kinds of ignore", async () => {
    const available = reportingPolicyForCompat(workers, workerKey) + 1;
    expect(await lint(call, { available })).toHaveLength(
      compatReportedUnder(workers, workerKey, available) ? 1 : 0,
    );
    expect(await lint(call, { ignoreFeatures: [workerKey] })).toEqual([]);
    expect(await lint(call, { ignoreFeatures: [workers] })).toEqual([]);
    expect(await lint(call, { ignoreNodeTypes: ["CallExpression"] })).toEqual([]);
    expect(await lint(call, { includeWebApis: false })).toEqual([]);
  });

  it("accepts a typed container and rejects structural copies and overridden methods", async () => {
    const reports = await lintTypedSource(
      [
        'declare const sw: ServiceWorkerContainer, local: Pick<ServiceWorkerContainer, "register">;',
        'sw.register("/sw.js", { type: "module" as const });',
        'local.register("/sw.js", { type: "module" });',
        "sw.register = local.register;",
        'sw.register("/sw.js", { type: "module" });',
      ].join("\n"),
      options,
    );
    expect(reports.map(({ line, message }) => [line, message])).toEqual([[2, report]]);
  });

  it("checks every step in the global path when the reference is captured", async () => {
    const messages = await lintTypedSource(
      [
        "const saved = navigator.serviceWorker;",
        'Object.defineProperty(navigator, "serviceWorker", { value: {} });',
        call,
        'saved.register("/sw.js", { type: "module" });',
      ].join("\n"),
      options,
    );
    expect(messages.map(({ line, message }) => [line, message])).toEqual([[4, report]]);
  });
});

describe("scrollIntoView container", () => {
  const code =
    'item.scrollIntoView({ block: "nearest", container: "nearest" } as ScrollIntoViewOptions);';
  const report = compatYearPolicyMessage(
    scroll,
    containerKey,
    options.available,
    'scrollIntoView({ container: "nearest" | "all" })',
  );

  it("accepts a native method even with a DOM library that lacks the option", async () => {
    const given = "declare const item: Element;";
    const sources = [
      `${given} ${code}`,
      `${given} const opts = { block: "end", container: "all" } as const; item.scrollIntoView(opts);`,
      `${given} item.scrollIntoView(true); item.scrollIntoView({ block: "nearest" });`,
      `${given} item.scrollIntoView({ container: "other" } as ScrollIntoViewOptions);`,
      `${given} declare const opts: ScrollIntoViewOptions; item.scrollIntoView({ container: "nearest", ...opts } as ScrollIntoViewOptions);`,
      `declare const item: Pick<Element, "scrollIntoView">; ${code}`,
      `${given} item.scrollIntoView = () => {}; ${code}`,
    ];
    const seen = await lintTypedPrograms(sources, options);
    expect(seen.map((uses) => uses.map(({ message }) => message))).toEqual([
      [report],
      [report],
      [],
      [],
      [],
      [],
      [],
    ]);
  });

  it("requires type information and honors the compatibility key", async () => {
    const untyped = 'document.body.scrollIntoView({ container: "nearest" });';
    expect(await lintWithBaseline(untyped, options.available, {}, options)).toEqual([]);
    const reports = await lintTypedSource(`declare const item: Element; ${code}`, {
      ...options,
      ignoreFeatures: [containerKey],
    });
    expect(reports).toEqual([]);
  });
});
