import typescriptParser from "@typescript-eslint/parser";
import { Linter } from "eslint";
import { describe, expect, it } from "vitest";
import plugin from "../dist/index.mjs";
import type { CommonRuleOptions } from "../src/config";
import { lintWithBaseline } from "./helpers";
import { reportingPolicyForCompat } from "./utils/policy";
import { lintTypedSource } from "./utils/typed-fixture";

const espree = undefined;
const typescript = typescriptParser as unknown as Linter.Parser;

/** The source text that each report of the feature covers. */
function reportedText(
  featureId: string,
  compatKey: string,
  code: string,
  parser: Linter.Parser | undefined,
  options: CommonRuleOptions = {},
) {
  const messages = new Linter().verify(code, {
    languageOptions: { sourceType: "module", ...(parser && { parser }) },
    plugins: { "baseline-js": { rules: plugin.rules } },
    rules: {
      "baseline-js/use-baseline": [
        "error",
        { available: reportingPolicyForCompat(featureId, compatKey), ...options },
      ],
    },
  } as Linter.Config);
  expect(messages.filter(({ fatal }) => fatal)).toEqual([]);
  return messages
    .filter(({ message }) => message.endsWith(`Feature ID: ${featureId}.`))
    .map(({ column, endColumn }) => code.slice(column - 1, (endColumn ?? column) - 1));
}

describe("import and export statements", () => {
  it.each([
    'import value from "./module.js"; String(value);',
    'import "./module.js";',
    "const value = 1; export { value };",
    "export const value = 1;",
    'export * from "./module.js";',
    "export default 1;",
  ])("does not report %s, because the build decides the module format", (code) => {
    for (const parser of [espree, typescript]) {
      expect(reportedText("js-modules", "javascript.statements.import", code, parser)).toEqual([]);
    }
  });

  it("reports the newer syntax inside them", () => {
    const code = 'export * as shapes from "./shapes.css" with { type: "css" };';
    for (const parser of [espree, typescript]) {
      const reports = (...source: [featureId: string, compatKey: string]) =>
        reportedText(...source, code, parser);
      expect(reports("js-modules", "javascript.statements.import")).toEqual([code]);
      expect(
        reports("css-modules", "javascript.statements.import.import_attributes.type_css"),
      ).toEqual(['type: "css"']);
    }
  });
});

describe("attributes on module requests", () => {
  const attribute = "javascript.statements.import.import_attributes";
  const assertion = "javascript.statements.import.import_assertions";

  it.each([
    ["css-modules", `${attribute}.type_css`, "css"],
    ["text-modules", `${attribute}.type_text`, "text"],
  ])("tells %s from other module types", (featureId, compatKey, type) => {
    for (const parser of [espree, typescript]) {
      const texts = (code: string) => reportedText(featureId, compatKey, code, parser);
      expect(texts(`import "./data" with { type: "${type}" };`)).toEqual([`type: "${type}"`]);
      expect(texts(`export { default } from "./data" with { "type": "${type}" };`)).toEqual([
        `"type": "${type}"`,
      ]);
      expect(texts(`import("./data", { with: { type: "${type}" } });`)).toEqual([
        `type: "${type}"`,
      ]);
      expect(texts('import "./data" with { type: "other" };')).toEqual([]);
      expect(
        reportedText("js-modules", attribute, `import "./data" with { type: "${type}" };`, parser),
      ).toEqual([]);
      expect(texts(`import "./data" with { kind: "${type}" };`)).toEqual([]);
      expect(texts('import("./data", { with: { type: "other" } });')).toEqual([]);
      expect(texts(`const request = { with: { type: "${type}" } };`)).toEqual([]);
    }
  });

  it("reports each attribute of a static and a dynamic request", () => {
    const attributes = '{ type: "css", integrity: "x" }';
    for (const parser of [espree, typescript]) {
      for (const code of [
        `import "./data" with ${attributes};`,
        `import("./data", { with: ${attributes} });`,
      ]) {
        expect(reportedText("css-modules", `${attribute}.type_css`, code, parser)).toEqual([
          'type: "css"',
        ]);
        expect(reportedText("js-modules", attribute, code, parser)).toEqual(['integrity: "x"']);
      }
    }
  });

  it("reports the JSON type of a dynamic request only", () => {
    for (const parser of [espree, typescript]) {
      const json = (code: string) =>
        reportedText("json-modules", `${attribute}.type_json`, code, parser);
      const others = (code: string) => reportedText("js-modules", attribute, code, parser);

      expect(json('import("./data", { with: { type: "json" } });')).toEqual(['type: "json"']);
      expect(json('import("./data", { with: { type: "other" } });')).toEqual([]);
      for (const statement of [
        'void data; import data from "./data"',
        'import "./data"',
        'export { default } from "./data"',
        'export * from "./data"',
      ]) {
        const code = `${statement} with { type: "json", integrity: "x" };`;
        expect(json(code)).toEqual([]);
        expect(others(code)).toEqual(['integrity: "x"']);
      }
    }
  });

  it.each([
    ['with: { type: "css", type: "json" }', 'type: "json"'],
    ["with: { type }", "type"],
    ["with: { [key]: type }", "[key]: type"],
    ["with: { type: variable }", null, ["type: variable"]],
    ['with: { type: "css" }, with: { type: "json" }', 'type: "json"'],
    ['with: { type: "css" }, ...{ with: { ["type"]: `json` } }', '["type"]: `json`'],
    ['...options, with: { type: "css", ...extra, ...{ [key]: "json" } }', '[key]: "json"'],
    ['with: { type: "json", ...{ integrity: "a" } }', 'type: "json"', ['integrity: "a"']],
    ['with: { type: "json", ...null }, ...[]', 'type: "json"'],
    ['with: { type: "json", ...{ __proto__: null } }', 'type: "json"'],
    ['with: { type: "json", __proto__: null }', 'type: "json"'],
    ['with: { ...{ __proto__: { type: "json" } } }', null],
    ['with: { ...{ ["__proto__"]: "x" } }', null, ['["__proto__"]: "x"']],
    ["with: { __proto__ }", null, ["__proto__"]],
    ["with: { __proto__() {} }", null, ["__proto__() {}"]],
    ["with: { get __proto__() {} }", null, ["get __proto__() {}"]],
    ['with: { type: "css" }, ...options', null],
    ['with: { type: "css", ...extra }', null, ['type: "css"']],
    ["with: { type: kind, ...extra }", null, ["type: kind"]],
    ['with: { type: "css", ...{ type: "json", ...extra } }', null, ['type: "json"']],
    ['with: { type: "css", [unknown]: "json" }', null, ['type: "css"', '[unknown]: "json"']],
    ['with: { type: "css", get type() { return "json" } }', null, ['get type() { return "json" }']],
    ['with: { type: "css", type: kind }', null, ["type: kind"]],
  ])("checks the final module type in import options %s", (options, expected, others = []) => {
    const code = `const key = "type", type = "json"; let variable = "json"; import("./data", { ${options} });`;
    for (const parser of [espree, typescript]) {
      expect(reportedText("css-modules", `${attribute}.type_css`, code, parser)).toEqual([]);
      expect(reportedText("json-modules", `${attribute}.type_json`, code, parser)).toEqual(
        expected ? [expected] : [],
      );
      expect(reportedText("js-modules", attribute, code, parser)).toEqual(others);
    }
  });

  it.each([
    "...false",
    "...undefined",
    "...void 0",
    "...empty",
    "...(false && overrides)",
    "...(empty && { type: 'json' })",
    "...(empty ? overrides : {})",
    "...(true || overrides)",
    "...(0 ?? overrides)",
    "...(0n && overrides)",
    "...(!empty || overrides)",
    "...(!!empty && overrides)",
    "...(!flag ?? overrides)",
    "...(`fixed` || overrides)",
    "...([] || overrides)",
    "...(/test/ || overrides)",
    "...('' ?? overrides)",
    "...(null && overrides)",
    "...(flag ? (empty && overrides) : {})",
    "...[entry]",
    '..."abc"',
    "...(flag && { integrity: hash })",
    "...(flag ? { integrity: hash } : {})",
    "...(flag ? { ...{ other: 1 } } : null)",
    "[empty]: value",
  ])("keeps the CSS type when %s cannot set it", (extra) => {
    const code = `const empty = false; import(path, { with: { type: "css", ${extra} } });`;
    for (const parser of [espree, typescript]) {
      expect(reportedText("css-modules", `${attribute}.type_css`, code, parser)).toEqual([
        'type: "css"',
      ]);
    }
  });

  it.each([
    'true && { type: "json" }',
    '!enabled || { type: "json" }',
    '!!enabled ? { type: "json" } : {}',
    'enabled ? { type: "json" } : overrides',
    'false || { type: "json" }',
    'null ?? { type: "json" }',
    'undefined ?? { type: "json" }',
    'void 0 ?? { type: "json" }',
    'enabled && (false || { type: "json" })',
  ])("uses only the reachable module type from %s", (spread) => {
    const code = `const enabled = true; import(path, { with: { type: "css", ...(${spread}) } });`;
    for (const parser of [espree, typescript]) {
      expect(reportedText("css-modules", `${attribute}.type_css`, code, parser)).toEqual([]);
      expect(reportedText("json-modules", `${attribute}.type_json`, code, parser)).toEqual([
        'type: "json"',
      ]);
      expect(reportedText("js-modules", attribute, code, parser)).toEqual([]);
    }
  });

  it("selects ordinary attributes and ignores unreachable ones in import option spreads", () => {
    const code = `const debug = false; import(path, { ...(debug ? overrides : { with: {
      ...(true && { integrity: "required" }), ...(debug && { ignored: 1 })
    } }) });`.replaceAll("\n", " ");
    for (const parser of [espree, typescript]) {
      expect(reportedText("js-modules", attribute, code, parser)).toEqual([
        'integrity: "required"',
      ]);
    }
  });

  it.each([
    "let disabled = false;",
    "const { disabled } = settings;",
    "const disabled = settings.enabled;",
    "const disabled = unknown as false;",
  ])("keeps the spread ambiguous for %s", (declaration) => {
    const code = `${declaration} import(path, { with: { type: "css", ...(disabled && overrides) } });`;
    expect(reportedText("css-modules", `${attribute}.type_css`, code, typescript)).toEqual([]);
    expect(reportedText("js-modules", attribute, code, typescript)).toEqual(['type: "css"']);
  });

  it("allows an option spread to shadow the global undefined", () => {
    for (const source of ["undefined", "undefined ?? {}", "undefined && overrides"]) {
      const code = `function load(undefined) { import(path, { with: { type: "css", ...(${source}) } }); }`;
      for (const parser of [espree, typescript]) {
        expect(reportedText("css-modules", `${attribute}.type_css`, code, parser)).toEqual([]);
        expect(reportedText("js-modules", attribute, code, parser)).toEqual(['type: "css"']);
      }
    }
  });

  it("keeps a spread attribute separate from the module type at each target", () => {
    const code =
      'const key = "with"; import(path, { [key]: { integrity: "a", ...{ type: "json", integrity: "b" } } });';
    const jsonKey = `${attribute}.type_json`;
    const year = reportingPolicyForCompat("json-modules", jsonKey) + 1;
    for (const parser of [espree, typescript]) {
      const json = (options?: CommonRuleOptions) =>
        reportedText("json-modules", jsonKey, code, parser, options);
      const others = (options?: CommonRuleOptions) =>
        reportedText("js-modules", attribute, code, parser, options);
      expect(json()).toEqual(['type: "json"']);
      expect(others()).toEqual(['integrity: "b"']);
      expect(json({ available: year })).toEqual([]);
      expect(json({ ignoreNodeTypes: ["Property"] })).toEqual([]);
      expect(json({ ignoreFeatures: ["json-modules"] })).toEqual([]);
      expect(others({ ignoreFeatures: ["json-modules"] })).toEqual(['integrity: "b"']);
      expect(json({ ignoreFeatures: [attribute] })).toEqual(['type: "json"']);
      expect(others({ ignoreFeatures: [attribute] })).toEqual([]);
    }
  });

  it("uses the runtime value through TypeScript syntax on import options, attributes and values", async () => {
    const source = [
      "declare const path: string, kind: string;",
      'import(path, { with: { type: "json" as const } } satisfies ImportCallOptions);',
      "import(path, { with: { ...({ type: `css` } as const) } satisfies ImportAttributes });",
      'import(path, { ["with" as const]: { type: ("text" satisfies string)! } } as const);',
      'import(path, { with: { type: kind as "json" } });',
      'import(path, { with: { type: "bytes" as "css" } });',
      'const type = "json" as "css"; import(path, { with: { type: type! } });',
    ];
    const reports = await lintTypedSource(source.join("\n"), {
      available: reportingPolicyForCompat("js-modules", attribute),
    });
    expect(
      reports.flatMap(({ line, column, endColumn, message }) => {
        const id = message.match(/Feature ID: ((?:js|json|css|text)-modules)\.$/)?.[1];
        return id ? [[id, source[line - 1].slice(column - 1, (endColumn ?? column) - 1)]] : [];
      }),
    ).toEqual([
      ["json-modules", 'type: "json" as const'],
      ["css-modules", "type: `css`"],
      ["text-modules", 'type: ("text" satisfies string)!'],
      ["js-modules", 'type: kind as "json"'],
      ["js-modules", 'type: "bytes" as "css"'],
      ["json-modules", "type: type!"],
    ]);
  });

  it("tells import assertions from import attributes", () => {
    const code = 'import "./data.json" assert { type: "json" };';
    expect(reportedText("import-assertions", assertion, code, typescript)).toEqual([
      'type: "json"',
    ]);
    const dynamic = 'import("./data.json", { assert: { type: "json" } });';
    expect(reportedText("json-modules", `${attribute}.type_json`, dynamic, typescript)).toEqual([]);
    const spread = 'import(path, { assert: { type: "css", ...{ type: "json" } } } as const);';
    expect(reportedText("import-assertions", assertion, spread, typescript)).toEqual([
      'type: "json"',
    ]);
    expect(reportedText("json-modules", `${attribute}.type_json`, spread, typescript)).toEqual([]);
    expect(
      reportedText("import-assertions", assertion, code.replace("assert", "with"), typescript),
    ).toEqual([]);
  });
});

it("does not read a call after an import without a semicolon as an assertion", async () => {
  const code = 'import assert from "assert"\nassert(true)';
  expect(
    await lintWithBaseline(
      code,
      reportingPolicyForCompat(
        "import-assertions",
        "javascript.statements.import.import_assertions",
      ),
      { sourceType: "module" },
    ),
  ).toEqual([]);
});

describe("deferred module evaluation", () => {
  const defer = ["import-defer", "javascript.statements.import.defer"] as const;

  it("reports import defer and import.defer()", () => {
    const statement = 'import defer * as module from "./module.js";';
    expect(reportedText(...defer, `${statement} module.run();`, typescript)).toEqual([statement]);
    expect(reportedText(...defer, 'import.defer("./module.js");', typescript)).toEqual([
      'import.defer("./module.js")',
    ]);
  });

  it("does not report a binding named defer", () => {
    for (const code of ['import defer from "./module.js";', 'import("./module.js");']) {
      expect(reportedText(...defer, code, typescript)).toEqual([]);
    }
  });
});
