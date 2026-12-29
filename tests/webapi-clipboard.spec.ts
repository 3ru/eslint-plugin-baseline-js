import { describe, expect, it } from "vitest";
import type { CommonRuleOptions } from "../src/config";
import { lintWithBaseline } from "./helpers";
import {
  compatReportedUnder,
  compatYearPolicyMessage,
  reportingPolicyForCompat,
} from "./utils/policy";
import { lintTypedPrograms, lintTypedSource } from "./utils/typed-fixture";

const svg = "clipboard-svg";
const custom = "clipboard-custom-format";
const formats = [
  [svg, "api.ClipboardItem.type_image_svg_xml", "image/svg+xml", "image/svg+xml"],
  [custom, "api.ClipboardItem.type_web", "web text/csv", "web <type>/<subtype>"],
] as const;
const only = [svg, custom];
const available = Math.min(...formats.map(([id, key]) => reportingPolicyForCompat(id, key)));

function lint(code: string, options: CommonRuleOptions = {}) {
  return lintWithBaseline(
    code,
    available,
    { sourceType: "module" },
    {
      includeWebApis: { preset: "safe", only },
      includeJsBuiltins: false,
      ...options,
    },
  );
}

describe("ClipboardItem representations", () => {
  it.each(formats)("checks [%s] by the exact status of %s", async (id, key, mime, label) => {
    const code = `new ClipboardItem({ "${mime}": blob });`;
    const target = reportingPolicyForCompat(id, key);
    const subject = `new ClipboardItem({ "${label}": ... })`;
    expect(await lint(code, { available: target })).toEqual([
      compatYearPolicyMessage(id, key, target, subject),
    ]);
    expect(await lint(code, { available: target + 1 })).toHaveLength(
      compatReportedUnder(id, key, target + 1) ? 1 : 0,
    );
    expect(await lint(code, { ignoreFeatures: [key] })).toEqual([]);
    expect(await lint(code, { ignoreFeatures: [id] })).toEqual([]);
    expect(await lint(code, { ignoreNodeTypes: ["Identifier"] })).toEqual([]);
    expect(await lint(code, { includeWebApis: false })).toEqual([]);
  });

  it("keeps each format separate from the constructor and reports it once", async () => {
    const code =
      'new ClipboardItem({ "image/svg+xml": svg, "web image/svg+xml": svg, "web text/csv": csv });';
    const id = "async-clipboard";
    const key = "api.ClipboardItem.ClipboardItem";
    const target = Math.min(available, reportingPolicyForCompat(id, key));
    const options = { available: target, includeWebApis: true };
    const base = compatYearPolicyMessage(id, key, target, "'ClipboardItem'");
    const reports = formats.map(([feature, compat, , label]) =>
      compatYearPolicyMessage(feature, compat, target, `new ClipboardItem({ "${label}": ... })`),
    );
    expect(await lint(code, options)).toEqual([base, ...reports]);
    expect(await lint(code, { ...options, ignoreFeatures: [key] })).toEqual(reports);
    expect(await lint(code, { ...options, ignoreFeatures: [formats[0][1], custom] })).toEqual([
      base,
    ]);
    expect(await lint(code, { ignoreFeatures: ["/^clipboard-/"] })).toEqual([]);
  });

  it("only checks the supports method itself for a support query", async () => {
    const id = "clipboard-supports";
    const key = "api.ClipboardItem.supports_static";
    const target = Math.min(available, reportingPolicyForCompat(id, key));
    const code = 'ClipboardItem.supports("image/svg+xml"); ClipboardItem.supports("web text/csv");';
    const message = compatYearPolicyMessage(id, key, target, "'ClipboardItem.supports'");
    expect(await lint(code, { available: target, includeWebApis: true })).toEqual([
      message,
      message,
    ]);
  });

  it.each([
    ["image/svg+xml", svg],
    ["IMAGE/SVG+XML; charset=utf-8", svg],
    ["\timage/svg+xml \r\n", svg],
    ["web image/svg+xml", custom],
    ["web application/vnd.example+json", custom],
    ["web  text/csv ; charset=utf-8", custom],
    ["web text/x-foo!#$%&'*+.^_`|~", custom],
  ])("recognizes %j by its prefix and MIME essence", async (key, id) => {
    const messages = await lint(`new ClipboardItem({ ${JSON.stringify(key)}: blob });`);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(`Feature ID: ${id}.`);
  });

  it("skips other formats, malformed types and lookalike prefixes", async () => {
    for (const key of [
      "image/png",
      "text/html",
      "image/svg",
      "image/svg+xml2",
      "image/svg+xml/extra",
      "image/svg+xml text/plain",
      "web",
      "web ",
      "web image",
      "web /svg",
      "web text/",
      "web a/b/c",
      "web a /b",
      "web text/ csv",
      "web text/csv?",
      "web text/çsv",
      "web text/csv extra",
      "web web text/csv",
      "web\ttext/csv",
      "web\u00a0text/csv",
      "Web text/csv",
      "WEB text/csv",
      " web text/csv",
      "webtext/csv",
    ]) {
      expect(await lint(`new ClipboardItem({ ${JSON.stringify(key)}: blob });`), key).toEqual([]);
    }
  });

  it("checks explicit keys through aliases and literal spreads even if the data changes", async () => {
    for (const [id, code] of [
      [svg, "const { ClipboardItem: Item } = window; new Item({ [`image/svg+xml`]: data });"],
      [
        custom,
        'const C = self.ClipboardItem; window.ClipboardItem = Mock; new C({ "web text/csv": data });',
      ],
      [svg, 'new globalThis["ClipboardItem"](...[{ ...{ ...{ "image/svg+xml": data } } }]);'],
      [custom, 'new ClipboardItem({ ...unknown, ["web text/csv"]: data, ...overrides });'],
      [svg, 'new ClipboardItem({ "image/svg+xml": first, [key]: second, ...unknown });'],
      [custom, 'const mime = "web text/csv"; new ClipboardItem({ [mime]: data });'],
    ]) {
      const messages = await lint(code);
      expect(messages, code).toHaveLength(1);
      expect(messages[0]).toContain(`Feature ID: ${id}.`);
    }
  });

  it("requires a native constructor and a known format key in the first argument", async () => {
    for (const code of [
      'function local(ClipboardItem) { new ClipboardItem({ "image/svg+xml": blob }); }',
      'const window = other; new window.ClipboardItem({ "web text/csv": blob });',
      'const { ClipboardItem: C } = shim; new C({ "image/svg+xml": blob });',
      'globalThis.ClipboardItem = Mock; new ClipboardItem({ "web text/csv": blob });',
      'Object.assign(window, { ClipboardItem: Mock }); new self.ClipboardItem({ "image/svg+xml": blob });',
      'ClipboardItem({ "image/svg+xml": blob });',
      'new ClipboardItem({ "text/plain": "image/svg+xml" }, { "web text/csv": blob });',
      'new ClipboardItem(...args, { "image/svg+xml": blob });',
      `new ClipboardItem({ ...items, [mime]: blob, [\`web \${value}\`]: data });`,
      'new ClipboardItem({ "text/plain": { "image/svg+xml": blob } });',
      'const items = { "web text/csv": blob }; edit(items); new ClipboardItem(items);',
      'new Blob([text], { type: "image/svg+xml" });',
    ])
      expect(await lint(code), code).toEqual([]);
  });

  it("reports native constructor names in typed code and skips type-only evidence", async () => {
    const messages = await lintTypedSource(
      [
        "declare const blob: Blob, key: 'image/svg+xml';",
        "const Item = window.ClipboardItem;",
        'new Item({ ["image/svg+xml" as const]: blob } as const);',
        'new self.ClipboardItem({ "web text/csv": Promise.resolve(blob) });',
        "new ClipboardItem({ [key]: blob });",
        "function local(ClipboardItem: typeof window.ClipboardItem) {",
        '  new ClipboardItem({ "image/svg+xml": blob, "web text/csv": blob });',
        "}",
        "declare const item: ClipboardItem;",
        'item.getType("image/svg+xml");',
        'ClipboardItem.supports("web text/csv");',
        "const shim = { ClipboardItem: class { constructor(data: Record<string, Blob>) {} } };",
        'new shim.ClipboardItem({ "image/svg+xml": blob });',
        "Object.assign(window, shim);",
        'new ClipboardItem({ "web text/csv": blob });',
        'new Item({ "web text/csv": blob });',
      ].join("\n"),
      { available, includeWebApis: { preset: "type-aware", only }, includeJsBuiltins: false },
    );
    expect(
      messages.map(({ line, column, endColumn, message }) => [
        line,
        column,
        endColumn,
        message.split("Feature ID: ")[1],
      ]),
    ).toEqual([
      [3, 5, 9, `${svg}.`],
      [4, 10, 23, `${custom}.`],
      [16, 5, 9, `${custom}.`],
    ]);
  });
});

describe("unsanitized HTML reads", () => {
  const feature = "clipboard-unsanitized-formats";
  const key = "api.Clipboard.read.formats_unsanitized_parameter";
  const target = reportingPolicyForCompat(feature, key);
  const options = {
    available: target,
    includeWebApis: { preset: "auto", only: [feature] },
  } satisfies CommonRuleOptions;
  const call = 'navigator.clipboard.read({ unsanitized: ["text/html"] });';
  const report = compatYearPolicyMessage(
    feature,
    key,
    target,
    'read({ unsanitized: ["text/html"] })',
  );

  it("checks the explicit request independently of the read method", async () => {
    for (const source of [
      call,
      'const { clipboard } = navigator; clipboard?.read({ unsanitized: [...["text/html"]] });',
      'const opts = { unsanitized: ["text/html", "text/html"] }; window.navigator.clipboard.read(opts);',
      `const mine = { read() {} }; ${call}`,
    ])
      expect(await lint(source, options), source).toEqual([report]);
    expect(await lint(call, { ...options, ignoreFeatures: [key] })).toEqual([]);
    expect(await lint(call, { ...options, ignoreFeatures: [feature] })).toEqual([]);
    expect(await lint(call, { ...options, ignoreNodeTypes: ["CallExpression"] })).toEqual([]);
    expect(await lint(call, { ...options, available: target + 1 })).toHaveLength(
      compatReportedUnder(feature, key, target + 1) ? 1 : 0,
    );
  });

  it("skips empty, uncertain, unsupported and replaced requests", async () => {
    for (const source of [
      "navigator.clipboard.read();",
      "navigator.clipboard.read({ unsanitized: [] });",
      'navigator.clipboard.read({ unsanitized: ["text/plain"] });',
      'navigator.clipboard.read({ unsanitized: ["text/html"], ...config });',
      'navigator.clipboard.read({ unsanitized: ["text/html"], unsanitized: [] });',
      "navigator.clipboard.read({ unsanitized: [format] });",
      'navigator.clipboard.readText({ unsanitized: ["text/html"] });',
      'app.clipboard.read({ unsanitized: ["text/html"] });',
      `navigator.clipboard.read = mock; ${call}`,
      `Object.defineProperty(navigator, "clipboard", { value: local }); ${call}`,
      `function local(navigator) { ${call} }`,
    ])
      expect(await lint(source, options), source).toEqual([]);
  });

  it("requires the native Clipboard interface for a typed receiver", async () => {
    // Some DOM library versions only declare read() without parameters.
    const extra =
      "declare global { interface Clipboard { read(options: { unsanitized: string[] }): Promise<ClipboardItems> } }";
    const cases = [
      "declare const api: Clipboard;",
      'declare const api: Pick<Clipboard, "read">;',
      "declare const api: Clipboard; api.read = async () => [];",
    ];
    const messages = await lintTypedPrograms(
      cases.map((line) => `${extra}\n${line}\napi.read({ unsanitized: ["text/html" as const] });`),
      options,
    );
    expect(messages.map((uses) => uses.map(({ message }) => message))).toEqual([[report], [], []]);
  });
});
