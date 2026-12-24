import { promises as fs } from "node:fs";
import typescriptParser from "@typescript-eslint/parser";
import { Linter } from "eslint";
import { describe, expect, it } from "vitest";
import plugin from "../dist/index.mjs";
import type { CommonRuleOptions } from "../src/config";
import { markReports, withoutMarks } from "./utils/marks";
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

describe("initializers of an enum", () => {
  it.each([
    ["const enum Size { Large = 2 ** 10 }", []],
    ["declare enum Size { Large = 2 ** 10 }", []],
    ["enum Size { Large = 2 ** 10 }", ["1 'Exponentiation operator'"]],
  ])("are reported if they run: %s", async (code, expected) => {
    const powers = (messages: readonly Linter.LintMessage[]) =>
      subjects(messages.filter(({ message }) => message.endsWith("ID: exponentiation.")));
    expect(powers(lint(code, "sample.ts"))).toEqual(expected);
    expect(powers(await lintWithTypes(code, "sample.ts"))).toEqual(expected);
  });
});

describe("decorators of a declared field", () => {
  // TypeScript removes the field and keeps the call to its legacy decorator.
  const code = [
    'import { property } from "./property";',
    "class Card { @property(() => 1) declare title: string; }",
  ].join("\n");

  it("are reported, because they run", async () => {
    const expected = ["2 'Classes'", "2 'Arrow functions'"];
    expect(subjects(lint(code, "sample.ts"))).toEqual(expected);
    expect(subjects(await lintWithTypes(code, "sample.ts"))).toEqual(expected);
  });

  it("do not run in ambient code", () => {
    expect(subjects(lint(`declare module "card" { ${code.split("\n")[1]} }`, "sample.ts"))).toEqual(
      [],
    );
  });
});

describe("names in types", () => {
  /** The code of each report on a platform name, as «code» in the source. */
  function mark(code: string, messages: readonly Linter.LintMessage[]) {
    expect(messages.filter(({ fatal }) => fatal)).toEqual([]);
    const names = /ID: (bigint|globalthis|symbol|template-literals|weak-references)\.$/;
    return markReports(
      code,
      messages.filter(({ message }) => names.test(message)),
    );
  }

  it.each([
    "function read(ref: WeakRef<object>): WeakRef<object> { return ref; }",
    "var ref = value as WeakRef<object>;",
    "var ref = <WeakRef<object>>value;",
    "var ref = value satisfies WeakRef<object>;",
    "var refs = new Map<string, WeakRef<object>>();",
    "var refs = makeRefs<WeakRef<object>>;",
    "var scope: typeof globalThis;",
    "type Ref = WeakRef<object>;",
    "type Scope = keyof typeof globalThis;",
    "type Zero = 0n;",
    "type Name = `name`;",
    "interface Ref extends WeakRef<object> { [Symbol.iterator](): Iterator<object>; }",
    "function isRef(value: unknown): value is WeakRef<object> { return true; }",
    "function read<T extends WeakRef<object> = WeakRef<object>>(value: T) {}",
    "function read(ref: WeakRef<object>): void; function read(ref: any) {}",
    "class Box implements WeakRef<object> { ref: WeakRef<object>; }",
    "class Box extends Base<WeakRef<object>> {}",
    "abstract class Box { abstract ref: WeakRef<object>; abstract [Symbol.iterator](): void; }",
    "class Box { [Symbol.iterator](a: string): void; [Symbol.iterator](a: 1): void; [name]() {} }",
    "import Ref = WeakRef; let ref: Ref<object>; export {};",
    "import Ref = WeakRef; import Copy = Ref; export type Refs = Copy<object>[];",
    "import Ref = WeakRef; import path = require('path'); path.join();",
    "namespace Refs { import Ref = WeakRef; let ref: Ref<object>; }",
  ])("are not uses: %s", async (code) => {
    expect(mark(code, lint(code, "sample.ts"))).toBe(code);
    expect(mark(code, await lintWithTypes(code, "sample.ts"))).toBe(code);
  });

  it.each([
    "var ref: WeakRef<object> = new «WeakRef»<WeakRef<object>>(value);",
    "class Ref extends «WeakRef»<object> implements WeakRef<object> {}",
    "var isRef = value instanceof «WeakRef»;",
    "var Ref = «WeakRef» as typeof WeakRef;",
    "var Ref = <typeof WeakRef>«WeakRef»;",
    "var Ref = «WeakRef» satisfies typeof WeakRef;",
    "var Ref = «WeakRef»!;",
    "var Ref = «WeakRef»<object>;",
    "var scope = «globalThis» as typeof globalThis;",
    "var name = «`name`» as `name`;",
    "enum Lengths { Ref = «WeakRef».length }",
    "namespace Refs { export var Ref = «WeakRef»; }",
    "class Box { constructor(private Ref: typeof WeakRef = «WeakRef») {} }",
    "class Box { [Symbol.iterator](a: 1): void; [Symbol.«iterator»](a: unknown) {} }",
    "abstract class Box { @property({ type: «WeakRef» }) abstract ref: WeakRef<object>; }",
    "import Ref = «WeakRef»; new Ref(value);",
    "import Ref = «WeakRef»; let ref: Ref<object>;",
    "import Ref = «WeakRef»; export { Ref };",
    "export import Ref = «WeakRef»;",
  ])("are told from values: %s", async (expected) => {
    const code = withoutMarks(expected);
    expect(mark(code, lint(code, "sample.ts"))).toBe(expected);
    expect(mark(code, await lintWithTypes(code, "sample.ts"))).toBe(expected);
  });
});

/** Reports on import attributes and string names show which module statements reach the output. */
function moduleReports(messages: readonly Linter.LintMessage[]) {
  return subjects(messages.filter(({ message }) => /ID: (js|css)-modules\.$/.test(message)));
}

const SHAPE = '"./shape.css" with { type: "css" }';

describe("module statements", () => {
  it.each([
    [`import { Shape } from ${SHAPE};`, "const area = (shape: Shape) => shape;"],
    [`import { type Shape } from ${SHAPE};`, "const area = (shape: Shape) => shape;"],
    [`import type shape from ${SHAPE};`, "type Shape = typeof shape;"],
    [`import { unused } from ${SHAPE};`, ""],
    [`import {} from ${SHAPE};`, ""],
    [`import * as shapes from ${SHAPE};`, "let side: typeof shapes.side;"],
    [`import { key } from ${SHAPE};`, "interface Keyed { [key]: string }"],
    [`import { key } from ${SHAPE};`, "let keyed: { [key]: string };"],
    [`import { Base } from ${SHAPE};`, "declare class Derived extends Base {}"],
    [`import { Shape } from ${SHAPE};`, "class Square implements Shape {}"],
    [`import shapes from ${SHAPE};`, "import Side = shapes.Side;"],
    [`import shapes from ${SHAPE};`, "import Side = shapes.Side; let side: Side;"],
    [`import shapes from ${SHAPE};`, "import A = shapes.B; import B = A.C; import C = B.A;"],
    [`import shapes from ${SHAPE};`, "import A = B.C; import B = A.D;"],
    [`export { type Shape } from ${SHAPE};`, `export { type Shape as Square } from ${SHAPE};`],
    ["interface Shape { side: number }", 'export { Shape as "a shape" };'],
    ["type Side = number;", 'export { Side as "a side" };'],
    ["namespace Shapes { export type Side = number }", 'export { Shapes as "all shapes" };'],
    [
      "namespace Shapes { interface Shape {} namespace Sides { type Side = number } }",
      'export { Shapes as "all shapes" };',
    ],
    ["const enum Edge { Top }", 'export { Edge as "an edge" };'],
  ])("does not report what TypeScript erases: %s %s", async (...lines) => {
    const code = lines.join("\n");
    expect(moduleReports(lint(code, "sample.ts"))).toEqual([]);
    expect(moduleReports(await lintWithTypes(code, "sample.ts"))).toEqual([]);
  });

  it.each([
    [`import ${SHAPE};`, "", 1],
    [`import { side } from ${SHAPE};`, "String(side);", 1],
    [`import { side, type Shape } from ${SHAPE};`, "const shape: Shape = side;", 1],
    [`import { side } from ${SHAPE};`, "const copy: typeof side = side;", 1],
    [`import { Base } from ${SHAPE};`, "class Derived extends Base {}", 1],
    [`import { side } from ${SHAPE};`, "export { side };", 1],
    [`import { side } from ${SHAPE};`, "export default side;", 1],
    [`import shapes from ${SHAPE};`, "import Side = shapes.Side; String(Side);", 1],
    [`export { type Shape, side } from ${SHAPE};`, `export * from ${SHAPE};`, 2],
    ["interface Shape {} class Shape {}", 'export { Shape as "a shape" };', 1],
    ["interface Shape {}", 'const side = 1; export { Shape, side as "a side" };', 1],
  ])("reports what runs: %s %s", async (first, second, count) => {
    const code = `${first}\n${second}`;
    expect(moduleReports(lint(code, "sample.ts"))).toHaveLength(count);
    expect(moduleReports(await lintWithTypes(code, "sample.ts"))).toHaveLength(count);
  });

  it.each([`import shape from ${SHAPE};`, `import {} from ${SHAPE};`, `export {} from ${SHAPE};`])(
    "keeps %s in a JavaScript file",
    (code) => {
      expect(moduleReports(lint(code, "sample.ts"))).toEqual([]);
      for (const filename of ["sample.js", "sample.mjs", "sample.jsx"]) {
        expect(moduleReports(lint(code, filename)), filename).toHaveLength(1);
      }
    },
  );

  it("does not report the type imports and declared fields of a JavaScript file with types", () => {
    const field = "'Public class fields'";
    expect(moduleReports(lint(`import type shape from ${SHAPE};`, "sample.js"))).toEqual([]);
    expect(subjects(lint("class Card { declare title; }", "sample.js")).join()).not.toMatch(field);
    expect(subjects(lint("class Card { title; }", "sample.js")).join()).toMatch(field);
  });

  it("does not report the JSX factory import, which the jsx option can remove", () => {
    const code = `import React from ${SHAPE};\nString(<p />);`;
    expect(moduleReports(lint(code, "sample.tsx"))).toEqual([]);
    expect(moduleReports(lint(`${code}\nReact.version;`, "sample.tsx"))).toHaveLength(1);
  });
});
