import { rm } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import type { CommonRuleOptions } from "../src/config";
import { lintWithBaseline } from "./helpers";
import {
  compatReportedUnder,
  compatYearPolicyMessage,
  reportingPolicyFor,
  reportingPolicyForCompat,
  yearPolicyMessage,
} from "./utils/policy";
import {
  createTypedFixture,
  lintTypedFixture,
  lintTypedPrograms,
  lintTypedSource,
} from "./utils/typed-fixture";

const feature = "focus-events";
const keys = {
  preventScroll: "api.HTMLElement.focus.options_preventScroll_parameter",
  focusVisible: "api.HTMLElement.focus.options_focusVisible_parameter",
};
const available = Math.min(
  ...Object.values(keys).map((key) => reportingPolicyForCompat(feature, key)),
);
const options = {
  available,
  includeWebApis: { preset: "auto", only: [feature] },
} satisfies CommonRuleOptions;

function report(option: keyof typeof keys, year = available) {
  return compatYearPolicyMessage(feature, keys[option], year, `focus({ ${option}: ... })`);
}

describe("[focus-events] HTMLElement.focus options", () => {
  it("checks the final value of each option on an HTML element", async () => {
    const source = [
      'const button = document.createElement("button");',
      "const alias = button;",
      "const settings = { preventScroll: true };",
      "alias.focus(settings);",
      'button["focus"]({ focusVisible: false });',
      "declare const other: FocusOptions;",
      'document.getElementById("item")?.focus({ ...other, ["preventScroll"]: false });',
      "button.focus();",
      "button.focus({});",
      "button.focus({ focusVisible: undefined, preventScroll: void 0 });",
      "button.focus({ ...{ focusVisible: true }, focusVisible: undefined });",
      "button.focus({ preventScroll: true, ...other });",
      "button.focus({ get focusVisible() { return undefined; } });",
      "button.focus({ preventScroll: other.preventScroll });",
      "const changed: FocusOptions = { focusVisible: true };",
      "delete changed.focusVisible;",
      "button.focus(changed);",
    ].join("\n");
    const messages = await lintTypedSource(source, options);
    expect(messages.map(({ line, column, message }) => [line, column, message])).toEqual([
      [4, 1, report("preventScroll")],
      [5, 1, report("focusVisible")],
      [7, 1, report("preventScroll")],
    ]);
  });

  it("skips a custom, uncertain or replaced method", async () => {
    const programs = [
      "const local = { focus(_options: FocusOptions) {} };",
      "declare const local: Pick<HTMLElement, 'focus'>;",
      "declare const local: HTMLElement | { focus(options: FocusOptions): void };",
      "const local = document.createElement('button'); Reflect.set(Object.getPrototypeOf(local), 'fo' + 'cus', () => {}, local);",
      "declare const local: any;",
      "class Widget extends HTMLElement { override focus(_options?: FocusOptions) {} } const local = new Widget();",
      "const local = document.createElement('button'); local.focus = () => {};",
      "const local = document.createElement('button'); local.fo\\u0063us = () => {};",
      "const local = document.createElement('button'); Object.assign(local, { ['fo' + 'cus']() {} });",
      `const local = document.createElement('button'); const end = 'cus'; local[\`fo\${end}\` as 'focus'] = () => {};`,
      "const local = Object.assign(document.createElement('input'), { focus(_options: FocusOptions) {} });",
    ].map((setup) => `${setup}\nlocal.focus({ preventScroll: true, focusVisible: false });`);
    expect((await lintTypedPrograms(programs, options)).flat()).toEqual([]);
  });

  it("checks the frozen prototype on the Reflect.set target", async () => {
    // Tracking Headers.set must not change how the evaluator resolves Reflect.set.
    const year = Math.min(
      reportingPolicyFor(feature),
      reportingPolicyForCompat("fetch", "api.Headers.set"),
    );
    const native = [[7, 9, report("preventScroll", year)]];
    // An external target can intercept the write. The member may be native, but options require proof.
    const possible = [
      [7, 16, yearPolicyMessage(feature, year, "The 'focus' member of HTMLElement instances")],
    ];
    const cases = [
      ["Reflect.set({}, 'fo' + 'cus', mock, button);", []],
      ["Reflect.set(HTMLElement.prototype, 'fo' + 'cus', mock, button);", native],
      ["Reflect.set({}, 'fo' + 'cus', mock, receiver);", native],
      ["Object.freeze(button); Reflect.set({}, 'fo' + 'cus', mock, button);", native],
      ["Reflect.set(source, 'fo' + 'cus', mock, button);", possible],
      ["Reflect.set(Object.create(source), 'fo' + 'cus', mock, button);", possible],
      ["Object.setPrototypeOf(Reflect, { set() {} }); Reflect.set({}, 'focus', mock, button);", []],
      ["Reflect.set = () => true; Reflect.set({}, 'focus', mock, button);", native],
      [
        "Object.defineProperty(Reflect, 'set', { value: () => true }); Reflect.set({}, 'focus', mock, button);",
        native,
      ],
      [
        "Reflect.set({}, 'focus', mock, button); Object.defineProperty(button, 'focus', { writable: false });",
        [],
      ],
      [
        "Object.defineProperty(Object.prototype, 'set', { value: mock }); Reflect.set({}, 'focus', mock, button);",
        [],
      ],
      [
        "Object.defineProperty(Reflect, 'set', Object.create({ value: () => true })); Reflect.set({}, 'focus', mock, button);",
        native,
      ],
      [
        "Object.defineProperty(Object.prototype, 'value', { value: mock }); Object.defineProperty(Reflect, 'set', {}); Reflect.set({}, 'focus', mock, button);",
        native,
      ],
    ] as const;
    const programs = cases.map(
      ([write]) => `const button = document.createElement('button');
        const mock = () => {};
        declare const receiver: object;
        declare const source: Object;
        Object.freeze(HTMLElement.prototype);
        ${write}
        button.focus({ preventScroll: true });`,
    );
    const results = await lintTypedPrograms(programs, {
      available: year,
      includeWebApis: { preset: "auto", only: [feature, "fetch"] },
    });
    for (const [index, [write, expected]] of cases.entries()) {
      const reports = results[index]
        .filter(({ message }) => message.includes(`Feature ID: ${feature}.`))
        .map(({ line, column, message }) => [line, column, message]);
      expect(reports, write).toEqual(expected);
    }
  });

  it("reports one applicable option per call in typed JavaScript and respects opt-outs", async () => {
    const source = [
      'const control = document.querySelector("button");',
      "/** @type {HTMLElement} */ (control).focus({preventScroll: true, focusVisible: false});",
      "window.focus({preventScroll: true});",
    ].join("\n");
    expect(await lintWithBaseline(source, available, { sourceType: "module" }, options)).toEqual(
      [],
    );

    const fixture = await createTypedFixture(source, { sample: "sample.js" });
    try {
      async function reports(overrides: CommonRuleOptions) {
        const messages = await lintTypedFixture(fixture, { ...options, ...overrides });
        return messages.map(({ line, message }) => [line, message]);
      }
      expect(await reports({})).toEqual([[2, report("preventScroll")]]);
      expect(await reports({ ignoreFeatures: [keys.preventScroll] })).toEqual([
        [2, report("focusVisible")],
      ]);
      const year = reportingPolicyForCompat(feature, keys.focusVisible) + 1;
      expect(await reports({ available: year, ignoreFeatures: [keys.preventScroll] })).toHaveLength(
        compatReportedUnder(feature, keys.focusVisible, year) ? 1 : 0,
      );
      expect(await reports({ ignoreFeatures: [feature] })).toEqual([]);
      expect(await reports({ ignoreNodeTypes: ["CallExpression"] })).toEqual([]);
      expect(await reports({ includeWebApis: { preset: "safe" } })).toEqual([]);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});
