import { promises as fs } from "node:fs";
import { Session } from "node:inspector/promises";
import os from "node:os";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import type { ParserOptions } from "@typescript-eslint/parser";
import { ESLint, type Linter } from "eslint";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import plugin from "../dist/index.mjs";
import type { TypedParserServices } from "../src/util/typed-parser-services";
import { createTypedFixture, typedLanguageOptions } from "./utils/typed-fixture";

const pluginUrl = new URL("../dist/index.mjs", import.meta.url).href;
const session = new Session();

vi.setConfig({ testTimeout: 60_000 });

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
          } as Linter.Parser,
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
  "function aliases in one destructuring pattern": (size) =>
    `declare const methods: Record<string, () => void>;
    const { ${repeat(size, (index) => `m${index}: run${index},`)} } = methods;
    ${repeat(size, (index) => `run${index}();`)}`,
  "distinct receivers beside prefix updates": (size) =>
    `declare const counters: Record<string, number>, views: Record<string, () => HTMLElement>;
    ${repeat(
      size,
      (index) => `++counters.count; views.read${index}().addEventListener("scrollend", run);`,
    )}`,
  "calls of a global function": (size) => repeat(size, () => "structuredClone(1);"),
  "reads of one receiver": (size) =>
    `declare const element: HTMLElement;
    ${repeat(size, () => "element.getHTML();")}`,
  "objects that carry their own method": (size) =>
    repeat(
      size,
      () => `Object.assign(document.createElement("div"), { getHTML: () => "" }).getHTML();`,
    ),
  "calls in functions inside each other": (size) => {
    const depth = size / 5;
    const calls = repeat(10, (index) => `track${index}(depth);`);
    return `declare const depth: number;
      ${repeat(10, (index) => `declare function track${index}(value: number): void;`)}
      ${repeat(depth, () => `(() => { ${calls}`)}
      ${"})();".repeat(depth)}`;
  },
  "members of a member": (size) => `declare const state: any; state${".map".repeat(size)};`,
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
  "alternatives in one expression": (size) =>
    `declare const flag: boolean;
    let picked: object = document.createElement("div");
    ${repeat(size, (index) => `picked = flag ? { getHTML: () => "${index}" } : picked;`)}
    (picked as Element).getHTML();`,
  "custom elements": (size) =>
    repeat(
      size,
      (index) =>
        `class Item${index} extends HTMLElement {
          connectedCallback() { this.getHTML = () => ""; }
        }
        customElements.define("item-${index}", Item${index});
        const item${index} = document.createElement("item-${index}");
        document.body.append(item${index});
        item${index}.getHTML();`,
    ),
  "spreads of each other": (size) =>
    `type Copy = { id: string; getHTML(): string };
    const copy0: Copy = { id: "", getHTML: () => "" };
    ${repeat(size, (index) => `const copy${index + 1}: Copy = { ...copy${index}, id: "" };`)}
    Object.assign(document.createElement("div"), copy${size}).getHTML();`,
  "classes that extend each other": (size) =>
    `class Item0 extends HTMLElement { getHTML() { return ""; } }
    ${repeat(size, (index) => `class Item${index + 1} extends Item${index} {}`)}
    new Item${size}().getHTML();`,
  "writes and reads of one member": (size) =>
    `const element = document.createElement("div");
    ${repeat(size, (index) => `element.getHTML = () => "${index}"; element.getHTML();`)}`,
  "objects with a member of the same name": (size) =>
    repeat(
      size,
      (index) =>
        `const box${index} = { item: document.createElement("div") };
        box${index}.item.getHTML = () => "${index}";
        box${index}.item.getHTML();`,
    ),
  "functions that call each other": (size) =>
    `${copiedPanel}
    ${repeat(
      size,
      (index) =>
        `function call${index}(item: Element, depth: number) {
          if (depth) call${(index + 1) % size}(item, depth - 1);
        }`,
    )}
    call0(panel, 3);
    panel.getHTML();`,
  "getters that call each other": (size) =>
    `const element = document.createElement("div");
    const box: any = {};
    ${repeat(
      size,
      (index) =>
        `Object.defineProperty(box, "key${index}", { get: () => box.key${(index + 1) % size} });`,
    )}
    element.getHTML = box.key0;
    element.getHTML();`,
  "paths that give a variable another value": (size) =>
    `declare const pick: number;
    let element: Element = document.createElement("div");
    ${repeat(
      size,
      (index) =>
        `if (pick === ${index})
          element = Object.assign(document.createElement("p"), { getHTML: () => "" });`,
    )}
    element.getHTML();`,
  "operands of one nested expression": (size) =>
    `declare const pick: number;
    const element: Element = document.createElement("div");
    element.getHTML = () => "";
    const picked = ${repeat(size / 2, (index) => `pick === ${index} ? element :`)} element;
    picked.getHTML();`,
  "objects in one function with as many jumps": (size) =>
    `export async function check(flags: boolean[], tick: () => Promise<void>) {
      ${repeat(
        size,
        (index) =>
          `{ const item = document.createElement("p"); item.getHTML = () => ""; item.getHTML(); }
          if (flags[${index}]) return;
          await tick();`,
      )}
    }`,
  "listeners that read a replaced member": (size) =>
    `${copiedPanel}
    ${repeat(size, (index) => `panel.addEventListener("${index}", () => panel.getHTML());`)}
    panel.dispatchEvent(new Event("1"));`,
  "classes that hear their own event": (size) =>
    repeat(
      size,
      (index) =>
        `export class Slider${index} {
          constructor(private readonly root: HTMLElement) {}
          settle() { this.root.dispatchEvent(new CustomEvent("scrollend")); }
          watch() { this.root.addEventListener("scrollend", () => {}); }
        }`,
    ),
  "members with a key that only a run can tell": (size) =>
    `declare const panels: Record<string, Element>, key: string;
    ${repeat(size, () => `panels[key] = document.body;`)}
    document.body.addEventListener("scrollend", () => {});`,
  "listeners on new elements and aliases of a global beside such keys": (size) =>
    `declare const key: string, sizes: Record<string, number>, run: (value: unknown) => void;
    ${repeat(
      size,
      (index) =>
        `sizes[key + "${index}"] = ${index};
        document.createElement("div").addEventListener("scrollend", () => {});
        const now${index} = Temporal; run(now${index});`,
    )}`,
  "strings made of each other": (size) =>
    `const name0 = "scrollend";
    ${repeat(size, (index) => `const name${index + 1} = name${index} + "scrollend";`)}
    ${repeat(size, () => `document.body.addEventListener("scrollend", () => {});`)}`,
};

beforeAll(async () => {
  // V8 does not count calls of an optimized function.
  // https://github.com/v8/v8/blob/main/src/debug/debug-coverage.cc
  setFlagsFromString("--no-opt");
  setFlagsFromString("--no-maglev");
  session.connect();
  await session.post("Profiler.enable");
  await session.post("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await measure("structuredClone(document.body.getHTML());");
});

afterAll(() => session.disconnect());

describe("work per run", () => {
  async function blocksFor(fileCount: number, available: number) {
    const root = await fs.mkdtemp(join(os.tmpdir(), "baseline-js-run-"));
    try {
      await Promise.all(
        Array.from({ length: fileCount }, (_, index) =>
          fs.writeFile(join(root, `file${index}.js`), "export const id = 1;"),
        ),
      );
      const detector = { preset: "auto" };
      const options = { available, includeWebApis: detector, includeJsBuiltins: detector };
      const eslint = new ESLint({
        cwd: root,
        overrideConfigFile: true,
        overrideConfig: {
          plugins: { "baseline-js": { rules: plugin.rules } },
          rules: { "baseline-js/use-baseline": ["error", options] },
        },
      });
      await takeExecutedBlocks();
      expect(await eslint.lintFiles(["."])).toHaveLength(fileCount);
      return await takeExecutedBlocks();
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }

  it("reads the options and the data once for all files", async () => {
    // Each run has a target of its own, so neither can use what the other prepared.
    const ten = await blocksFor(10, 1901);
    const twenty = await blocksFor(20, 1902);
    expect(twenty - ten).toBeLessThan(ten / 4);
  });
});

describe("work per file", () => {
  const sizes = [100, 200, 400];

  it.each(Object.keys(programs))("does not rise for each of the %s", async (name) => {
    const empty = await measure("");
    const found = [];
    for (const size of sizes) found.push(await measure(programs[name](size)));
    for (const key of ["blocks", "checkerCalls"] as const) {
      const work = [empty, ...found].map((it) => it[key]);
      const rises = sizes.map((size, i) => (work[i + 1] - work[i]) / (size - (sizes[i - 1] ?? 0)));
      // A bound can end the work for a longer program early.
      expect(rises[2]).toBeLessThanOrEqual(1.25 * Math.max(rises[0], rises[1]));
    }
    expect(found[0].blocks).toBeGreaterThan(empty.blocks);
  });

  it.each([
    ["a read of a member that no feature has", "state.itemTotal;", 30],
    ["a call of a function that the file declares", "track(state);", 25],
    ["a construction of a class that the file declares", "new Item(state);", 25],
    ["a string", 'track("text");', 30],
    ["a regular expression", "track(/text/);", 40],
  ])("needs few steps for %s", async (_name, line, limit) => {
    const steps = async (size: number) => {
      const { blocks } = await measure(`declare const state: { itemTotal: number };
        declare function track(value: unknown): void;
        declare class Item { constructor(value: unknown); }
        ${repeat(size, () => line)}`);
      return blocks;
    };
    expect(((await steps(200)) - (await steps(100))) / 100).toBeLessThanOrEqual(limit);
  });

  it("does not look up every member when a generic key can name an unrelated field", async () => {
    const { checkerCalls } = await measure(`
      type Panel = HTMLElement & { itemTotal: number };
      export function read<K extends keyof Panel>(panel: Panel, key: K) {
        return panel[key];
      }`);
    // Resolving the key and its constraint takes a few calls. HTMLElement has hundreds of members.
    expect(checkerCalls).toBeLessThan(20);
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
