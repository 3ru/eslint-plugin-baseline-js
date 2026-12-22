import { promises as fs } from "node:fs";
import typescriptParser from "@typescript-eslint/parser";
import { Linter } from "eslint";
import { describe, expect, it } from "vitest";
import plugin from "../dist/index.mjs";
import type { CommonRuleOptions } from "../src/config";
import { createTypedFixture, lintTypedFixture } from "./utils/typed-fixture";

/** Every status is beyond this year, so a run shows everything that the rule finds. */
const available = 1900;
const options: CommonRuleOptions = {
  available,
  includeWebApis: { preset: "auto" },
  includeJsBuiltins: { preset: "auto" },
};

function lint(code: string, filename: string): Linter.LintMessage[] {
  return new Linter().verify(
    code,
    {
      files: ["**/*.{js,mjs,jsx,ts,mts,cts,tsx}"],
      languageOptions: {
        parser: typescriptParser as unknown as Linter.Parser,
        parserOptions: { ecmaFeatures: { jsx: true } },
      },
      plugins: { "baseline-js": { rules: plugin.rules } },
      rules: { "baseline-js/use-baseline": ["error", options] },
    } as Linter.Config,
    { filename },
  );
}

async function lintWithTypes(code: string, sample: "sample.ts" | "sample.d.ts") {
  const fixture = await createTypedFixture(code, { target: "ESNext", sample });
  try {
    return await lintTypedFixture(fixture, options);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
}

/** The subject of each report, or its feature when the message has the feature's name. */
function subjects(messages: readonly Linter.LintMessage[]) {
  expect(messages.filter(({ fatal }) => fatal)).toEqual([]);
  return messages.map(({ line, message }) => `${line} ${message.split(" does not meet")[0]}`);
}

const TABLE_CLASS =
  "class Rows extends Iterator<number> { private cursor; #size; static version = 1; }";
const TABLE_REPORTS = [
  "'Classes'",
  "'Iterator'",
  "'Public class fields'",
  "'Private class fields'",
  "'Static class fields'",
];

describe("ambient code", () => {
  it.each([
    `declare ${TABLE_CLASS.replace(" = 1", "")}`,
    `declare module "table" { export ${TABLE_CLASS} }`,
    `declare module "table" { import base from "base"; export default base; }`,
    `declare namespace Tables { namespace Nested { ${TABLE_CLASS} } }`,
    `declare global { ${TABLE_CLASS} }`,
    "declare class Shared extends Float16Array {}",
    "declare let ready: boolean;",
    "declare class Keyed { [Symbol.asyncIterator](): AsyncIterator<number>; }",
  ])("does not report %s", async (code) => {
    expect(subjects(lint(code, "sample.ts"))).toEqual([]);
    expect(subjects(await lintWithTypes(code, "sample.ts"))).toEqual([]);
  });

  it.each([
    `export default ${TABLE_CLASS}`,
    `import { Base } from "./base.js"; export { Base };`,
    `export ${TABLE_CLASS}`,
  ])("does not report a declaration file with %s", async (code) => {
    for (const filename of ["sample.d.ts", "sample.d.mts", "sample.d.cts", "sample.d.css.ts"]) {
      expect(subjects(lint(code, filename)), filename).toEqual([]);
    }
    expect(subjects(await lintWithTypes(code, "sample.d.ts"))).toEqual([]);
  });

  it("reports the same class where it runs", async () => {
    const code = [
      `declare module "table" { ${TABLE_CLASS} }`,
      TABLE_CLASS,
      `namespace Tables { ${TABLE_CLASS} }`,
      "(class { declare typed; written; });",
    ].join("\n");
    const expected = [
      ...TABLE_REPORTS.map((subject) => `2 ${subject}`),
      ...TABLE_REPORTS.map((subject) => `3 ${subject}`),
      "4 'Classes'",
      "4 'Public class fields'",
    ];
    expect(subjects(lint(code, "sample.ts"))).toEqual(expected);
    expect(subjects(await lintWithTypes(code, "sample.ts"))).toEqual(expected);
  });
});

describe("decorators of a declared field", () => {
  // TypeScript removes the field and keeps the call to its legacy decorator.
  const code = [
    'import { property } from "./property";',
    "class Card { @property(() => 1) declare title: string; }",
  ].join("\n");

  it("are reported, because they run", async () => {
    const expected = ["1 'JavaScript modules'", "2 'Classes'", "2 'Arrow functions'"];
    expect(subjects(lint(code, "sample.ts"))).toEqual(expected);
    expect(subjects(await lintWithTypes(code, "sample.ts"))).toEqual(expected);
  });

  it("do not run in ambient code", () => {
    expect(subjects(lint(`declare module "card" { ${code.split("\n")[1]} }`, "sample.ts"))).toEqual(
      [],
    );
  });
});

/** The module statements and attributes that a run reports. */
function moduleReports(messages: readonly Linter.LintMessage[]) {
  return subjects(messages.filter(({ message }) => /ID: (js|json)-modules\.$/.test(message)));
}

describe("module statements", () => {
  it.each([
    ['import { Shape } from "./shape";', "const area = (shape: Shape) => shape;"],
    ['import { type Shape } from "./shape";', "const area = (shape: Shape) => shape;"],
    ['import { unused } from "./shape";', ""],
    ['import {} from "./shape";', ""],
    ['import * as shapes from "./shape";', "let side: typeof shapes.side;"],
    ['import { key } from "./shape";', "interface Keyed { [key]: string }"],
    ['import { key } from "./shape";', "let keyed: { [key]: string };"],
    ['import { Base } from "./shape";', "declare class Derived extends Base {}"],
    ['import { Shape } from "./shape";', "class Square implements Shape {}"],
    ['import shapes from "./shape";', "import Side = shapes.Side;"],
    ['import shapes from "./shape";', "import Side = shapes.Side; let side: Side;"],
    ['import shapes from "./shape";', "import A = shapes.B; import B = A.C; import C = B.A;"],
    ['import shapes from "./shape";', "import A = B.C; import B = A.D;"],
    ['import data from "./data.json" with { type: "json" };', "type Data = typeof data;"],
    ['import type data from "./data.json" with { type: "json" };', "type Data = typeof data;"],
    ["interface Shape { side: number }", "export { Shape };"],
    ["interface Shape { side: number }", "export default Shape;"],
    ["type Side = number;", "export { Side as Edge };"],
    ['export { type Shape } from "./shape";', 'export { type Shape as Square } from "./shape";'],
    ["namespace Shapes { export type Side = number }", "export { Shapes };"],
    ["export namespace Shapes { interface Shape {} namespace Sides { type Side = number } }", ""],
    ["export const enum Side { Left }", "const enum Edge { Top } export { Edge };"],
  ])("does not report what TypeScript erases: %s %s", async (...lines) => {
    const code = lines.join("\n");
    expect(moduleReports(lint(code, "sample.ts"))).toEqual([]);
    expect(moduleReports(await lintWithTypes(code, "sample.ts"))).toEqual([]);
  });

  it.each([
    ['import "./shape";', "", 1],
    ['import { side } from "./shape";', "String(side);", 1],
    ['import { side, type Shape } from "./shape";', "const shape: Shape = side;", 1],
    ['import { side } from "./shape";', "const copy: typeof side = side;", 1],
    ['import { Base } from "./shape";', "class Derived extends Base {}", 1],
    ['import { side } from "./shape";', "export { side };", 2],
    ['import { side } from "./shape";', "export default side;", 2],
    ['import shapes from "./shape";', "import Side = shapes.Side; String(Side);", 1],
    ['import data from "./data.json" with { type: "json" };', "String(data);", 2],
    ["export {};", "", 1],
    ["interface Shape {} class Shape {}", "export { Shape };", 1],
    ["interface Shape {}", "const side = 1; export { Shape, side };", 1],
    ['export { type Shape, side } from "./shape";', 'export * from "./shape";', 2],
    ["export namespace Shapes { export const side = 1 }", "export enum Side { Left }", 2],
  ])("reports what runs: %s %s", async (first, second, count) => {
    const code = `${first}\n${second}`;
    expect(moduleReports(lint(code, "sample.ts"))).toHaveLength(count);
    expect(moduleReports(await lintWithTypes(code, "sample.ts"))).toHaveLength(count);
  });

  it("keeps an unused import in a JavaScript file", () => {
    const code = 'import data from "./data.json" with { type: "json" };';
    expect(moduleReports(lint(code, "sample.ts"))).toEqual([]);
    for (const filename of ["sample.js", "sample.mjs", "sample.jsx"]) {
      expect(moduleReports(lint(code, filename)), filename).toHaveLength(2);
    }
  });

  it("does not report the JSX factory import, which the jsx option can remove", () => {
    const code = 'import React from "react";\nString(<p />);';
    expect(moduleReports(lint(code, "sample.tsx"))).toEqual([]);
    expect(moduleReports(lint(`${code}\nReact.version;`, "sample.tsx"))).toHaveLength(1);
  });
});
