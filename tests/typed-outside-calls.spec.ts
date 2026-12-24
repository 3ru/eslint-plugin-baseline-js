import { promises as fs } from "node:fs";
import { describe, expect, it } from "vitest";
import type { CommonRuleOptions } from "../src/config";
import { element, nativeLines, reportedLines, restore } from "./utils/native-calls";
import { reportingPolicyFor } from "./utils/policy";
import { createTypedFixture, lintTypedFixture } from "./utils/typed-fixture";

const install = 'element.getHTML = () => "local";';

/** Ways to give a function to code that is not visible. The function can run during `fire()`. */
const givers: Record<string, string> = {
  "an argument": "register(undo);",
  "a bound function": "register(undo.bind(null));",
  "a member of an argument": "register({ onClose: undo });",
  "a member of a variable": "const options = { onClose: undo }; register(options);",
  "an element of an argument": "register([undo]);",
  "an object of a class that is not visible": "new Dialog({ onClose: undo });",
  "a method that such a class can call":
    "class View extends Dialog { update() { undo(); } } void new View({});",
  "a member of an object that is not visible": "bus.onClose = undo;",
  "a decorator": "class Panel { @handler reset() { undo(); } } void Panel;",
  "a template tag": "html`<button onclick=${undo}>`;",
};

describe.each(Object.entries(givers))("a function given away as %s", (_name, give) => {
  it("runs when other code runs, and not before", async () => {
    const source = `declare function register(value: unknown): void;
declare function fire(): void;
declare function handler(...values: unknown[]): any;
declare function html(...values: unknown[]): void;
declare class Dialog { constructor(options: object); }
declare const bus: { onClose?: () => void };
${element}
const undo = () => { ${restore} };
${give}
${install}
element.getHTML();
fire();
element.getHTML(); // native
export {};`;
    expect(await reportedLines(source)).toEqual(nativeLines(source));
  });
});

/** Places that a function can come back from, so that no call names it. */
const stores: Record<string, string> = {
  "a map": 'const acts = new Map([["undo", undo]]); acts.get("undo")!();',
  "a set": "const acts = new Set([undo]); acts.forEach((act) => act());",
  "a record with an unknown key": "const acts = { undo }; acts[key]();",
  "a list with an unknown index": "const acts = [undo, () => {}]; acts[at]();",
  "an object made of entries": 'const acts = Object.fromEntries([["undo", undo]]); acts.undo();',
  "an accessor with an unknown name":
    "const acts: any = {}; Object.defineProperty(acts, key, { get: undo }); void acts[key];",
  "a list that gives its last element": "const acts = [undo]; acts.pop()!();",
  "a promise": "(await Promise.resolve(undo))();",
  "a symbol": "const act = Symbol(); const acts = { [act]: undo }; acts[act]();",
};

describe.each(Object.entries(stores))("a function that comes back from %s", (_name, call) => {
  it("can run there", async () => {
    const source = `declare const key: "undo", at: number;
${element}
const undo = () => { ${restore} };
element.getHTML();
${call}
element.getHTML(); // native
export {};`;
    expect(await reportedLines(source)).toEqual(nativeLines(source));
  });
});

/** Ways to publish a function that the file itself calls with an element that has its own method. */
const show = "const show = (target: Element) => target.getHTML();";
const published: Record<string, string> = {
  "a name": `${show} // native\nexport { show };`,
  "a member of an object": `${show} // native\nconst api = { show };\nexport default api;`,
  "an element of a list": `${show} // native\nexport const plugins = [show];`,
  "a member of a frozen object": `${show} // native\nexport const api = Object.freeze({ show });`,
  "a value of a map": `${show} // native\nexport const api = new Map([["show", show]]);`,
  "a bound function": `${show} // native\nexport const bound = show.bind(null);`,
  "a global": `${show} // native\n(globalThis as any).show = show;`,
  "the result of a function": `${show} // native\nexport const make = () => ({ show });`,
  "a variable that gets it later": `${show} // native\nexport let api = () => "";\napi = () => show(document.body);`,
  "a method of a class": `export class View { show(target: Element) { return target.getHTML(); } } // native
const { show } = new View();`,
  "a method of an instance": `class View { show(target: Element) { return target.getHTML(); } } // native
export const view = new View();
const { show } = view;`,
};

describe("a function that a file publishes", () => {
  it.each(Object.entries(published))("can get another element as %s", async (_name, code) => {
    const source = `${element}\n${code}\nshow(element);\nexport {};`;
    expect(await reportedLines(source)).toEqual(nativeLines(source));
  });

  it.each([
    ["an object", "const api = { show(target: Element) { return target.getHTML(); } };"],
    [
      "a class",
      "class Api { show(target: Element) { return target.getHTML(); } }\nconst api = new Api();",
    ],
    ["a static method", "class api { static show(target: Element) { return target.getHTML(); } }"],
  ])("gets only the elements of the file while %s stays private", async (_name, code) => {
    expect(
      await reportedLines(`${element}\n${code}\nexport const text = api.show(element);`),
    ).toEqual([]);
  });
});

it("counts the globals of a script as published", async () => {
  const fixture = await createTypedFixture(
    `${element}\nfunction show(target: Element) { return target.getHTML(); }\nshow(element);`,
  );
  const options: CommonRuleOptions = {
    available: reportingPolicyFor("gethtml"),
    includeWebApis: { preset: "type-aware", only: ["gethtml"] },
  };
  try {
    const linesIn = async (sourceType: "module" | "script") =>
      (await lintTypedFixture(fixture, options, sourceType)).map(({ line }) => line);
    expect(await linesIn("module")).toEqual([]);
    expect(await linesIn("script")).toEqual([2]);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

const turns: Record<string, string> = {
  "a listener can run while the file waits": `${element}
document.body.addEventListener("click", () => { ${restore} });
element.getHTML();
await fetch("/");
element.getHTML(); // native`,
  "a listener counts from the statement that adds it": `declare function register(value: unknown): void;
declare function fire(): void;
${element}
const button = document.createElement("button");
register(() => { button.click(); });
fire();
${install}
fire();
element.getHTML();
button.addEventListener("click", () => { ${restore} });
fire();
element.getHTML(); // native`,
  "an exported function can run while another one waits": `${element}
export function hide() { ${restore} }
export async function show() {
  ${install}
  element.getHTML();
  await fetch("/");
  element.getHTML(); // native
}`,
  "a reader can run while the native method is back": `${element}
export async function pause() {
  ${restore}
  await fetch("/");
  ${install}
}
export const read = () => element.getHTML(); // native`,
  "each call has its own element": `export async function render() {
  const box: Element = document.createElement("div");
  box.getHTML = () => "local";
  await fetch("/");
  box.getHTML();
  Reflect.deleteProperty(box, "getHTML");
}
export function reset(box: Element) { Reflect.deleteProperty(box, "getHTML"); }`,
  "an exported function does not run between two statements": `declare function log(text: string): void;
${element}
export function hide() { ${restore} }
log("x");
element.getHTML();`,
  "a function that stays in the file does not run on its own": `declare function fire(): void;
${element}
const undo = () => { ${restore} };
undo();
[1].forEach(() => undo());
${install}
fire();
element.getHTML();`,
};

describe("the time of a call", () => {
  it.each(Object.entries(turns))("%s", async (_name, program) => {
    const source = `${program}\nexport {};`;
    expect(await reportedLines(source)).toEqual(nativeLines(source));
  });
});
