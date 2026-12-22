import { describe, expect, it, vi } from "vitest";
import { lintTypedCopyDiagnostics } from "./utils/typed-copy-diagnostics";

vi.setConfig({ testTimeout: 60_000 });

/** Each program calls a replaced method and the native one. The comments mark the native calls. */
const programs: Record<string, string> = {
  "a write to a variable": `const box: Element = document.createElement("div");
box.getHTML = () => "local";
box.getHTML();
document.createElement("div").getHTML(); // native`,
  "a copy": `const copy = Object.assign(document.createElement("div"), { getHTML: () => "local" });
copy.getHTML();
Reflect.deleteProperty(copy, "getHTML");
document.createElement("div").getHTML(); // native`,
  "a helper": `function replace(target: Element) { target.getHTML = () => "local"; }
const [left, right]: Element[] = [document.createElement("div"), document.createElement("div")];
replace(left);
left.getHTML();
right.getHTML(); // native`,
  "a class": `class View {
  readonly root: Element = document.createElement("div");
  constructor() { this.root.getHTML = () => "local"; }
  render() { return this.root.getHTML(); }
}
new View().render();
export const read = (target: Element) => target.getHTML(); // native`,
  "an exported function": `export function render() {
  const box: Element = document.createElement("div");
  box.getHTML = () => "local";
  box.getHTML();
  document.createElement("div").getHTML(); // native
}`,
};

/** Statements that never get an object of the programs. A native call of their own has a mark too. */
const unrelated: Record<string, string> = {
  "a write to another element": 'document.createElement("p").getHTML = () => "other";',
  "an accessor on another element":
    'Object.defineProperty(document.createElement("p"), "getHTML", { get: () => () => "other" });',
  "a function that restores its parameter":
    "export function reset(item: Element) { item.getHTML = Element.prototype.getHTML; } // native",
  "a function that deletes any member of its parameter":
    "export function clear(item: any, key: string) { delete item[key]; delete item.getHTML; }",
  "a class with a method of the name":
    'class Doc { getHTML() { return "doc"; } } new Doc().getHTML();',
  "a prototype of a class in the file":
    'class Tip extends HTMLElement {} Tip.prototype.getHTML = () => "tip";',
  "a loop that calls a function many times": `const helper = (value: number) => value + 1;
for (const value of [1, 2, 3]) { ${"helper(value);".repeat(60)} }`,
  "functions that call each other": `function even(value: number): boolean { return value === 0 || odd(value - 1); }
function odd(value: number): boolean { return value !== 0 && even(value - 1); }
even(9);`,
  "a generator": "function* numbers() { yield 1; yield 2; } console.log(...numbers());",
  "a long list": `console.log([${"0, ".repeat(400)}]);`,
};

const nativeLines = (source: string) =>
  source.split("\n").flatMap((line, index) => (line.includes("// native") ? [index + 1] : []));

async function reportedLines(source: string) {
  return (await lintTypedCopyDiagnostics(source)).map(([line]) => line);
}

describe.each(Object.entries(programs))("%s", (_name, program) => {
  it("reports the native calls", async () => {
    expect(await reportedLines(program)).toEqual(nativeLines(program));
  });

  it.each(Object.entries(unrelated))("does not depend on %s", async (_statement, code) => {
    const source = `${program}\n${code}`;
    expect(await reportedLines(source)).toEqual(nativeLines(source));
  });
});

describe("programs that do the same", () => {
  const body = `const box: Element = document.createElement("div");
const other: Element = document.createElement("div");
box.getHTML = () => "local";
box.getHTML();
other.getHTML(); // native`;
  const line = (text: string, replacement: string) => body.replace(text, () => replacement);

  it.each([
    ["other names", body.replaceAll("box", "first").replaceAll("other", "second")],
    ["a function that runs once", `(function () {\n${body}\n})();`],
    ["an async function that runs once", `void (async () => {\n${body}\n})();`],
    ["a block", `{\n${body}\n}`],
    ["a loop that runs once", `do {\n${body}\n} while (false);`],
    ["a try block", `try {\n${body}\n} finally { console.log("done"); }`],
    ["a function expression", line('() => "local"', 'function () { return "local"; }')],
    ["a named function", line('() => "local"', "local; function local() { return 'local'; }")],
    [
      "a block around the write",
      line('box.getHTML = () => "local";', '{ box.getHTML = () => "local"; }'),
    ],
    ["brackets", line("box.getHTML();", 'box["getHTML"]();')],
    ["an alias of the object", line("box.getHTML = ", "const same = box; same.getHTML = ")],
    ["one declaration", line(";\nconst other: Element", ",\n  other: Element")],
    ["a later declaration", line('"div");\nconst other', '"div");\n\nconst other')],
  ])("gives the same answers with %s", async (_change, source) => {
    expect(await reportedLines(source)).toEqual(nativeLines(source));
  });
});
