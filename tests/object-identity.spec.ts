import { describe, it } from "vitest";
import { expectNativeCalls } from "./utils/native-calls";

const create = 'document.createElement("div")';

/** Programs that make several objects at one place and give one of them its own method. */
describe("objects that one place makes", () => {
  it.each([
    ["a loop over a list", `for (const _ of [1, 2]) all.push(${create});`],
    ["a call for each element", `[1, 2].forEach(() => { all.push(${create}); });`],
    ["a loop that calls a function", "for (const _ of [1, 2]) all.push(make());"],
  ])("differ in %s", async (_name, fill) => {
    await expectNativeCalls(`const make = (): Element => ${create};
const all: Element[] = [];
${fill}
all[0].getHTML = () => "mine";
all[0].getHTML();
all[1].getHTML(); // native
make();`);
  });

  it("differ in the variables that a loop writes", async () => {
    await expectNativeCalls(`let first: Element | undefined;
let last: Element = document.body;
for (const _ of [1, 2, 3]) {
  last = ${create};
  first ??= last;
}
first!.getHTML = () => "mine";
first!.getHTML();
last.getHTML(); // native`);
  });

  it("are the same in every pass if the loop does not make them", async () => {
    await expectNativeCalls(`const el: Element = ${create};
const all: Element[] = [];
for (const _ of [1, 2]) all.push(el);
all[0].getHTML = () => "mine";
all[1].getHTML();
el.getHTML();`);
  });
});

it("gives each pass of a loop its own variables", async () => {
  await expectNativeCalls(`const plain: Element = ${create};
const changed: Element = ${create};
changed.getHTML = () => "mine";
const readers: (() => string)[] = [];
for (const el of [plain, changed]) {
  readers.push(() => el.getHTML()); // native
}
readers[0]();
const others: (() => string)[] = [];
for (const el of [plain, changed]) {
  others.push(() => el.getHTML());
}
others[1]();`);
});

describe("two elements that come from elsewhere", () => {
  const change = 'all[0].getHTML = () => "mine"; all[0].getHTML();';
  const restore = 'Reflect.deleteProperty(all[1], "getHTML");';

  it("can be one element", async () => {
    await expectNativeCalls(`export function show(...all: [Element, Element]) {
  ${change}
  ${restore}
  all[0].getHTML(); // native
}`);
  });

  it("are two if the file makes one of them", async () => {
    await expectNativeCalls(`export function show(given: Element) {
  const all: [Element, Element] = [${create}, given];
  ${change}
  ${restore}
  all[0].getHTML();
}`);
  });
});

describe("an attribute that the platform can give another object", () => {
  const lines = (between: string, mark = "") => `const root: Element = ${create};
root.append(${create}, ${create});
root.firstElementChild!.getHTML = () => "mine";
root.firstElementChild!.getHTML();
${between}
root.firstElementChild!.getHTML();${mark}`;

  it.each(["root.firstElementChild!.remove();", 'root.firstElementChild!.outerHTML = "<b></b>";'])(
    "may have changed after %s",
    async (change) => {
      await expectNativeCalls(lines(change, " // native"));
    },
  );

  it("keeps its object while only the program runs", async () => {
    await expectNativeCalls(lines("const total = [1, 2].map((it) => it * 2);"));
  });

  it("keeps its object if it always has one", async () => {
    await expectNativeCalls(`document.body.getHTML = () => "mine";
document.body.append(${create});
document.body.getHTML();`);
  });
});
