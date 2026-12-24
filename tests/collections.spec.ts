import { describe, it } from "vitest";
import { expectNativeCalls } from "./utils/native-calls";

const declare = `const el: Element = document.createElement("div");
const other: Element = document.createElement("p");`;

/** Ways to put `el` into a collection, and an expression that takes it out again. */
const trips: Record<string, readonly [put: string, take: string]> = {
  "an array": ["const list = [el];", "list.at(-1)!"],
  "a long array": [`const list = [el${", null".repeat(40)}] as const;`, "list[0]"],
  "an array that grows": ["const list: Element[] = []; list.unshift(el);", "list[0]"],
  "an array that a method copies": [
    "const list = [other].concat([el]).slice(1).filter(Boolean).map((it) => it);",
    "list.pop()!",
  ],
  "an array that a callback searches": ["const list = [el];", "list.find(() => true)!"],
  "an array that a callback folds": ["const list = [el];", "list.reduce((first) => first)"],
  "an array of arguments": ["const list = Array.of(el);", "list[0]"],
  "the rest of a pattern": ["const [, ...rest] = [other, el];", "rest[0]"],
  "a map": ['const map = new Map([["el", el]]);', 'map.get("el")!'],
  "a map that grows": [
    'const map = new Map<string, Element>(); map.set("el", el);',
    'map.get("el")!',
  ],
  "the keys of a map": ["const map = new Map([[el, 1]]);", "[...map.keys()][0]"],
  "a set": ["const set = new Set([el]);", "[...set][0]"],
  "a weak map": [
    "const key = {}; const map = new WeakMap<object, Element>(); map.set(key, el);",
    "map.get(key)!",
  ],
  "a weak reference": ["const ref = new WeakRef(el);", "ref.deref()!"],
  "an object made of entries": ['const box = Object.fromEntries([["el", el] as const]);', "box.el"],
  "an object with a symbol": ["const key = Symbol(); const box = { [key]: el };", "box[key]"],
  "an object with a computed name": [
    'const key = "el"; const box: Record<string, Element> = { [key]: el };',
    "box.el",
  ],
  "the results of promises": ["const [same] = await Promise.all([el, other]);", "same"],
};

describe.each(Object.entries(trips))("an element from %s", (_name, [put, take]) => {
  it("has the method that the program gave it", async () => {
    await expectNativeCalls(`${declare}
${put}
${take}.getHTML = () => "mine";
el.getHTML();
other.getHTML(); // native
export {};`);
  });

  it("has the native method after a delete", async () => {
    await expectNativeCalls(`${declare}
el.getHTML = () => "mine";
${put}
Reflect.deleteProperty(${take}, "getHTML");
el.getHTML(); // native
export {};`);
  });
});

describe("a collection with several elements", () => {
  it("may give each of them when the position is not known", async () => {
    await expectNativeCalls(`${declare}
declare const at: number;
const list = [el, other];
el.getHTML = () => "mine";
other.getHTML = () => "mine";
el.getHTML();
delete (list[at] as Partial<Element>).getHTML;
el.getHTML(); // native
other.getHTML(); // native`);
  });

  it("gives one that keeps what the program writes through the same name", async () => {
    await expectNativeCalls(`${declare}
declare const wanted: string;
const found = [el, other].find((it) => it.id === wanted)!;
found.getHTML = () => "mine";
found.getHTML();
el.getHTML(); // native
delete (el as Partial<Element>).getHTML;
delete (other as Partial<Element>).getHTML;
found.getHTML(); // native`);
  });

  it("forgets an element that it no longer has", async () => {
    await expectNativeCalls(`${declare}
const map = new Map([["it", el]]);
el.getHTML = () => "mine";
map.get("it")!.getHTML();
map.set("it", other);
map.get("it")!.getHTML(); // native`);
  });
});

describe("an element that a loop makes and an earlier pass keeps", () => {
  it("is another one than the element of the current pass", async () => {
    await expectNativeCalls(`declare const count: number;
let previous: Element | undefined;
for (let i = 0; i < count; i++) {
  const current: Element = document.createElement("div");
  if (previous) previous.getHTML = () => "mine";
  current.getHTML(); // native
  previous = current;
}`);
  });

  it("has what the loop gave to every element", async () => {
    await expectNativeCalls(`declare const names: string[];
const all: Element[] = [];
for (const name of names) {
  const current: Element = document.createElement(name);
  current.getHTML = () => "mine";
  current.getHTML();
  all.push(current);
}
for (const each of all) each.getHTML();
document.createElement("p").getHTML(); // native`);
  });
});
