import { describe, expect, it } from "vitest";
import { element, nativeLines, reportedLines, restore } from "./utils/native-calls";

/** A function that no call expression names, code that runs it, and like code that does not. */
const implicitCalls: Record<string, { define: string; runs: string; rests: string }> = {
  "a template": {
    define: `const box = { toString() { ${restore} return ""; } };`,
    runs: `void \`\${box}\`;`,
    rests: `void \`\${typeof box}\`;`,
  },
  "a sum": {
    define: `const box = { toString() { ${restore} return ""; } };`,
    runs: 'void ("" + box);',
    rests: "void (1 + 1);",
  },
  "an array in a text": {
    define: `const box = { toString() { ${restore} return ""; } };`,
    runs: 'void ("" + [[box]]);',
    rests: "void [[box]];",
  },
  "a joined array": {
    define: `const box = { toString() { ${restore} return ""; } };`,
    runs: '["a", box].join();',
    rests: '["a", box].concat("b");',
  },
  "a sorted array": {
    define: `const box = { toString() { ${restore} return ""; } };`,
    runs: '["a", box].sort();',
    rests: '["a", box].sort(() => 0);',
  },
  "a position in an array": {
    define: `const box: any = { valueOf() { ${restore} return 1; } };`,
    runs: "[1, 2].slice(box);",
    rests: "[1, 2].push(box);",
  },
  "a comparison": {
    define: `const box: unknown = { valueOf() { ${restore} return 1; } };`,
    runs: "void (box == 1);",
    rests: "void (box === 1);",
  },
  "a numeric operator": {
    define: `const box: any = { [Symbol.toPrimitive]() { ${restore} return 1; } };`,
    runs: "void -box;",
    rests: "void !box;",
  },
  "a computed key": {
    define: `const box: any = { toString() { ${restore} return "id"; } };`,
    runs: "void { id: 1 }[box as string];",
    rests: "void { box };",
  },
  "an attribute that takes a string": {
    define: `const box: any = { toString() { ${restore} return ""; } };`,
    runs: "document.body.title = box;",
    rests: "document.body.title = '';",
  },
  "an inherited method": {
    define: `class Label { toString() { ${restore} return ""; } } class Tip extends Label {}`,
    runs: `void \`\${new Tip()}\`;`,
    rests: "void new Tip();",
  },
  "a serialization": {
    define: `const box = { toJSON() { ${restore} } };`,
    runs: "JSON.stringify({ list: [box] });",
    rests: 'JSON.stringify({ list: ["box"] });',
  },
  "an accessor that a serialization reads": {
    define: `const box = { get id() { ${restore} return 1; } };`,
    runs: "JSON.stringify(box);",
    rests: "JSON.stringify(Object.keys(box));",
  },
  "an accessor that a clone reads": {
    define: `const box = { get id() { ${restore} return 1; } };`,
    runs: "structuredClone([box]);",
    rests: "structuredClone([1]);",
  },
  "an instance check": {
    define: `class Kind { static [Symbol.hasInstance](_value: unknown) { ${restore} return true; } }`,
    runs: "void ({} instanceof Kind);",
    rests: "void ({} instanceof Object);",
  },
  "an iteration": {
    define: `const box = { [Symbol.iterator]() { ${restore} return [1][Symbol.iterator](); } };`,
    runs: "for (const item of box) void item;",
    rests: "for (const item of [box]) void item;",
  },
  "a spread": {
    define: `const box = { [Symbol.iterator]() { ${restore} return [1][Symbol.iterator](); } };`,
    runs: "void [...box];",
    rests: "void { ...box };",
  },
  "a pattern": {
    define: `const box = { [Symbol.iterator]() { ${restore} return [1][Symbol.iterator](); } };`,
    runs: "const [first] = box; void first;",
    rests: "const [first] = [box]; void first;",
  },
  "a collection made of an iterable": {
    define: `const box = { *[Symbol.iterator]() { ${restore} yield 1; } };`,
    runs: "void new Set(box);",
    rests: "void new Set([1]);",
  },
  "the end of a loop that leaves an iterator": {
    define: `const box = {
      [Symbol.iterator]: () => ({
        next: () => ({ done: false, value: 1 }),
        return() { ${restore} return { done: true, value: 1 }; },
      }),
    };`,
    runs: "for (const item of box) { void item; break; }",
    rests: "void box;",
  },
  "the end of a block": {
    define: `const box = { [Symbol.dispose]() { ${restore} } };`,
    runs: "{ using held = box; void held; }",
    rests: "{ const held = box; void held; }",
  },
  "an object that is awaited": {
    define: `const later = { then(done: (value: number) => void) { ${restore} done(1); } };`,
    runs: "await later;",
    rests: "await { later };",
  },
  "a mapper": {
    define: `const map = () => { ${restore} return 1; };`,
    runs: "Array.from({ length: 1 }, map);",
    rests: "Array.from([], map);",
  },
  "a replacer": {
    define: `const replacer = () => { ${restore} return ""; };`,
    runs: '"abc".replace("b", replacer);',
    rests: '"abc".replace("z", replacer);',
  },
  "the arguments object": {
    define: "function run(..._all: (() => void)[]) { arguments[0](); }",
    runs: `run(() => { ${restore} });`,
    rests: `run(() => {}, () => { ${restore} });`,
  },
  "a trap of a proxy": {
    define: `const box = new Proxy({ id: 1 }, { set() { ${restore} return true; } });`,
    runs: "box.id = 2;",
    rests: "void box.id;",
  },
  "a handler of an event": {
    define: `const button = document.createElement("button");
      const other = document.createElement("button");
      button.onclick = () => { ${restore} };`,
    runs: "button.click();",
    rests: "other.click();",
  },
  "an object that listens": {
    define: `const target = new EventTarget();
      target.addEventListener("open", { handleEvent() { ${restore} } });`,
    runs: 'target.dispatchEvent(new Event("open"));',
    rests: 'target.dispatchEvent(new Event("close"));',
  },
  "a custom element that enters the document": {
    define: `class Tip extends HTMLElement { connectedCallback() { ${restore} } }
      customElements.define("x-tip", Tip);`,
    runs: "document.body.append(new Tip());",
    rests: "void new Tip();",
  },
  "a custom element that leaves the document": {
    define: `class Tip extends HTMLElement { disconnectedCallback() { ${restore} } }
      customElements.define("x-tip", Tip);`,
    runs: 'document.body.append(document.createElement("x-tip")); document.body.replaceChildren();',
    rests: 'document.createElement("x-tip");',
  },
};

describe.each(Object.entries(implicitCalls))("%s", (_name, { define, runs, rests }) => {
  it.each([
    ["restores the native method where it runs", runs, true],
    ["changes nothing where it does not run", rests, false],
  ])("%s", async (_title, code, isNative) => {
    const program = [element, define, code, `element.getHTML();${isNative ? " // native" : ""}`];
    const source = [...program, "export {};"].join("\n");
    expect(await reportedLines(source)).toEqual(nativeLines(source));
  });
});

const generators: Record<string, string> = {
  "runs up to the next yield": `${element}
function* steps() { yield 1; ${restore} yield 2; }
const run = steps();
element.getHTML();
run.next();
element.getHTML();
run.next();
element.getHTML(); // native`,
  "runs to its end in a loop": `${element}
function* steps() { yield 1; ${restore} }
for (const step of steps()) void step;
element.getHTML(); // native`,
  "stops where a loop leaves it": `${element}
function* steps() { yield 1; ${restore} yield 2; }
for (const step of steps()) { void step; break; }
element.getHTML();`,
  "runs its last block where a loop leaves it": `${element}
function* steps() { try { yield 1; } finally { ${restore} } }
for (const step of steps()) { void step; break; }
element.getHTML(); // native`,
  "gives a pattern no more than it takes": `${element}
function* steps() { yield 1; ${restore} yield 2; }
const [first] = steps();
element.getHTML();
const [one, two] = steps();
element.getHTML(); // native
export { first, one, two };`,
  "passes on the values of another one": `${element}
function* inner() { yield 1; ${restore} }
function* outer() { yield* inner(); }
void [...outer()];
element.getHTML(); // native`,
  "gives the object that it yields": `${element}
function* all() { yield element; }
Reflect.deleteProperty([...all()][0], "getHTML");
element.getHTML(); // native`,
  "makes an object for each request": `function* make() { while (true) yield document.createElement("div"); }
const all = make();
const one: Element = all.next().value!, two: Element = all.next().value!;
one.getHTML = () => "one";
one.getHTML();
two.getHTML(); // native`,
  "gives one object for two requests": `function* give() { if (element.id) { yield element; yield element; } }
${element}
const all = give();
const one: Element = all.next().value!, two: Element = all.next().value!;
one.getHTML = () => "one";
Reflect.deleteProperty(two, "getHTML");
one.getHTML(); // native`,
  "goes on after the caller of a function that waits for it": `const target: Element = document.createElement("div");
async function* steps() { yield 1; target.getHTML = () => "local"; }
async function fill() { for await (const step of steps()) void step; }
void fill();
target.getHTML(); // native`,
  "reads a method before a later write": `const target: Element = document.createElement("div");
function* read() { target.getHTML(); yield 1; } // native
void [...read()];
target.getHTML = () => "local";
target.getHTML();`,
  "keeps the values of its call": `function* read(target: Element) { yield target.getHTML(); }
${element}
void [...read(element)];`,
  "runs when other code asks for a value": `declare function schedule(steps: Iterator<number>): void;
declare function tick(): void;
${element}
function* steps() { yield 1; ${restore} }
schedule(steps());
element.getHTML = () => "local";
element.getHTML();
tick();
element.getHTML(); // native`,
};

describe("a generator", () => {
  it.each(Object.entries(generators))("%s", async (_name, program) => {
    const source = `${program}\nexport {};`;
    expect(await reportedLines(source)).toEqual(nativeLines(source));
  });
});
