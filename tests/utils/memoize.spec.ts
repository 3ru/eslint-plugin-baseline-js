import { expect, it } from "vitest";
import { once } from "../../src/rules/feature-usage/memoize";

it("retries a failed computation and caches even an undefined result", () => {
  let calls = 0;
  const get = once(() => {
    calls++;
    if (calls === 1) throw new Error("unavailable");
    return undefined;
  });
  expect(get).toThrow("unavailable");
  expect(get()).toBeUndefined();
  expect(get()).toBeUndefined();
  expect(calls).toBe(2);
});
