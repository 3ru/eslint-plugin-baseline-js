import { describe, it } from "vitest";
import { expectNativeCalls } from "./utils/native-calls";

const declare = 'const el: Element = document.createElement("div");';

describe("a member under a computed name", () => {
  it.each([
    "for (const key in extra) (el as any)[key] = extra[key];",
    "for (const key in extra) if (Object.hasOwn(extra, key)) (el as any)[key] = extra[key];",
    "for (const key of Object.keys(extra)) (el as any)[key] = extra[key];",
    "for (const [key, value] of Object.entries(extra)) (el as any)[key] = value;",
    'for (const [key, value] of new Map([["getHTML", extra.getHTML]])) (el as any)[key] = value;',
    'const key = "getHTML".slice(0, 3) + "getHTML".slice(3); (el as any)[key] = extra.getHTML;',
    'const tail = "HTML"; (el as any)[`get${tail}`] = extra.getHTML; void "getHTML";',
    '(el as any)[["get", "HTML"].join("")] = extra.getHTML; void "getHTML";',
  ])("replaces the native one: %s", async (write) => {
    await expectNativeCalls(`${declare}
const extra: any = { getHTML: () => "mine" };
${write}
el.getHTML();
document.createElement("p").getHTML(); // native`);
  });

  it("may replace it if only a run can tell the name", async () => {
    await expectNativeCalls(`${declare}
declare const key: string;
(el as any)[key] = () => "mine";
el.getHTML(); // native`);
  });

  it("may give it back if only a run can tell the name", async () => {
    await expectNativeCalls(`${declare}
declare const key: string;
el.getHTML = () => "mine";
el.getHTML();
delete (el as any)[key];
el.getHTML(); // native`);
  });

  it("may put another object where the program had one", async () => {
    await expectNativeCalls(`${declare}
declare const key: string;
const state: Record<string, Element> = { current: el };
el.getHTML = () => "mine";
state.current.getHTML();
state[key] = document.createElement("p");
state.current.getHTML(); // native
el.getHTML();`);
  });
});
