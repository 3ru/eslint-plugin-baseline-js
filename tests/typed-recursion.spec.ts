import { expect, it } from "vitest";
import { element, nativeLines, reportedLines, restore } from "./utils/native-calls";

const patched = 'Object.assign(document.createElement("p"), { getHTML: () => "local" })';

it.each([
  [
    "a function that restores a method after it calls itself",
    `${element}
function walk(node: Element) {
  for (const child of node.children) walk(child);
  if (!node.firstChild) ${restore}
}
walk(document.body);
element.getHTML(); // native`,
  ],
  [
    "a function that calls itself and leaves the method alone",
    `${element}
function walk(node: Element) {
  element.getHTML();
  for (const child of node.children) walk(child);
}
walk(document.body);
element.getHTML();`,
  ],
  [
    "a function that passes its argument on",
    `${element}
function count(node: Element, depth: number): number {
  return depth > 0 ? count(node, depth - 1) : node.getHTML().length;
}
count(element, Math.random());
element.getHTML();`,
  ],
  [
    "a function that passes another object on",
    `${element}
function dump(node: Element): string {
  return node.getHTML() + [...node.children].map((child) => dump(child)).join(""); // native
}
dump(element);`,
  ],
  [
    "a function that swaps its arguments",
    `${element}
function swap(left: Element, right: Element, count: number) {
  left.getHTML(); // native
  if (count > Math.random()) swap(right, left, count - Math.random());
}
swap(element, document.createElement("p"), 1);`,
  ],
  [
    "functions that call each other",
    `${element}
function down(node: Element | null) { if (node) next(node.firstElementChild); }
function next(node: Element | null) { if (node) down(node.nextElementSibling); else ${restore} }
down(document.body);
element.getHTML(); // native`,
  ],
  [
    "a method that calls itself on another object",
    `class Tree {
  children: Tree[] = [];
  constructor(readonly root: Element) {}
  render(): string {
    return this.root.getHTML() + this.children.map((child) => child.render()).join(""); // native
  }
}
const tree = new Tree(${patched});
tree.children.push(new Tree(document.createElement("p")));
tree.render();`,
  ],
  [
    "a method of an async function that calls itself",
    `${element}
async function poll(chance: number): Promise<void> {
  if (chance > Math.random()) ${restore}
  else await poll(Math.random());
}
await poll(0);
element.getHTML(); // native`,
  ],
])("follows %s", async (_name, program) => {
  const source = `${program}\nexport {};`;
  expect(await reportedLines(source)).toEqual(nativeLines(source));
});

it("follows a helper that many exported functions call", async () => {
  const count = 30;
  const views = Array.from(
    { length: count },
    (_, index) => `export function view${index}() {
  const box: Element = document.createElement("div");
  patch(box);
  return box.getHTML();
}`,
  );
  const patch = "function patch(box: Element) { box.getHTML = () => 'local'; }";
  expect(await reportedLines([patch, ...views].join("\n"))).toEqual([]);
});

it("follows many exported functions that wait", async () => {
  const views = Array.from(
    { length: 20 },
    (_, index) =>
      `export async function view${index}() { patch(); await fetch("/"); return element.getHTML(); }`,
  );
  const patch = 'function patch() { element.getHTML = () => "local"; }';
  expect(await reportedLines([element, patch, ...views].join("\n"))).toEqual([]);
});

it("follows calls inside each other, and says less about longer ones", async () => {
  const relay = (size: number, body: string) =>
    [
      `function call0(target: Element) { ${body} }`,
      ...Array.from(
        { length: size },
        (_, index) => `function call${index + 1}(target: Element) { call${index}(target); }`,
      ),
    ].join("\n");
  const programs = (size: number) => [
    `${relay(size, "return target.getHTML();")}\ncall0(${patched});\ncall${size}(document.body);`,
    `${element}\n${relay(size, 'target.getHTML = () => "other";')}\ncall${size}(document.body);\nelement.getHTML();`,
  ];
  for (const size of [10, 24]) {
    const [reads, installs] = programs(size);
    expect(await reportedLines(`${reads}\nexport {};`)).toEqual([1]);
    expect(await reportedLines(`${installs}\nexport {};`)).toEqual([]);
  }
});
