import { promises as fs } from "node:fs";
import tsParser from "@typescript-eslint/parser";
import { ESLint, Linter } from "eslint";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import plugin from "../dist/index.mjs";
import type { CommonRuleOptions } from "../src/config";
import { markReports, withoutMarks } from "./utils/marks";
import { compatYearPolicyMessage, reportingPolicyFor } from "./utils/policy";
import {
  createTypedFixture,
  lintTypedFixture,
  lintTypedSource,
  type TypedFixture,
  typedLanguageOptions,
} from "./utils/typed-fixture";

const groups = [
  [
    "s",
    "String",
    "html-wrapper-methods",
    "anchor big blink bold fixed fontcolor fontsize italics link small strike sub sup",
  ],
  ["d", "Date", "date-get-year-set-year", "getYear setYear"],
  ["d", "Date", "date-to-gmt-string", "toGMTString"],
  ["b", "ArrayBuffer", "transferable-arraybuffer", "detached transfer transferToFixedLength"],
];
const available = reportingPolicyFor(...groups.map(([, , id]) => id));
const members = groups.flatMap(([object, owner, id, names]) =>
  names.split(" ").map((prop) => ({ object, owner, id, prop })),
);
const date =
  "declare global { interface Date { getYear(): number; setYear(year: number): number; toGMTString(): string; } }";

describe("prototype checks with parser services", () => {
  const source = [
    ...members.map(({ object, prop }) => `void ${object}.${prop};`),
    "export {};",
    date,
    "declare const s: string, d: Date, b: ArrayBuffer;",
    "declare const item: { link: string; anchor: string; getYear(): number; setYear(year: number): number; toGMTString(): string; detached: boolean; transfer(): void; transferToFixedLength(): void };",
    "const { link, anchor, getYear, setYear, toGMTString, detached, transfer, transferToFixedLength } = item;",
    "item.link; item.anchor; item.getYear(); item.setYear(1); item.toGMTString();",
    "item.transfer(); item.transferToFixedLength(); item.detached;",
    "typeof s.link; typeof d.getYear; typeof b.transfer;",
    "type Erased = typeof s.bold;",
  ].join("\n");

  let fixture: TypedFixture;
  beforeAll(async () => {
    fixture = await createTypedFixture(source, { target: "ESNext" });
  });
  afterAll(async () => {
    await fs.rm(fixture.root, { recursive: true, force: true });
  });

  function expected(typed: boolean) {
    return members.map(({ id, object, owner, prop }, i) => {
      const subject = typed
        ? `The '${prop}' member of ${owner} instances`
        : `'${owner}.prototype.${prop}'`;
      const message = compatYearPolicyMessage(
        id,
        `javascript.builtins.${owner}.${prop}`,
        available,
        subject,
      );
      return {
        ruleId: "baseline-js/use-baseline",
        message,
        line: i + 1,
        endLine: i + 1,
        column: typed ? `void ${object}.`.length + 1 : "void ".length + 1,
        endColumn: `void ${object}.${prop}`.length + 1,
      };
    });
  }

  it.each([
    ["default", {}],
    ["safe", { includeJsBuiltins: true }],
    ["off", { includeJsBuiltins: { useTypes: "off" } }],
    ["filtered", { includeJsBuiltins: { preset: "auto", only: ["weak-references"] } }],
  ] satisfies [string, CommonRuleOptions][])(
    "keeps the whole reference with %s built-in checks",
    async (_label, opts) => {
      expect(await lintTypedFixture(fixture, { available, ...opts })).toMatchObject(
        expected(false),
      );
    },
  );

  it("lets a typed descriptor report just the key once", async () => {
    expect(
      await lintTypedFixture(fixture, { available, includeJsBuiltins: { useTypes: "require" } }),
    ).toMatchObject(expected(true));
  });

  it("keeps member and feature exemptions from resurfacing through a delegate", async () => {
    const reports = await lintTypedFixture(fixture, {
      available,
      includeJsBuiltins: { preset: "auto" },
      ignoreFeatures: ["javascript.builtins.String.link", "date-get-year-set-year"],
    });
    expect(reports).toMatchObject(
      expected(true).filter((_, i) => !["link", "getYear", "setYear"].includes(members[i].prop)),
    );
  });

  it("applies node exemptions to the reported node", async () => {
    expect(
      await lintTypedFixture(fixture, { available, ignoreNodeTypes: ["MemberExpression"] }),
    ).toEqual([]);
    expect(
      await lintTypedFixture(fixture, {
        available,
        includeJsBuiltins: { preset: "auto" },
        ignoreNodeTypes: ["Identifier"],
      }),
    ).toEqual([]);
  });
});

it("traces inherited and mapped members and skips local implementations and copies", async () => {
  const lines = [
    "export {};",
    date,
    "declare const s: string, b: ArrayBuffer, d: Date;",
    "function decorate<T extends string>(value: T) { return «value.link»('url'); }",
    "function read(value: string | { link: string }) { return «value.link»; }",
    "const obj = { get text() { return s; } }; «obj.text.bold»();",
    "«(s + 1).anchor»('top'); «Date().link»('url');",
    "const { «link: html» } = s + 1; let f; ({ «bold: f» } = s);",
    "function render({ «anchor» } = s) { return anchor; }",
    "const k = ('tra' + 'nsfer') as 'transfer'; «b[k]»();",
    "const { «[k]: move» } = b;",
    "function year(value: Pick<Date, 'getYear'>) { return «value.getYear»(); }",
    "function utc(value: Partial<Date>) { return «value.toGMTString»?.(); }",
    "function wrap(value: Pick<String, 'link'>) { return «value.link»('url'); }",
    "function closed(value: Readonly<ArrayBuffer>) { return «value.detached»; }",
    "class Child extends Date {} «new Child().getYear»();",
    "class Local extends Date { override getYear() { return 42; } } new Local().getYear();",
    "{ class Date { getYear() { return 1; } } new Date().getYear(); }",
    "{ interface String { anchor: string } const read = (x: Pick<String, 'anchor'>) => x.anchor; }",
    "const copy = Object.assign({}, d); copy.getYear();",
    "const original = Object.assign(d, { extra: true }); «original.toGMTString»();",
    "const replaced = Object.assign(new Date(), {getYear(){return 1;}}); replaced.getYear();",
    "function change(v: ArrayBuffer) { «v.transfer»(); v.transfer = () => b; v.transfer(); }",
  ];
  const messages = await lintTypedSource(lines.map(withoutMarks).join("\n"), { available });
  expect(
    lines.map((line, i) =>
      markReports(
        withoutMarks(line),
        messages.filter((m) => m.line === i + 1),
      ),
    ),
  ).toEqual(lines);
});

it("distinguishes a mapped flag or a local default from an inherited method", async () => {
  const code = [
    "export {};",
    date,
    "type Flags<T> = { [K in keyof T]?: boolean };",
    "function text(flags: Flags<String>) { const { link } = flags; return link || flags.link; }",
    "function years(flags: Flags<Date>) { const { getYear } = flags; return getYear || flags.getYear; }",
    "function memory(flags: Flags<ArrayBuffer>) { const { detached } = flags; return detached; }",
    "function local({ link } = { link(url: string) { return url; } } as Pick<String, 'link'>) { return link; }",
  ].join("\n");
  expect(await lintTypedSource(code, { available })).toEqual([]);
});

it("follows prototype replacements and restorations on literals and variables alike", async () => {
  const code = [
    "const native = String.prototype.link;",
    "const text = 'text';",
    "String.prototype.link = (url: string) => url;",
    "'text'.link('url'); text.link('url');",
    "`template`.link('url'); const { link } = 'text';",
    "String.prototype.link = native;",
    "'text'.link('url'); text.link('url');",
  ].join("\n");
  const reports = await lintTypedSource(code, { available });
  expect(reports.map(({ line }) => line)).toEqual([1, 7, 7]);
});

describe("es-x settings on typed prototype checks", () => {
  let fixture: TypedFixture;
  beforeAll(async () => {
    fixture = await createTypedFixture(
      [
        "declare const s: string, b: ArrayBuffer, other: any;",
        "const text = s + 1;",
        "if (typeof text.link !== 'undefined') text.link('url');",
        "if (typeof b.detached === 'boolean') void b.detached;",
        "s.anchor?.('top');",
        "s.link('url');",
        "other.link('url');",
        "const key: any = { toString: null }; void other[key];",
        "const { [key]: value } = other;",
        "void other[Symbol.prototype];",
        "'text'.bold();",
        "const { small } = `template`;",
        "function inspect<T extends unknown>(x: T) { if (typeof x === 'object' && x !== null && 'link' in x) return x.link; }",
        "declare const unknownValue: unknown; void unknownValue.link;",
      ].join("\n"),
      { target: "ESNext" },
    );
  });
  afterAll(async () => {
    await fs.rm(fixture.root, { recursive: true, force: true });
  });

  async function lines(settings: object, preserveNodeMaps = true) {
    const { parser, parserOptions } = typedLanguageOptions(fixture.root);
    const eslint = new ESLint({
      cwd: fixture.root,
      overrideConfigFile: true,
      overrideConfig: [
        {
          files: ["*.ts"],
          languageOptions: { parser, parserOptions: { ...parserOptions, preserveNodeMaps } },
          settings: { "es-x": settings },
          plugins: { "baseline-js": plugin },
          rules: { "baseline-js/use-baseline": ["error", { available }] },
        },
      ],
    });
    const [result] = await eslint.lintFiles([fixture.samplePath]);
    expect(result.fatalErrorCount).toBe(0);
    return result.messages.map(({ line }) => line);
  }

  it("guards reads of a tested value, including strings produced by addition", async () => {
    expect(await lines({})).toEqual([3, 4, 5, 6, 11, 12]);
    expect(await lines({ allowTestedProperty: true })).toEqual([6, 11, 12]);
  });

  it("reports unknown receivers only in aggressive mode and skips unresolvable keys", async () => {
    expect(await lines({ aggressive: true })).toEqual([3, 4, 5, 6, 7, 11, 12, 13, 14]);
  });

  it("still sees string literals and templates when the parser discards its node maps", async () => {
    expect(await lines({}, false)).toEqual([11, 12]);
    expect(await lines({ aggressive: true }, false)).toEqual([3, 4, 5, 6, 7, 11, 12, 13, 14]);
  });
});

it.each([
  [
    "checker",
    { program: { getTypeChecker: () => undefined }, esTreeNodeToTSNodeMap: new WeakMap() },
  ],
  ["node map", { program: { getTypeChecker: () => ({}) }, esTreeNodeToTSNodeMap: {} }],
  ["program method", { program: {}, esTreeNodeToTSNodeMap: new WeakMap() }],
])("uses syntax checks when a parser omits the %s", (_name, services) => {
  const parser = {
    parseForESLint(text: string) {
      return { ...tsParser.parseForESLint(text), services: Object.freeze(services) };
    },
  };
  const code = "'text'.bold(); new Date().getYear(); const local = { link: 1 }; local.link;";
  function verify(options: CommonRuleOptions) {
    return new Linter().verify(code, {
      // ESLint 9's token union omits token kinds returned by typescript-eslint.
      languageOptions: { parser: parser as Linter.Parser },
      plugins: { "baseline-js": plugin },
      rules: { "baseline-js/use-baseline": ["error", { available, ...options }] },
    });
  }
  expect(markReports(code, verify({}))).toBe(
    "«'text'.bold»(); «new Date().getYear»(); const local = { link: 1 }; local.link;",
  );
  expect(() => verify({ includeJsBuiltins: { useTypes: "require" } })).toThrow(
    /provided no type information/,
  );
});
