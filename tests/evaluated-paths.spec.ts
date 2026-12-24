import { it } from "vitest";
import { expectNativeCalls } from "./utils/native-calls";

it("keeps the method of an object that a branch makes", async () => {
  await expectNativeCalls(`declare const flag: boolean;
let el: Element;
if (flag) {
  el = document.createElement("div");
  el.getHTML = () => "a";
} else {
  el = document.createElement("p");
  el.getHTML = () => "b";
}
el.getHTML();
if (flag) {
  el = document.createElement("div");
} else {
  el = document.createElement("p");
  el.getHTML = () => "b";
}
el.getHTML(); // native`);
});

it("runs a catch block for a throw behind a condition", async () => {
  await expectNativeCalls(`declare const flag: boolean;
const el: Element = document.createElement("div");
el.getHTML = () => "mine";
try {
  if (flag) throw 1;
} catch {
  el.getHTML();
  delete (el as Partial<Element>).getHTML;
}
el.getHTML(); // native`);
});
