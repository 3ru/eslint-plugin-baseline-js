import { promises as fs } from "node:fs";
import { Session } from "node:inspector/promises";
import { setFlagsFromString } from "node:v8";
import type { ParserOptions } from "@typescript-eslint/parser";
import { ESLint } from "eslint";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import plugin from "../dist/index.mjs";
import type { TypedParserServices } from "../src/util/typed-parser-services";
import { createTypedFixture, typedLanguageOptions } from "./utils/typed-fixture";

const pluginUrl = new URL("../dist/index.mjs", import.meta.url).href;
const session = new Session();

async function takeExecutedBlocks(): Promise<number> {
  const { result } = await session.post("Profiler.takePreciseCoverage");
  return result
    .filter(({ url }) => url === pluginUrl)
    .flatMap(({ functions }) => functions)
    .flatMap(({ ranges }) => ranges)
    .reduce((total, { count }) => total + count, 0);
}

function countCheckerCalls(program: TypedParserServices["program"], onCall: () => void) {
  const checker = new Proxy(program.getTypeChecker(), {
    get(target, key) {
      const value = Reflect.get(target, key);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        onCall();
        return Reflect.apply(value, target, args);
      };
    },
  });
  return new Proxy(program, {
    get(target, key) {
      if (key === "getTypeChecker") return () => checker;
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

async function measure(source: string) {
  const fixture = await createTypedFixture(source);
  try {
    let checkerCalls = 0;
    const { parser, parserOptions } = typedLanguageOptions(fixture.root);
    const eslint = new ESLint({
      cwd: fixture.root,
      overrideConfigFile: true,
      overrideConfig: {
        files: ["**/*.ts"],
        languageOptions: {
          parser: {
            ...parser,
            parseForESLint(code: string, options: ParserOptions) {
              const result = parser.parseForESLint(code, options);
              const { services } = result;
              if (!services.program) throw new Error("The parser provided no type information");
              const program = countCheckerCalls(services.program, () => {
                checkerCalls++;
              });
              return { ...result, services: { ...services, program } };
            },
          },
          parserOptions,
        },
        plugins: { "baseline-js": { meta: plugin.meta, rules: plugin.rules } },
        rules: {
          "baseline-js/use-baseline": [
            "error",
            {
              available: 1900,
              includeWebApis: { preset: "type-aware" },
              includeJsBuiltins: { preset: "type-aware" },
            },
          ],
        },
      },
    });
    await takeExecutedBlocks();
    const [{ messages }] = await eslint.lintFiles([fixture.samplePath]);
    const blocks = await takeExecutedBlocks();
    expect(messages.filter((message) => message.fatal)).toEqual([]);
    return { blocks, checkerCalls };
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
}

function repeat(count: number, line: (index: number) => string) {
  return Array.from({ length: count }, (_, index) => line(index)).join("\n");
}

const computedReads = (size: number) =>
  `export function sum(rows: number[], count: number) {
    let total = 0;
    for (let index = 0; index < count; index++) {
      ${repeat(size, () => "total += rows[index] + rows[index + 1];")}
    }
    return total;
  }`;

const copiedPanel = `
  const panel = Object.assign(document.createElement("div"), { getHTML: () => "" });
  panel.getHTML();`;

const programs: Record<string, (size: number) => string> = {
  "computed reads in a loop": computedReads,
  "calls of a global function": (size) => repeat(size, () => "structuredClone(1);"),
  "reads of one receiver": (size) =>
    `declare const element: HTMLElement;
    ${repeat(size, () => "element.getHTML();")}`,
  "objects that carry their own method": (size) =>
    repeat(
      size,
      () => `Object.assign(document.createElement("div"), { getHTML: () => "" }).getHTML();`,
    ),
  "methods of a class": (size) =>
    `export class Registry {
      id = 0;
      ${repeat(size, (index) => `method${index}() { return this.id; }`)}
    }`,
  "class methods that return a global": (size) =>
    `class Registry {
      ${repeat(size, (index) => `static method${index}() { return globalThis; }`)}
    }
    [1].map((value) => value);`,
  "aliases read in closures": (size) =>
    `const alias0 = [1, 2, 3];
    ${repeat(size, (index) => `const alias${index + 1} = alias${index};`)}
    ${repeat(size, (index) => `export const read${index} = () => alias${index}.map(String);`)}`,
  "function aliases": (size) =>
    `const list = [1, 2, 3];
    function keep0(values: number[]) { return values; }
    ${repeat(size, (index) => `const keep${index + 1} = keep${index};`)}
    ${repeat(size, (index) => `keep${index}(list).map((value) => value);`)}`,
  "calls of one function beside a copy": (size) =>
    `declare function expect(value: unknown): { toBe(other: unknown): void };
    ${copiedPanel}
    ${repeat(size, (index) => `expect(${index}).toBe(${index});`)}`,
  "calls inside a repeated helper": (size) =>
    `declare function track(value: number): void;
    ${copiedPanel}
    function report() {
      ${repeat(size, (index) => `track(${index});`)}
    }
    ${repeat(64, () => "report();")}`,
};

beforeAll(async () => {
  // V8 does not count calls of an optimized function.
  // https://github.com/v8/v8/blob/main/src/debug/debug-coverage.cc
  setFlagsFromString("--no-opt");
  setFlagsFromString("--no-maglev");
  session.connect();
  await session.post("Profiler.enable");
  await session.post("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await measure(repeat(2, () => "structuredClone(1);"));
});

afterAll(() => session.disconnect());

describe("work per file", () => {
  it.each(Object.keys(programs))("grows linearly with %s", async (name) => {
    const small = await measure(programs[name](50));
    const medium = await measure(programs[name](100));
    const large = await measure(programs[name](200));
    expect(medium.blocks).toBeGreaterThan(small.blocks);
    for (const key of ["blocks", "checkerCalls"] as const) {
      const doubled = 2 * (medium[key] - small[key]);
      expect(large[key] - medium[key]).toBeLessThanOrEqual(1.25 * doubled);
    }
  });

  it.each([
    ["keys that cannot name a member", computedReads(3)],
    [
      "members of the objects that hold built-in functions",
      `export const round = (value: number) => Math.round(value);
      export const copy = (value: object) => JSON.parse(JSON.stringify(value));
      export const read = (value: object) => Reflect.get(value, "id");`,
    ],
  ])("asks TypeScript nothing about %s", async (_name, source) => {
    const { checkerCalls } = await measure(source);
    expect(checkerCalls).toBe(0);
  });
});
