import { describe, it } from "vitest";
import {
  expectNativeCalls,
  expectNativeCallsInScript,
  expectNativeUses,
} from "./utils/native-calls";

describe("a platform value that the program puts back", () => {
  const replaced = `const saved = Object.groupBy; // native
Object.groupBy = () => ({});
`;
  const call = 'Object.groupBy([1], () => "a");';

  it.each([
    "Object.groupBy = saved;",
    "Object.groupBy = saved.bind(Object);",
    "const box = { saved }; Object.groupBy = box.saved;",
    "const { kept = saved } = {}; Object.groupBy = kept;",
    "const give = () => saved; Object.groupBy = give();",
    "Object.assign(Object, { groupBy: saved });",
    'Object.defineProperty(Object, "groupBy", { value: saved });',
    'Object.defineProperty(Object, "groupBy", { get: () => saved });',
  ])("is the platform's again after %s", (restore) => {
    expectNativeCallsInScript("array-group", `${replaced}${restore}\n${call} // native`);
  });

  it.each(["", "Object.groupBy = Object.keys;", "Object.keys = saved;"])(
    "stays replaced after %j",
    (statement) => {
      expectNativeCallsInScript("array-group", `${replaced}${statement}\n${call}`);
    },
  );

  it("stays replaced by a function that calls it", () => {
    expectNativeCallsInScript(
      "array-group",
      `const saved = Object.groupBy;
Object.groupBy = (...args) => saved(...args); // native
${call}`,
    );
  });

  it("belongs to the platform on every object that has it", async () => {
    await expectNativeCalls(`declare const el: HTMLElement;
declare const other: HTMLElement;
const { getHTML } = document.body; // native
el.getHTML = () => "mine";
el.getHTML();
el.getHTML = getHTML.bind(other);
el.getHTML(); // native
el.getHTML = () => "mine";
el.getHTML();`);
  });
});

describe("the data of a platform object", () => {
  it.each([
    "entry.toJSON()",
    "JSON.parse(JSON.stringify(entry))",
    "structuredClone(entry.toJSON())",
    "JSON.parse(JSON.stringify(entry.toJSON()))",
    "{ ...entry.toJSON(), page: location.href }",
    "JSON.parse(JSON.stringify({ entry })).entry",
    "JSON.parse(JSON.stringify([entry]))[0]",
  ])("stays the platform's in %s", async (data) => {
    await expectNativeUses(
      "resource-timing",
      `declare const entry: PerformanceResourceTiming;
const saved: PerformanceResourceTiming = ${data};${data.includes("toJSON()") ? " // native" : ""}
saved.responseStatus; // native
Object.assign({}, saved).responseStatus; // native
export {};`,
    );
  });

  it("is not in a copy of the object's own properties", async () => {
    await expectNativeUses(
      "resource-timing",
      `declare const entry: PerformanceResourceTiming;
declare function register(value: object): void;
Object.assign({}, entry).responseStatus;
register(entry);
Object.assign({}, entry).responseStatus;
const page = Object.assign({}, entry, { page: "x" });
page.responseStatus;
entry.responseStatus; // native
export {};`,
    );
  });

  it("goes through the setter of an attribute with the same name", async () => {
    await expectNativeUses(
      "input-color-alpha",
      `declare const input: HTMLInputElement;
declare const settings: CanvasRenderingContext2DSettings;
Object.assign(input, settings).alpha; // native
Object.assign({}, settings).alpha;
settings.alpha;
export {};`,
    );
  });

  it("does not hide what a callback of JSON does", async () => {
    await expectNativeCalls(`const el: Element = document.createElement("div");
JSON.stringify({ a: 1 }, (_key, value) => { el.getHTML = () => "mine"; return value; });
el.getHTML();
JSON.parse("[1]", (_key, value) => { delete (el as Partial<Element>).getHTML; return value; });
el.getHTML(); // native`);
  });
});
