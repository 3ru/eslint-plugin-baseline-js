import { expect, it } from "vitest";
import mapping from "../src/baseline/mapping/syntax";
import type { NamedRule } from "../src/baseline/mapping/types";
import { resolveDelegateRule } from "../src/utils/delegate-resolver";

it("finds each rule that the syntax mapping names", () => {
  const named = Object.values(mapping).flatMap((delegates) =>
    delegates.flatMap((delegate) => (delegate.find ? [] : delegate)),
  );
  expect(new Set(named.map(({ plugin }) => plugin))).toEqual(new Set(["core", "es-x", "self"]));
  for (const delegate of named) {
    expect(resolveDelegateRule(delegate).create, delegate.rule).toBeTypeOf("function");
  }
});

it.each(["core", "es-x", "self"])("stops at a %s rule that does not exist", (plugin) => {
  const delegate = { plugin, rule: "no-such-rule" } as unknown as NamedRule;
  expect(() => resolveDelegateRule(delegate)).toThrow(`${plugin} rule 'no-such-rule'`);
});
