import { rm } from "node:fs/promises";
import { describe, expect, it, onTestFinished } from "vitest";
import { reportingPolicyFor, yearPolicyMessage } from "./utils/policy";
import { createTypedFixture, lintTypedFixture } from "./utils/typed-fixture";

describe("typed mode (TypeScript-aware) integration", () => {
  it("reports instance methods and static calls alongside ambient declarations", async () => {
    const fixture = await createTypedFixture(
      `import "./ambient";
      const a: number[] = [1, 2, 3];
      a.findLast(x => x > 0);
      Atomics.waitAsync?.(new Int32Array(new SharedArrayBuffer(4)), 0);`,
      {
        target: "ESNext",
        files: {
          "ambient.d.ts": `declare global {
            interface Array<T> {
              findLast(predicate: (value: T, index: number, array: T[]) => unknown, thisArg?: unknown): T | undefined;
            }
          }
          export {};`,
        },
      },
    );
    onTestFinished(() => rm(fixture.root, { recursive: true, force: true }));

    const features = ["array-findlast", "atomics-wait-async"];
    const messages = await lintTypedFixture(fixture, {
      available: reportingPolicyFor(...features),
      includeJsBuiltins: { preset: "type-aware", only: features },
    });
    expect(messages).toMatchObject([
      { line: 3, message: expect.stringContaining("Feature ID: array-findlast.") },
      { line: 4, message: expect.stringContaining("Feature ID: atomics-wait-async.") },
    ]);
  }, 15000);

  it("emits a year-based Baseline message for a numeric target", async () => {
    const fixture = await createTypedFixture(
      `import "./ambient";
      const a: number[] = [1, 2, 3];
      a.toReversed();`,
      {
        files: {
          "ambient.d.ts": "declare global { interface Array<T> { toReversed(): T[] } } export {};",
        },
      },
    );
    onTestFinished(() => rm(fixture.root, { recursive: true, force: true }));

    const policy = reportingPolicyFor("array-by-copy");
    const messages = await lintTypedFixture(fixture, {
      available: policy,
      includeJsBuiltins: { preset: "type-aware" },
    });
    expect(messages.map(({ message }) => message)).toEqual([
      yearPolicyMessage("array-by-copy", policy, "The 'toReversed' member of Array instances"),
    ]);
  }, 15000);

  it("checks a JSDoc intersection in JavaScript and skips a property the app assigns", async () => {
    const fixture = await createTypedFixture(
      `/** @param {PerformanceNavigationTiming & { notRestoredReasons: unknown }} entry */
      export function read(entry) {
        const reasons = entry.notRestoredReasons;
        /** @type {{ notRestoredReasons: string }} */
        const patch = { notRestoredReasons: "custom" };
        Object.assign(entry, patch).notRestoredReasons;
        return reasons;
      }`,
      { sample: "sample.js" },
    );
    onTestFinished(() => rm(fixture.root, { recursive: true, force: true }));

    const feature = "bfcache-blocking-reasons";
    const messages = await lintTypedFixture(fixture, {
      available: reportingPolicyFor(feature),
      includeWebApis: { preset: "type-aware", only: [feature] },
      includeJsBuiltins: false,
    });
    expect(messages).toMatchObject([
      { line: 3, message: expect.stringContaining("Feature ID: bfcache-blocking-reasons.") },
    ]);
  });
});
