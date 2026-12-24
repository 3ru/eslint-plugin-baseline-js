import { promises as fs } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { reportingPolicyFor, yearPolicyMessage } from "./helpers";
import { compatYearPolicyMessage } from "./utils/policy";
import {
  createTypedFixture,
  lintTypedFixture,
  lintTypedSource,
  type TypedFixture,
} from "./utils/typed-fixture";

describe("typed member ownership", () => {
  let fixture: TypedFixture;

  beforeAll(async () => {
    fixture = await createTypedFixture("new WeakRef(WeakRef).deref();");
  });

  afterAll(async () => {
    await fs.rm(fixture.root, { recursive: true, force: true });
  });

  it("preserves a receiver construction and a separate bare global argument", async () => {
    const featureId = "weak-references";
    const available = reportingPolicyFor(featureId);
    const messages = await lintTypedFixture(fixture, {
      available,
      includeJsBuiltins: { preset: "type-aware", only: [featureId] },
    });
    expect(messages.some((message) => message.fatal)).toBe(false);
    expect(messages.map((message) => message.message)).toEqual([
      compatYearPolicyMessage(
        featureId,
        "javascript.builtins.WeakRef.WeakRef",
        available,
        "'WeakRef'",
      ),
      yearPolicyMessage(featureId, available, "'WeakRef'"),
      compatYearPolicyMessage(
        featureId,
        "javascript.builtins.WeakRef.deref",
        available,
        "The 'deref' member of WeakRef instances",
      ),
    ]);
  });

  it.each([
    ["html-wrapper-methods", 'const { bold } = "title";', ["bold"]],
    ["html-wrapper-methods", 'const { bold, anchor: link } = "title";', ["bold", "anchor"]],
    ["bigint64array", "new (BigInt64Array as any)(1);", ["BigInt64Array"]],
    ["weak-references", "new (WeakRef as any)({}); void WeakRef;", ["WeakRef", "WeakRef"]],
  ])("reports each use of %s once: %s", async (featureId, code, names) => {
    const messages = await lintTypedSource(code, {
      available: reportingPolicyFor(featureId),
      includeJsBuiltins: { preset: "type-aware", only: [featureId] },
    });
    const reports = messages.filter(({ message }) => message.endsWith(`: ${featureId}.`));
    expect(reports.map(({ message }) => message)).toEqual(
      names.map((name) => expect.stringContaining(name)),
    );
  });
});
