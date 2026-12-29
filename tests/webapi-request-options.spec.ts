import { describe, expect, it } from "vitest";
import type { CommonRuleOptions } from "../src/config";
import { lintWithBaseline } from "./helpers";
import {
  compatReportedUnder,
  compatYearPolicyMessage,
  reportingPolicyForCompat,
} from "./utils/policy";
import { lintTypedSource } from "./utils/typed-fixture";

const includeWebApis = {
  preset: "safe",
  only: ["fetch", "fetch-priority"],
} satisfies CommonRuleOptions["includeWebApis"];
const fetchKey = "api.fetch.options_parameter";
const requestKey = "api.Request.Request.options_parameter";
const priority = 'priority: "high" | "low" | "auto"';
const referrers = [
  "",
  "no-referrer",
  "no-referrer-when-downgrade",
  "same-origin",
  "origin",
  "strict-origin",
  "origin-when-cross-origin",
  "strict-origin-when-cross-origin",
  "unsafe-url",
];
const referrerPolicy = `referrerPolicy: ${referrers.map((value) => JSON.stringify(value)).join(" | ")}`;
const cases = [
  ["fetch", `${fetchKey}.referrerPolicy`, "fetch", 'referrerPolicy: "origin"', referrerPolicy],
  ["fetch", `${fetchKey}.keepalive`, "fetch", "keepalive: true", "keepalive: ..."],
  ["fetch", `${requestKey}.keepalive`, "new Request", "keepalive: false", "keepalive: ..."],
  ["fetch-priority", `${fetchKey}.priority`, "fetch", 'priority: "low"', priority],
  ["fetch-priority", `${requestKey}.priority`, "new Request", 'priority: "high"', priority],
] as const;
const available = Math.min(...cases.map(([id, key]) => reportingPolicyForCompat(id, key)));

function lint(code: string, overrides: CommonRuleOptions = {}) {
  return lintWithBaseline(
    code,
    available,
    { sourceType: "module" },
    { includeWebApis, ...overrides },
  );
}

async function fetchReports(code: string, key = "api.fetch") {
  const available = reportingPolicyForCompat("fetch", key);
  return (await lint(code, { available })).filter((message) =>
    /Feature ID: fetch(?:-priority)?\.$/.test(message),
  );
}

describe("RequestInit options", () => {
  it.each([
    ["fetch", "fetch"],
    ["Request", "new Request"],
  ])("checks the position of RequestInit after binding %s", async (name, call) => {
    const use = `${call}('/', { priority: 'high' });`;
    const bind = `window.${name} = ${name}.bind`;
    const report = await lint(use);
    expect(report).toHaveLength(1);
    expect(await lint(`${bind}(window); ${use}`)).toEqual(report);
    expect(await lint(`${bind}(window, '/fixed', {}); ${use}`)).toEqual([]);
  });

  it.each([
    ["window['fet' + 'ch'] = shim;", "fetch", "api.fetch"],
    ["const start = 'fe'; Reflect.set(window, start + 't' + 'ch', shim);", "fetch", "api.fetch"],
    ["const start = 'f' + 'e'; window[start + 'tch'] = shim;", "fetch", "api.fetch"],
    [
      `const start = 'fe'; const alias = start; window[\`\${alias}tch\`] = shim;`,
      "fetch",
      "api.fetch",
    ],
    [
      "const start = 'fe'; function mockFetch() { window[start + 'tch'] = shim; } mockFetch();",
      "fetch",
      "api.fetch",
    ],
    [
      "const key = 'fe' + 'tch'; Object.defineProperty(window, key, { value: shim });",
      "fetch",
      "api.fetch",
    ],
    ["Object.assign(window, { ['Re' + 'quest']: Shim });", "new Request", "api.Request.Request"],
    [`const end = 'quest'; window[\`Re\${end}\`] = Shim;`, "new Request", "api.Request.Request"],
    ["window['Re\\u0071uest'] = Shim;", "new Request", "api.Request.Request"],
  ])(
    "checks a computed replacement before reporting the operation or its options in %s",
    async (setup, call, key) => {
      const use = `${call}('/', { priority: 'high' });`;
      const checks = (code: string) => fetchReports(code, key);
      const native = await checks(use);
      expect(native).toHaveLength(2);
      expect(await checks(`${setup} ${use}`)).toEqual([]);
      expect(await checks(`${use} ${setup}`)).toEqual(native);
      expect(await checks(`if (mock) { ${setup} } ${use}`)).toEqual(native);
    },
  );

  it("checks fetch and its options when other code can call back before replacement", async () => {
    const use = "fetch('/', { priority: 'high' });";
    const load = `function load() { ${use} }`;
    const replace = "window['fet' + 'ch'] = shim;";
    const native = await fetchReports(use);
    expect(native).toHaveLength(2);
    for (const give of [
      "consume(load);",
      "window.consume(load);",
      "app.consume({ run: load });",
      "consume([load]);",
      "new Subscriber(load);",
      "consume(load.bind(null));",
      "function setTimeout(run) { run(); } setTimeout(load);",
    ]) {
      expect(await fetchReports(`${load} ${give} ${replace}`), give).toEqual(native);
      expect(await fetchReports(`${load} ${replace} ${give}`), give).toEqual([]);
    }

    for (const defer of [
      "setTimeout(load);",
      "addEventListener('click', load);",
      "const later = window.setTimeout; later(load);",
      "queueMicrotask(load);",
      "requestAnimationFrame(load);",
      "new MutationObserver(load);",
      "Promise.resolve().then(load);",
    ])
      expect(await fetchReports(`${load} ${defer} ${replace}`), defer).toEqual([]);
    expect(await fetchReports(`${load} consume(load); window.fetch = shim;`)).toEqual(native);
    expect(await fetchReports(`function load(fetch) { ${use} } consume(load); ${replace}`)).toEqual(
      [],
    );
  });

  it("keeps the native check when a key changes or its definition is recursive", async () => {
    const use = "fetch('/', { priority: 'high' });";
    const native = await lint(use);
    expect(native).toHaveLength(1);
    expect(await lint(`let part = 'fe'; part = 'ma'; window[part + 'tch'] = shim; ${use}`)).toEqual(
      native,
    );
    expect(await lint(`function unused() { const key = key + 'ch'; } ${use}`)).toEqual(native);
  });

  it.each(cases)("checks %s by the exact status of %s", async (id, key, call, property, label) => {
    const code = `${call}("/", { ${property} });`;
    const target = reportingPolicyForCompat(id, key);
    const report = compatYearPolicyMessage(id, key, target, `${call}(..., { ${label} })`);
    expect(await lint(code, { available: target })).toEqual([report]);
    const next = target + 1;
    expect(await lint(code, { available: next })).toHaveLength(
      compatReportedUnder(id, key, next) ? 1 : 0,
    );
    expect(await lint(code, { ignoreFeatures: [key] })).toEqual([]);
    expect(await lint(code, { ignoreFeatures: [id] })).toEqual([]);
    expect(await lint(code, { ignoreNodeTypes: ["Identifier"] })).toEqual([]);
    expect(await lint(code, { includeWebApis: false })).toEqual([]);
  });

  it("tracks an enumerable operation restored from a copy of the global object", async () => {
    const use = "fetch('/', { priority: 'high' });";
    const check = (setup: string) => fetchReports(`${setup} ${use}`);
    const native = await check("");
    expect(native).toHaveLength(2);
    for (const setup of [
      "const saved = { ...window }; window.fetch = saved.fetch;",
      "const saved = Object.assign({}, self); window.fetch = saved.fetch;",
      "const saved = { ...globalThis }; window.fetch = shim; Object.assign(window, { fetch: saved.fetch });",
      "const { fetch: saved } = { ...window }; window.fetch = saved;",
      "const original = window.fetch; window.fetch = shim; Object.assign(window, { [key]: original });",
      "const original = window.fetch; window.fetch = shim; const map = {}; map[key] = original; Object.assign(window, map);",
      "const { Request: ignored, ...saved } = window; window.fetch = shim; Object.assign(window, { fetch: saved.fetch });",
      "const { fetch: ignored, ...saved } = { fetch: shim }; Object.assign(window, saved);",
      "const { [key]: ignored, ...saved } = { fetch: shim }; Object.assign(window, saved);",
      "const original = window.fetch; window.fetch = shim; const saved = {}; Reflect.defineProperty(saved, key, { value: original, enumerable: true }); Object.assign(window, saved);",
      "const original = window.fetch; window.fetch = shim; const saved = { fetch: shim }; Object.defineProperty(saved, key, { value: original }); Object.assign(window, saved);",
    ])
      expect(await check(setup), setup).toEqual(native);
    for (const setup of [
      "window.fetch = shim; const saved = { ...window }; window.fetch = saved.fetch;",
      "delete window.fetch; window.fetch = { ...window }.fetch;",
      "Object.defineProperty(window, 'fetch', { enumerable: false }); window.fetch = { ...window }.fetch;",
      "const saved = { ...window, fetch: shim }; window.fetch = saved.fetch;",
      "const original = window.fetch; window.fetch = shim; Object.assign(window, { [key]: original, fetch: shim });",
      "const original = window.fetch; window.fetch = shim; Object.assign(window, { other: original });",
      "const { fetch: ignored, ...saved } = window; window.fetch = shim; Object.assign(window, saved);",
      "const { ['fetch']: ignored, ...saved } = window; window.fetch = shim; Object.assign(window, saved);",
      "const saved = { ...Object.create(window) }; window.fetch = shim; Object.assign(window, saved);",
      "const original = window.fetch; window.fetch = shim; const saved = {}; Reflect.defineProperty(saved, key, { value: original }); Object.assign(window, saved);",
      "const original = window.fetch; window.fetch = shim; const saved = {}; Object.defineProperty(saved, 'fetch', { value: shim, writable: true }); saved[key] = original; Object.assign(window, saved);",
      "const original = window.fetch; window.fetch = shim; const saved = { fetch: shim }; Object.defineProperty(saved, key, { value: original, enumerable: false }); Object.assign(window, saved);",
    ])
      expect(await check(setup), setup).toEqual([]);
    // An interface constructor is non-enumerable.
    expect(
      await fetchReports(
        "window.Request = { ...window }.Request; new Request('/', { priority: 'high' });",
        "api.Request.Request",
      ),
    ).toEqual([]);
  });

  it("looks up the descriptor on the Reflect.set target and writes to its receiver", async () => {
    const check = (setup: string) => fetchReports(`${setup} fetch('/', { priority: 'high' });`);
    const native = await check("");
    expect(native).toHaveLength(2);
    for (const setup of [
      "Reflect.set(window, 'fet' + 'ch', mock, {});",
      "Reflect.set({ fetch: mock }, 'fe' + 'tch', mock, {});",
      "Reflect.set({ get fetch() { return mock; } }, 'fe' + 'tch', mock, window);",
      "Reflect.set({ fetch: mock }, maybe ? 'fetch' : 'other', mock, window);",
      "Reflect.set(window, 'fetch', mock, undefined);",
      "Reflect.set(window, 'fetch', mock, receiver);",
      "Reflect.set(window, 'fetch', mock, maybe ? window : {});",
      "Reflect.set(Object.create(Object.freeze({ fetch: mock })), 'fetch', mock, window);",
      "Object.freeze(window); Reflect.set({}, 'fetch', mock, window);",
      "Object.defineProperty(window, 'fetch', { writable: false }); Reflect.set({}, 'fetch', mock, window);",
      "const p = new Proxy(window, { set: Reflect.set }); Reflect.set(p, 'fetch', mock, {});",
      "const p = new Proxy({}, { set() { return true; } }); Reflect.set(Object.create(p), 'fetch', mock, window);",
      "const p = new Proxy({}, { set() { return true; } }); Reflect.set(new Proxy(p, { get: Reflect.get }), 'fetch', mock, window);",
      "const h = {}; const p = new Proxy(window, h); h.defineProperty = () => false; Reflect.set({}, 'fetch', mock, p);",
      "const p = new Proxy(window, { get() { this.defineProperty = () => false; } }); p.x; Reflect.set({}, 'fetch', mock, p);",
      "Object.prototype.set = () => true; const p = new Proxy({}, {}); Reflect.set(p, 'fetch', mock, window);",
      "const h = Object.create({ defineProperty() { return false; } }); Reflect.set({}, 'fetch', mock, new Proxy(window, h));",
      "const h = {}; const p = new Proxy({}, h); h.set = () => true; Reflect.set(p, 'fetch', mock, window);",
    ])
      expect(await check(setup), setup).toEqual(native);
    for (const setup of [
      "Reflect.set(window, 'fetch', mock, window);",
      "Reflect.set({}, 'fet' + 'ch', mock, window);",
      "Reflect.set({ fetch: mock }, 'fe' + 'tch', mock, window);",
      "Reflect.set({ value: mock, writable: false }, 'fe' + 'tch', mock, window);",
      "Reflect.set({ set fetch(v) { this.fetch = v; } }, 'fe' + 'tch', mock, window);",
      "const p = Object.create({ set fetch(v) { this.fetch = v; } }); Reflect.set(p, 'fetch', mock, window);",
      "const p = new Proxy({}, { set: Reflect.set }); Reflect.set(p, 'fetch', mock, window);",
      "const p = new Proxy({}, { set: Reflect.set }); Reflect.set(Object.create(p), 'fetch', mock, window);",
      "const h = Object.freeze({ get: Reflect.get }); Reflect.set({}, 'fetch', mock, new Proxy(window, h));",
      "const h = {}; const p = new Proxy(window, h); Reflect.set(p, 'fetch', mock);",
      "const p = new Proxy(window, { set() { return true; } }); Reflect.set({}, 'fetch', mock, p);",
    ])
      expect(await check(setup), setup).toEqual([]);
  });

  it("distinguishes omitted descriptor fields from explicit undefined values", async () => {
    const check = (setup: string) =>
      fetchReports(
        `const d = {}; ${setup} Object.defineProperty(window, 'fetch', d); fetch('/', { priority: 'high' });`,
      );
    const native = await check("");
    expect(native).toHaveLength(2);
    for (const update of [
      "if (maybe) d.value = mock;",
      "if (maybe) d.get = () => mock;",
      "if (maybe) d.set = mock;",
      "d.value = mock; if (maybe) delete d.value;",
    ])
      expect(await check(update), update).toEqual(native);
    for (const update of [
      "d.value = undefined;",
      "d.get = undefined;",
      "if (maybe) d.value = mock; else d.value = other;",
    ])
      expect(await check(update), update).toEqual([]);
  });

  it("keeps both outcomes when a property descriptor flag can vary", async () => {
    const check = (setup: string) => fetchReports(`${setup} fetch('/', { priority: 'high' });`);
    const native = await check("");
    expect(native).toHaveLength(2);
    for (const [writable, expected] of [
      ["maybe", native],
      ["maybe ? true : false", native],
      ["false", native],
      ["0", native],
      ["null", native],
      ["''", native],
      ["true", []],
      ["'false'", []],
      ["maybe ? 1 : {}", []],
    ] as const) {
      for (const setup of [
        `const t = {}; Object.defineProperty(t, 'fetch', { value: mock, writable: ${writable} }); Reflect.set(t, 'fetch', mock, window);`,
        `Reflect.defineProperty(window, 'fetch', { writable: ${writable} }); Reflect.set({}, 'fetch', mock, window);`,
      ])
        expect(await check(setup), setup).toEqual(expected);
    }
    for (const setup of [
      "const t = {}; Object.defineProperty(t, 'fetch', { value: mock }); Reflect.set(t, 'fetch', mock, window);",
      "Object.defineProperties(window, { fetch: { writable: maybe } }); Reflect.set({}, 'fetch', mock, window);",
      "const original = window.fetch; window.fetch = mock; Object.defineProperty(window, 'fetch', { writable: maybe }); Reflect.set({}, 'fetch', original, window);",
      "Object.defineProperty(window, 'fetch', { configurable: maybe }); Reflect.deleteProperty(window, 'fetch');",
      "const t = {}; Object.defineProperty(t, 'fetch', { value: mock, enumerable: maybe }); Object.assign(window, t);",
    ])
      expect(await check(setup), setup).toEqual(native);
    for (const setup of [
      "Object.defineProperty(window, 'fetch', { enumerable: maybe }); Reflect.set({}, 'fetch', mock, window);",
      "const d = {}; if (maybe) d.writable = true; Object.defineProperty(window, 'fetch', d); Reflect.set({}, 'fetch', mock, window);",
      "Object.defineProperty(window, 'fetch', { get enumerable() { this.value = mock; return maybe; } });",
      "Object.defineProperties(window, { fetch: { value: mock, writable: maybe, configurable: flag, enumerable: other } });",
    ])
      expect(await check(setup), setup).toEqual([]);
  });

  it("keeps one report for the underlying API if the target already excludes it", async () => {
    for (const [call, key, subject] of [
      ["fetch", "api.fetch", "'fetch'"],
      ["window.fetch", "api.fetch", "'fetch'"],
      ["new Request", "api.Request.Request", "'Request'"],
    ]) {
      const target = reportingPolicyForCompat("fetch", key);
      const report = compatYearPolicyMessage("fetch", key, target, subject);
      for (const args of ['"/"', '"/", { keepalive: true }']) {
        expect(await lint(`${call}(${args});`, { available: target })).toEqual([report]);
      }
      expect(await lint(`${call}("/");`)).toEqual([]);
    }
  });

  it("reports each feature once and keeps the other options after a key is ignored", async () => {
    const code =
      'fetch("/", { priority: "auto", keepalive: true, referrerPolicy: "same-origin" });';
    const messages = await lint(code);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toContain(`${fetchKey}.referrerPolicy.`);
    expect(messages[1]).toContain("Feature ID: fetch-priority.");
    const result = await lint(code, {
      ignoreFeatures: [`${fetchKey}.referrerPolicy`, "fetch-priority"],
    });
    expect(result).toHaveLength(1);
    expect(result[0]).toContain(`${fetchKey}.keepalive.`);
  });

  it("follows native globals and aliases and checks only the final value", async () => {
    const calls = [
      'const { fetch: load } = self; load("/", { priority: "auto" });',
      'const send = window.fetch; window.fetch = mock; send("/", { priority: "low" });',
      'globalThis["fetch"]?.("/", { ...init, ["priority"]: "high" });',
      'fetch(...["/", { priority: undefined, priority: "high" }]);',
      'const { Request: Local } = window; new Local("/", { priority: "high" });',
      'new self.Request("/", { [key]: undefined, priority: "low" });',
      'new globalThis["Request"](...["/", { priority: "auto" }]);',
      'const key = "priority", level = "high"; fetch("/", { [key]: level });',
      'const other = "method"; new Request("/", { priority: "high", ...{[other]: "GET"} });',
      'const priority = `low`; fetch("/", { priority });',
    ];
    for (const code of calls) {
      const messages = await lint(code);
      expect(messages, code).toHaveLength(1);
      expect(messages[0]).toContain("Feature ID: fetch-priority.");
    }
    const requests = referrers.map(
      (value) => `fetch("/", { referrerPolicy: ${JSON.stringify(value)} });`,
    );
    expect(await lint(requests.join("\n"))).toHaveLength(referrers.length);
  });

  it("skips lookalikes, replaced globals and ambiguous values", async () => {
    for (const code of [
      'function local(fetch, Request) { fetch("/", { priority: "high" }); new Request("/", { keepalive: true }); }',
      'const self = other; self.fetch("/", { keepalive: true });',
      'const { fetch: load } = client; load("/", { priority: "high" });',
      'const window = api; new window.Request("/", { priority: "high" });',
      'window.fetch = mock; fetch("/", { keepalive: true });',
      'Object.assign(globalThis, { fetch: mock }); self.fetch("/", { referrerPolicy: "origin" });',
      'globalThis.Request = Fake; new Request("/", { priority: "high" });',
      'new Request("/", { referrerPolicy: "origin" });',
      'fetch("/", { referrerPolicy: "not-a-policy" });',
      'fetch("/", { priority: "high", ...overrides });',
      'fetch("/", { keepalive: true, ["keepalive"]: void 0 });',
      'fetch("/", { get priority() { return "high"; } });',
      "fetch(...unknown, { keepalive: true });",
      'fetch({ priority: "high" });',
      'new Request("/", { priority: "high", [key]: other });',
      'new Request("/", { priority: "urgent", keepalive: undefined });',
      'new Request("/", { keepalive: true, ...init });',
      'new Request("/", { priority: unknown, keepalive: dynamic });',
      'let level = "high"; fetch("/", { priority: level });',
      'const level = "high"; function load(level) { fetch("/", { priority: level }); }',
      'const key = "priority"; new Request("/", { priority: "low", [key]: "urgent" });',
      'const key = "priority"; function load() { fetch("/", { [key]: "high" }); }',
      'fetch("/", { priority: later }); const later = "high";',
      'const init = { priority: "low" }; edit(init); fetch("/", init);',
    ])
      expect(await lint(code), code).toEqual([]);
  });

  it("reports the called names in typed code and respects local implementations", async () => {
    const messages = await lintTypedSource(
      [
        'const options: RequestInit = { priority: "low" };',
        "const load = window.fetch;",
        'load("/", options);',
        'new self.Request("/", { keepalive: true });',
        "function local(fetch: typeof window.fetch, Request: typeof window.Request) {",
        '  fetch("/", { priority: "high" });',
        '  new Request("/", { keepalive: false });',
        "}",
        'const key = "keepalive" as const, disabled = false as const;',
        'fetch("/", { [key!]: disabled });',
        'declare const level: "high";',
        'fetch("/", { priority: level });',
        'const kind = "urgent" as "high"; new Request("/", { priority: kind });',
      ].join("\n"),
      { available, includeWebApis: { preset: "auto", only: includeWebApis.only } },
    );
    expect(
      messages.map(({ line, column, endColumn, message }) => [
        line,
        column,
        endColumn,
        message.split("Feature ID: ")[1],
      ]),
    ).toEqual([
      [3, 1, 5, "fetch-priority."],
      [4, 10, 17, "fetch."],
      [10, 1, 6, "fetch."],
    ]);
  });
});
