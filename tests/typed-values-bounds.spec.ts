import { promises as fs } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { CommonRuleOptions } from "../src/config";
import * as limits from "../src/rules/feature-usage/evaluation/limits";
import { reportingPolicyFor } from "./utils/policy";
import { lintTypedCopyDiagnostics } from "./utils/typed-copy-diagnostics";
import { createTypedFixture, lintTypedFixture } from "./utils/typed-fixture";

vi.setConfig({ testTimeout: 30_000 });

const element = 'const element: Element = document.createElement("div");';
const install = 'element.getHTML = () => "local";';
const restore = 'Reflect.deleteProperty(element, "getHTML");';

function repeat(count: number, line: (index: number) => string) {
  return Array.from({ length: count }, (_, index) => line(index)).join("\n");
}

/** Whether the last line of a program calls the method of the platform on some path. */
async function endsNative(...lines: string[]) {
  const source = [...lines, "export {};"].join("\n");
  const last = source.split("\n").length - 1;
  const found = await lintTypedCopyDiagnostics(source);
  return found.some(([line, , feature]) => line === last && feature === "gethtml");
}

/**
 * Programs that put an effect behind code whose length has a bound. `effect` changes `target`, which
 * is `element`, or only can be if the path is partial.
 */
const paths: Record<
  string,
  { bound: number; isPartial?: boolean; lines: (size: number, effect: string) => string[] }
> = {
  "calls inside calls": {
    bound: limits.maxCallDepth,
    lines: (size, effect) => [
      `function call0(target: Element) { ${effect} }`,
      repeat(size, (i) => `function call${i + 1}(target: Element) { call${i}(target); }`),
      `call${size}(element);`,
    ],
  },
  "calls of one function": {
    bound: limits.maxRuns,
    lines: (size, effect) => [
      `function change(target: Element) { ${effect} }`,
      repeat(size, () => 'change(document.createElement("p"));'),
      "change(element);",
    ],
  },
  "rounds of a loop": {
    bound: limits.maxRounds,
    isPartial: true,
    lines: (size, effect) => [
      "declare const rounds: number;",
      "let item0: Element = element;",
      repeat(size, (i) => `let item${i + 1}: Element = document.createElement("p");`),
      "for (let round = 0; round < rounds; round++) {",
      repeat(size, (i) => `item${size - i} = item${size - i - 1};`),
      "}",
      `{ const target = item${size}; ${effect} }`,
    ],
  },
  "passes of a loop": {
    bound: limits.maxRounds,
    lines: (size, effect) => [
      "const target = element;",
      `for (let pass = 0; pass < 100; pass++) if (pass === ${size}) { ${effect} }`,
    ],
  },
  "blocks inside blocks": {
    bound: limits.maxNesting,
    lines: (size, effect) => [
      `${"{".repeat(size)} const target = element; ${effect} ${"}".repeat(size)}`,
    ],
  },
  "elements of an array": {
    bound: limits.maxElements,
    lines: (size, effect) => [
      `const list = [${'document.createElement("p"), '.repeat(size)}element];`,
      `for (const target of list) { ${effect} }`,
    ],
  },
  "alternatives of a variable": {
    bound: limits.maxAlternatives,
    isPartial: true,
    lines: (size, effect) => [
      "declare const pick: number;",
      "let target: Element = element;",
      repeat(size, (i) => `if (pick === ${i}) target = document.createElement("p");`),
      effect,
    ],
  },
  "statements that use the object": {
    bound: limits.maxRegionSize / 10,
    lines: (size, effect) => [
      repeat(size, (i) => `element.id = String(${i});`),
      `{ const target = element; ${effect} }`,
    ],
  },
  "names of the object": {
    bound: limits.maxNames,
    lines: (size, effect) => [
      "const box0 = { item0: element };",
      repeat(size, (i) => `const box${i + 1} = { item${i + 1}: box${i}.item${i} };`),
      `{ const target = box${size}.item${size}; ${effect} }`,
    ],
  },
  "work that an evaluation does not finish": {
    bound: limits.maxSteps / 40,
    lines: (size, effect) => [
      repeat(
        size,
        (i) => `for (const round of [1, 2, 3]) if (round > ${i % 3}) element.id = String(${i});`,
      ),
      `{ const target = element; ${effect} }`,
    ],
  },
  "variables that pass the object on": {
    bound: limits.maxSources,
    lines: (size, effect) => [
      "const alias0 = element;",
      repeat(size, (i) => `const alias${i + 1} = alias${i};`),
      `{ const target = alias${size}; ${effect} }`,
    ],
  },
};

describe.each(Object.entries(paths))(
  "an effect behind %s",
  (_name, { bound, isPartial = false, lines }) => {
    const undo = 'Reflect.deleteProperty(target, "getHTML");';
    const replace = 'target.getHTML = () => "local";';

    it("shows while the code is short", async () => {
      expect(await endsNative(element, ...lines(2, replace), "element.getHTML();")).toBe(isPartial);
      expect(await endsNative(element, install, ...lines(2, undo), "element.getHTML();")).toBe(
        true,
      );
    });

    it("never hides a call of the native method, however long the code is", async () => {
      const size = Math.ceil(bound * 1.5);
      expect(await endsNative(element, install, ...lines(size, undo), "element.getHTML();")).toBe(
        true,
      );
      expect(await endsNative(element, ...lines(size, "void target;"), "element.getHTML();")).toBe(
        true,
      );
    });
  },
);

describe("code that does not run in an evaluation", () => {
  it.each([
    [
      "a generator",
      `function* change(target: Element) { ${restore} yield target; }
      for (const item of change(element)) void item;`,
    ],
    [
      "a function that calls itself",
      `function change(depth: number, target: Element) {
        if (depth > 0) change(depth - 1, target); else Reflect.deleteProperty(target, "getHTML");
      }
      change(Math.random(), element);`,
    ],
    [
      "a member with a name that only a run can tell",
      "declare const key: string;\nReflect.deleteProperty(element, key);",
    ],
    ["code in a string", "declare const code: string;\neval(code);"],
    ["code in a sum of strings", 'declare const code: string;\neval("(" + code + ")");'],
  ])("leaves the declared type to answer after %s", async (_name, change) => {
    expect(await endsNative(element, install, change, "element.getHTML();")).toBe(true);
  });

  it.each([
    ["a generator", "function* read() { element.getHTML(); yield 1; } [...read()];"],
    [
      "a method that an operator calls",
      'void ("" + { toString() { element.getHTML(); return ""; } });',
    ],
    [
      "a method that a built-in function calls",
      "JSON.stringify({ toJSON() { element.getHTML(); } });",
    ],
    ["a callback in a collection", "new Map([[1, () => element.getHTML()]]).get(1)!();"],
  ])("reports a native call in %s before the method is replaced", async (_name, read) => {
    const found = await lintTypedCopyDiagnostics(`{ ${element}\n${read}\n${install} }\nexport {};`);
    expect(found.map(([line, , feature]) => [line, feature])).toEqual([[2, "gethtml"]]);
  });

  it.each([
    [
      "a method that an operator calls",
      'void ("" + { toString() { element.getHTML(); return ""; } });',
    ],
    ["a callback in a collection", "new Map([[1, () => element.getHTML()]]).get(1)!();"],
  ])("stays silent for a call in %s after the method is replaced", async (_name, read) => {
    expect(
      await lintTypedCopyDiagnostics(`{ ${element}\n${install}\n${read} }\nexport {};`),
    ).toEqual([]);
  });
});

describe("extreme programs", () => {
  const options: CommonRuleOptions = {
    available: reportingPolicyFor("gethtml"),
    includeWebApis: { preset: "type-aware", only: ["gethtml"] },
  };
  const hostile: Record<string, string> = {
    "a chain of 2,000 prototypes": `let last: object = element;
      ${repeat(2000, () => "last = Object.create(last);")}`,
    "2,500 objects inside each other": `let last: object = element;
      ${repeat(2500, () => "last = { last };")}
      declare function keep(value: object): void;
      keep(last);`,
    "1,000 classes that extend each other": `class Tip0 extends HTMLElement {}
      ${repeat(1000, (i) => `class Tip${i + 1} extends Tip${i} {}`)}
      Object.assign(new Tip1000(), { element });`,
    "3,000 spreads of each other": `const copy0 = { element };
      ${repeat(3000, (i) => `const copy${i + 1} = { ...copy${i}, key${i}: ${i} };`)}`,
    "3,000 alternatives in one expression": `declare const flag: boolean;
      let picked: object = element;
      ${repeat(3000, (i) => `picked = flag ? { id: ${i} } : picked;`)}`,
    "1,000 functions that call each other": `${repeat(
      1000,
      (i) => `function call${i}(item: Element): Element {
        return item.id ? call${(i + 1) % 1000}(item) : call${(i * 7) % 1000}(item);
      }`,
    )}
      call0(element);`,
    "200 replaced methods in one statement": `${repeat(
      200,
      (i) => `const item${i}: Element = document.createElement("p");
        item${i}.getHTML = () => "${i}";
        item${i}.getHTML();`,
    )}
      console.log(${Array.from({ length: 200 }, (_, i) => `item${i}`).join(", ")});`,
    "prototypes in a cycle": `const left = {}, right = {};
      Object.setPrototypeOf(left, right);
      Object.setPrototypeOf(right, left);
      Object.assign(left, { element });`,
    "getters that call each other": `const box = {
        get left(): Element { return this.right; },
        get right(): Element { return this.left; },
      };
      box.left.id = element.id;`,
    "an array of 40,000 elements": `const list = [element, ${"0, ".repeat(40_000)}];`,
    "a sum of 700 terms": `const sum = element.id${' + "x"'.repeat(700)};`,
  };

  it.each(Object.keys(hostile))("lints %s", async (name) => {
    const source = [
      element,
      hostile[name],
      'const own: Element = document.createElement("div");',
      'own.getHTML = () => "local";',
      "own.getHTML();",
      'const other: Element = document.createElement("div");',
      "other.getHTML();",
      "export {};",
    ].join("\n");
    const last = source.split("\n").length - 1;
    // TypeScript itself needs too long to check some of the programs.
    const fixture = await createTypedFixture(source);
    try {
      const messages = await lintTypedFixture(fixture, options);
      const lines = messages.map(({ line, message }) =>
        message.includes("gethtml") ? line : message,
      );
      expect(lines.filter((line) => typeof line === "string" || line >= last - 2)).toEqual([last]);
    } finally {
      await fs.rm(fixture.root, { recursive: true, force: true });
    }
  });
});
