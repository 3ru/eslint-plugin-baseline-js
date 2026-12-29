import { promises as fs } from "node:fs";
import typescriptParser from "@typescript-eslint/parser";
import { Linter } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";
import plugin from "../dist/index.mjs";
import mapping from "../src/baseline/mapping/syntax";
import type { CommonRuleOptions } from "../src/config";
import {
  compatYearPolicyMessage,
  LIMITED_ONLY_YEAR,
  reportingPolicyForCompat,
} from "./utils/policy";
import { createTypedFixture, lintTypedFixture } from "./utils/typed-fixture";

interface Example {
  featureId: string;
  compatKey: string;
  subject: string;
  /** One line that uses the construct once, with the reported text between « and ». */
  use: string;
  /** Lines that resemble the use and must not report this key. */
  lookalikes: readonly string[];
}

const examples: readonly Example[] = [
  {
    featureId: "error-cause",
    compatKey: "javascript.builtins.Error.Error.options_cause_parameter",
    subject: "Error cause",
    use: 'var SavedError = Error; «new SavedError("bad", { cause: 1 })»;',
    lookalikes: [
      'new Error("bad", { reason: 1 });',
      'function local(Error) { new Error("bad", { cause: 1 }); }',
    ],
  },
  {
    featureId: "object-object",
    compatKey: "javascript.operators.optional_chaining",
    subject: "Optional chaining",
    use: "function read(target) { return target«?.»member; }",
    lookalikes: [
      "function pick(target) { return target.member ?.5 : 1; }",
      'String("target?.member");',
    ],
  },
  {
    featureId: "class-syntax",
    compatKey: "javascript.classes.private_class_fields",
    subject: "Private class fields",
    use: "(class { «#field» = 1; read() { return this.#field; } });",
    lookalikes: [
      "(class { _field = 1; });",
      "(class { #method() {} call() { this.#method(); } });",
    ],
  },
  {
    featureId: "class-syntax",
    compatKey: "javascript.classes.private_class_methods",
    subject: "Private class methods",
    use: "(class { «#method»() {} call() { this.#method(); } });",
    lookalikes: [
      "(class { method() {} });",
      "(class { #field = () => {}; call() { this.#field(); } });",
    ],
  },
  {
    featureId: "class-syntax",
    compatKey: "javascript.classes.private_class_fields_in",
    subject: "Private name in `in`",
    use: "(class { #field; static has(value) { return «#field» in value; } });",
    lookalikes: ['(class { #field; static has(value) { return "#field" in value; } });'],
  },
  {
    featureId: "class-syntax",
    compatKey: "javascript.classes.public_class_fields",
    subject: "Public class fields",
    use: "(class { «field» = 1; });",
    lookalikes: [
      "(class { static field = 1; });",
      "(class { #field = 1; });",
      "(class { constructor() { this.field = 1; } });",
    ],
  },
  {
    featureId: "class-syntax",
    compatKey: "javascript.classes.static.class_fields",
    subject: "Static class fields",
    use: "(class { static «field» = 1; });",
    lookalikes: ["(class { static method() {} });", "(class { static #field = 1; });"],
  },
  {
    featureId: "class-syntax",
    compatKey: "javascript.classes.static.initialization_blocks",
    subject: "Static initialization blocks",
    use: "(class { «static { String(this); }» });",
    lookalikes: ["(class { static() { String(this); } });"],
  },
  {
    featureId: "class-syntax",
    compatKey: "javascript.operators.new_target",
    subject: "new.target",
    use: "function Construct() { return «new.target»; }",
    lookalikes: ["const holder = { new: { target: 1 } }; holder.new.target;"],
  },
  {
    featureId: "class-syntax",
    compatKey: "javascript.statements.class",
    subject: "Class declarations",
    use: "«class Declared {}»",
    lookalikes: ["(class Expression {});"],
  },
  {
    featureId: "generators",
    compatKey: "javascript.operators.generator_function.trailing_comma",
    subject: "Trailing commas in generator expressions",
    use: "(function* (value«,») { yield value; });",
    lookalikes: [
      "function* declared(value,) { yield value; }",
      "({ *method(value,) { yield value; } });",
      "(function (value,) { return value; });",
      "(function* (value) { yield [value,]; });",
      "(function* () {});",
    ],
  },
  {
    featureId: "functions",
    compatKey: "javascript.functions.block_level_functions",
    subject: "Functions in blocks",
    use: "{ «function inBlock() {}» }",
    lookalikes: [
      "function outer() { function inFunction() {} }",
      "{ const inBlock = function () {}; String(inBlock); }",
    ],
  },
  {
    featureId: "json",
    compatKey: "javascript.builtins.JSON.json_superset",
    subject: "Line separators in strings",
    use: 'String(«"a\u2028b"»);',
    lookalikes: [
      'String("a\\u2028b");',
      "String(`a\u2028b`);",
      String.raw`String(/a\u2028b/);`,
      'String("a\\nb");',
    ],
  },
  {
    featureId: "functions",
    compatKey: "javascript.functions.arrow_functions",
    subject: "Arrow functions",
    use: "String(«() => 1»);",
    lookalikes: ["String(function () { return 1; });"],
  },
  {
    featureId: "functions",
    compatKey: "javascript.functions.default_parameters",
    subject: "Default parameters",
    use: "function withDefault(«value = 1») { return value; }",
    lookalikes: ["function withPattern({ value = 1 }) { return value; }"],
  },
  {
    featureId: "functions",
    compatKey: "javascript.functions.rest_parameters",
    subject: "Rest parameters",
    use: "function withRest(«...values») { return values; }",
    lookalikes: ["function withRestElement([...values]) { return values; }", "String(...[1]);"],
  },
  {
    featureId: "functions",
    compatKey: "javascript.functions.get.computed_property_names",
    subject: "Computed getter names",
    use: 'String({ get [«"name"»]() { return 1; } });',
    lookalikes: ['String({ ["name"]() { return 1; } });', "String({ get name() { return 1; } });"],
  },
  {
    featureId: "functions",
    compatKey: "javascript.functions.set.computed_property_names",
    subject: "Computed setter names",
    use: 'String({ set [«"name"»](value) { String(value); } });',
    lookalikes: ["String({ set name(value) { String(value); } });"],
  },
  {
    featureId: "functions",
    compatKey: "javascript.grammar.trailing_commas.trailing_commas_in_functions",
    subject: "Trailing commas in functions",
    use: "String(1«,»);",
    lookalikes: ["String([1,]);", "String({ value: 1, });"],
  },
  {
    featureId: "js-modules",
    compatKey: "javascript.operators.import",
    subject: "Dynamic import",
    use: '«import("./module.js")»;',
    lookalikes: ['const loader = { import(path) { return path; } }; loader.import("./module.js");'],
  },
  {
    featureId: "js-modules",
    compatKey: "javascript.operators.import_meta",
    subject: "import.meta",
    use: "String(«import.meta»);",
    lookalikes: ["const nested = { import: { meta: 1 } }; nested.import.meta;"],
  },
  {
    featureId: "js-modules",
    compatKey: "javascript.operators.import_meta.resolve",
    subject: "import.meta.resolve",
    use: '«import.meta.resolve»("./module.js");',
    lookalikes: ["String(import.meta.url);"],
  },
  {
    featureId: "js-modules",
    compatKey: "javascript.statements.export.namespace",
    subject: "Namespace re-exports",
    use: '«export * as namespace from "./module.js";»',
    lookalikes: ['export * from "./module.js";'],
  },
  {
    featureId: "js-modules",
    compatKey: "javascript.statements.import.arbitrary_module_namespace_identifier_names",
    subject: "String import names",
    use: 'import { «"a name"» as importedName } from "./module.js"; importedName();',
    lookalikes: ['import { name as renamed } from "./module.js";'],
  },
  {
    featureId: "js-modules",
    compatKey: "javascript.statements.export.arbitrary_module_namespace_identifier_names",
    subject: "String export names",
    use: 'const exportedValue = 1; export { exportedValue as «"a name"» };',
    lookalikes: ["const namedValue = 1; export { namedValue as aName };"],
  },
  {
    featureId: "js-modules",
    compatKey: "javascript.statements.import.import_attributes",
    subject: "Import attributes",
    use: 'import "./data.bin" with { «type: "bytes"» };',
    lookalikes: ['import code from "./module.js";', 'import("./module.js", { signal: 1 });'],
  },
  {
    featureId: "json-modules",
    compatKey: "javascript.grammar.trailing_commas.trailing_commas_in_dynamic_import",
    subject: "Trailing commas in dynamic import",
    use: 'import("./module.js"«,»);',
    lookalikes: ['import(["./module.js",][0]);'],
  },
  {
    featureId: "explicit-resource-management",
    compatKey: "javascript.statements.using",
    subject: "using declarations",
    use: "{ «using resource = null;» String(resource); }",
    lookalikes: ["{ const using = null; String(using); }"],
  },
  {
    featureId: "explicit-resource-management",
    compatKey: "javascript.statements.await_using",
    subject: "await using declarations",
    use: "async function dispose() { «await using resource = null;» String(resource); }",
    lookalikes: ["async function wait(using) { await using; }"],
  },
  {
    featureId: "regexp",
    compatKey: "javascript.regular_expressions.lookbehind_assertion",
    subject: "Lookbehind assertions",
    use: "String(«/(?<=a)b/»);",
    lookalikes: ["String(/(?=a)b/);", "String(/[(?<=a)]b/);"],
  },
  {
    featureId: "regexp",
    compatKey: "javascript.regular_expressions.named_capturing_group",
    subject: "Named capture groups",
    use: "String(«/(?<name>a)/»);",
    lookalikes: ["String(/(a)/);", String.raw`String(/\(?<name>a/);`],
  },
  {
    featureId: "regexp",
    compatKey:
      "javascript.regular_expressions.named_capturing_group.duplicate_named_capturing_groups",
    subject: "Duplicate named capture groups",
    use: "String(«/(?<name>a)|(?<name>b)/»);",
    lookalikes: ["String(/(?<first>a)|(?<second>b)/);"],
  },
  {
    featureId: "regexp",
    compatKey: "javascript.regular_expressions.unicode_character_class_escape",
    subject: "Unicode property escapes",
    use: String.raw`String(«/\p{Letter}/u»);`,
    lookalikes: [String.raw`String(/\p{Letter}/);`],
  },
  {
    featureId: "regexp",
    compatKey: "javascript.regular_expressions.modifier",
    subject: "Regular expression modifiers",
    use: "String(«/(?i:a)/»);",
    lookalikes: ["String(/(?:i:a)/i);"],
  },
  {
    featureId: "regexp",
    compatKey: "javascript.builtins.RegExp.unicode",
    subject: "The RegExp u flag",
    use: "String(«/a/u»);",
    lookalikes: [
      "String(/u/);",
      'const flags = /x/.unicode === undefined ? "g" : "gu"; new RegExp("a", flags);',
    ],
  },
  {
    featureId: "regexp",
    compatKey: "javascript.builtins.RegExp.sticky",
    subject: "The RegExp y flag",
    use: "String(«/a/y»);",
    lookalikes: ["String(/y/);"],
  },
  {
    featureId: "regexp",
    compatKey: "javascript.builtins.RegExp.dotAll",
    subject: "The RegExp s flag",
    use: "String(«/a/s»);",
    lookalikes: ["String(/s/);"],
  },
  {
    featureId: "regexp",
    compatKey: "javascript.builtins.RegExp.hasIndices",
    subject: "The RegExp d flag",
    use: "String(«/a/d»);",
    lookalikes: ["String(/d/);"],
  },
  {
    featureId: "regexp",
    compatKey: "javascript.builtins.RegExp.unicodeSets",
    subject: "The RegExp v flag",
    use: "String(«/a/v»);",
    lookalikes: ["String(/v/);"],
  },
  {
    featureId: "json-raw",
    compatKey: "javascript.builtins.JSON.parse.reviver_parameter_context_argument",
    subject: "The JSON.parse reviver context",
    use: 'JSON.parse("1", function (key, value, «context») { return context; });',
    lookalikes: [
      'JSON.parse("1", function (key, value) { return value; });',
      'function local(JSON) { JSON.parse("1", function (key, value, context) { return context; }); }',
    ],
  },
];

/** Every status is beyond this year, so one run shows each key. */
const BEFORE_BASELINE = 1900;

const typescript = typescriptParser as unknown as Linter.Parser;

function lint(
  code: string,
  target: number | CommonRuleOptions,
  parser?: Linter.Parser,
  sourceType: "module" | "script" = "module",
): Linter.LintMessage[] {
  const options = typeof target === "number" ? { available: target } : target;
  const messages = new Linter().verify(code, {
    languageOptions: { sourceType, ...(parser && { parser }) },
    plugins: { "baseline-js": { rules: plugin.rules } },
    rules: { "baseline-js/use-baseline": ["error", options] },
  } as Linter.Config);
  expect(messages.filter(({ fatal }) => fatal)).toEqual([]);
  return messages;
}

function reportsOf(subject: string, messages: readonly Linter.LintMessage[], line = 1) {
  return messages
    .filter((message) => message.line === line && message.message.startsWith(`'${subject}' `))
    .map(({ message, column, endColumn = column }) => [message, column, endColumn]);
}

/** Splits `«` and `»` from a use, and returns the columns that they enclose. */
function readUse(use: string) {
  const start = use.indexOf("«") + 1;
  const end = use.indexOf("»");
  // ESLint starts a new line after a line separator in a string.
  const line = Math.max(use.lastIndexOf("\u2028", end), 0);
  return { code: use.replace(/[«»]/g, ""), start, end: end - line };
}

describe("syntax keys", () => {
  it("has an example for every key that a delegate names", () => {
    const delegated = Object.values(mapping).flatMap((delegates) =>
      delegates.flatMap(({ compatKey }) => compatKey ?? []),
    );
    expect(examples.map(({ compatKey }) => compatKey).sort()).toEqual(delegated.sort());
  });

  describe.each([
    ["the default parser", undefined],
    ["the TypeScript parser", typescript],
  ])("with %s", (_, parser) => {
    it.each(examples)(
      "reports $compatKey by its own status",
      ({ featureId, compatKey, subject, use, lookalikes }) => {
        const policy = reportingPolicyForCompat(featureId, compatKey);
        const { code, start, end } = readUse(use);
        const message = compatYearPolicyMessage(featureId, compatKey, policy, `'${subject}'`);
        expect(reportsOf(subject, lint(code, policy, parser))).toEqual([[message, start, end]]);
        if (policy !== LIMITED_ONLY_YEAR) {
          expect(reportsOf(subject, lint(code, policy + 1, parser))).toEqual([]);
        }
        for (const lookalike of lookalikes) {
          expect(reportsOf(subject, lint(lookalike, policy, parser)), lookalike).toEqual([]);
        }
      },
    );
  });

  it.each(examples)("ignores $compatKey alone", ({ featureId, compatKey, subject, use }) => {
    const available = reportingPolicyForCompat(featureId, compatKey);
    const { code } = readUse(use);
    const reports = lint(code, available);
    const others = reports.filter(({ message }) => !message.startsWith(`'${subject}' `));
    expect(others).toHaveLength(reports.length - 1);
    expect(lint(code, { available, ignoreFeatures: [compatKey] })).toEqual(others);
  });

  it.each(examples)("lets a filter for every node type hide $compatKey", ({ use }) => {
    const options = { available: BEFORE_BASELINE, ignoreNodeTypes: ["/./"] };
    expect(lint(readUse(use).code, options)).toEqual([]);
  });

  it.each([
    ["Private class fields", "declare class Ambient { #field: string; }"],
    ["Public class fields", "(class { typed!: string; optional?: string; declare ambient: 1; });"],
    ["Public class fields", "declare class Ambient { private field; readonly value = 1; }"],
    ["Static class fields", "(class { static typed: string; });"],
    ["Namespace re-exports", 'export type * as types from "./module.js";'],
    ["Import attributes", 'import type { A } from "./a.js" with { "resolution-mode": "import" };'],
    ["Import attributes", 'import "./data.json" assert { type: "json" };'],
    ["Rest parameters", "declare function ambient(...values: string[]): void;"],
  ])("does not report %s in %s", (subject, code) => {
    expect(reportsOf(subject, lint(code, BEFORE_BASELINE, typescript))).toEqual([]);
  });

  it("reports the implementation of an overloaded private method, not its signatures", () => {
    const { code, start, end } = readUse(
      "(class { #method(value: string): void; «#method»(value: unknown) { String(value); } });",
    );
    const reports = reportsOf("Private class methods", lint(code, BEFORE_BASELINE, typescript));
    expect(reports.map(([, ...columns]) => columns)).toEqual([[start, end]]);
  });

  it.each([
    ["Namespace re-exports", '«export * as shapes from "./shape.js";»'],
    ["import.meta.resolve", '«import.meta.resolve»("./shape.js");'],
    ["Classes", "«class Declared {}»"],
    ["Trailing commas in functions", "(function* (value«,») {});"],
  ])("reports one use once, as %s, when a target excludes a broader key too", (subject, use) => {
    const { code, start, end } = readUse(use);
    const features = ["js-modules", "class-syntax", "functions"];
    for (const parser of [undefined, typescript]) {
      const reports = lint(code, BEFORE_BASELINE, parser).filter(({ message }) =>
        features.some((id) => message.endsWith(`Feature ID: ${id}.`)),
      );
      expect(
        reports.map(({ message, column, endColumn }) => [
          message.split(" does not meet")[0],
          column,
          endColumn,
        ]),
      ).toEqual([[`'${subject}'`, start, end]]);
    }
  });

  it("does not report a function in a block of sloppy code, which older engines accept", () => {
    const code = "{ function inBlock() {} }";
    for (const parser of [undefined, typescript]) {
      const reports = (source: string) =>
        reportsOf("Functions in blocks", lint(source, BEFORE_BASELINE, parser, "script"));
      expect(reports(code)).toEqual([]);
      expect(reports(`"use strict"; ${code}`)).toHaveLength(1);
      expect(reports(`(function () { "use strict"; ${code} });`)).toHaveLength(1);
      expect(reports(`{ function inBlock() { "use strict"; } }`)).toEqual([]);
    }
  });

  it.each([
    ["Lookbehind assertions", '«new RegExp("(?<=a)b")»;'],
    ["Regular expression modifiers", '«RegExp("(?i:a)")»;'],
    ["The RegExp v flag", '«new RegExp("a", "gv")»;'],
    ["The RegExp v flag", '«RegExp("a", "v")»;'],
    ["The RegExp y flag", 'const flags = "gy"; «new RegExp("a", flags)»;'],
    ["The RegExp u flag", '«new globalThis.RegExp("a", `u`)»;'],
  ])("reads the constant arguments of a constructor like a literal: %s in %s", (subject, use) => {
    const { code, start, end } = readUse(use);
    const reports = reportsOf(subject, lint(code, BEFORE_BASELINE));
    expect(reports.map(([, ...columns]) => columns)).toEqual([[start, end]]);
  });

  it.each([
    'new RegExp("a", supported ? "v" : "u");',
    'const flags = supported ? "v" : ""; new RegExp("a", flags);',
    'new RegExp("v");',
    'new RegExp(...["a"], ...flags);',
    'function local(RegExp) { new RegExp("a", "v"); }',
    'new Pattern("a", "v");',
  ])("does not report a flag in %s", (code) => {
    expect(reportsOf("The RegExp v flag", lint(code, BEFORE_BASELINE))).toEqual([]);
  });

  describe("with type information", () => {
    const covered = new Set(
      Object.values(mapping).flatMap((delegates) =>
        delegates.flatMap(({ compatKey, coveredBy }) => (coveredBy ? compatKey : [])),
      ),
    );
    const lines = examples.flatMap(({ compatKey, subject, use, lookalikes }) => [
      { subject, code: readUse(use).code, reports: covered.has(compatKey) ? 0 : 1 },
      ...lookalikes.map((code) => ({ subject, code, reports: 0 })),
    ]);
    const lineOf = (index: number) =>
      lines
        .slice(0, index)
        .map(({ code }) => code)
        .join("\n")
        .split(/[\n\u2028]/).length + (index > 0 ? 1 : 0);
    let messages: Linter.LintMessage[];

    beforeAll(async () => {
      const fixture = await createTypedFixture(lines.map(({ code }) => code).join("\n"), {
        target: "ESNext",
      });
      try {
        messages = await lintTypedFixture(fixture, {
          available: BEFORE_BASELINE,
          includeWebApis: { preset: "type-aware" },
          includeJsBuiltins: { preset: "type-aware" },
        });
      } finally {
        await fs.rm(fixture.root, { recursive: true, force: true });
      }
    });

    it("reports the same uses", () => {
      expect(
        lines.map(({ subject, code }, index) => [
          code,
          reportsOf(subject, messages, lineOf(index)).length,
        ]),
      ).toEqual(lines.map(({ code, reports }) => [code, reports]));
    });
  });
});
