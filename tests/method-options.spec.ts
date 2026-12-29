import { Linter } from "eslint";
import { expect, it, vi } from "vitest";
import { getMethodOptions } from "../src/util/ast";

it("checks for eval once per scope when following single-use options", () => {
  const code = `{
    const first = { priority: "high" };
    const second = { priority: "low" };
    fetch("/", first);
    fetch("/", second);
  } {
    const first = { priority: "high" };
    function change() { eval("delete first.priority"); }
    fetch("/", first);
  }`;
  const linter = new Linter();
  expect(linter.verify(code, {})).toEqual([]);
  const source = linter.getSourceCode();
  const found = [];
  for (const block of source.ast.body) {
    if (block.type !== "BlockStatement") continue;
    const scope = source.getScope(block);
    const { through } = scope;
    const read = vi.fn(() => through);
    Object.defineProperty(scope, "through", { get: read });
    for (const node of block.body) {
      if (node.type === "ExpressionStatement" && node.expression.type === "CallExpression")
        found.push(!!getMethodOptions(node.expression, 1, source));
    }
    expect(read).toHaveBeenCalledTimes(1);
  }
  expect(found).toEqual([true, true, false]);
});
