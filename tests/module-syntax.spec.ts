import typescriptParser from "@typescript-eslint/parser";
import { Linter } from "eslint";
import { describe, expect, it } from "vitest";
import plugin from "../dist/index.mjs";
import { lintWithBaseline } from "./helpers";
import { reportingPolicyForCompat } from "./utils/policy";

const espree = undefined;
const typescript = typescriptParser as unknown as Linter.Parser;

/** The source text that each report of the feature covers. */
function reportedText(
  featureId: string,
  compatKey: string,
  code: string,
  parser: Linter.Parser | undefined,
) {
  const messages = new Linter().verify(code, {
    languageOptions: { sourceType: "module", ...(parser && { parser }) },
    plugins: { "baseline-js": { rules: plugin.rules } },
    rules: {
      "baseline-js/use-baseline": [
        "error",
        { available: reportingPolicyForCompat(featureId, compatKey) },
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

  it("tells import assertions from import attributes", () => {
    const code = 'import "./data.json" assert { type: "json" };';
    expect(reportedText("import-assertions", assertion, code, typescript)).toEqual([
      'type: "json"',
    ]);
    const dynamic = 'import("./data.json", { assert: { type: "json" } });';
    expect(reportedText("json-modules", `${attribute}.type_json`, dynamic, typescript)).toEqual([]);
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
