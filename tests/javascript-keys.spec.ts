import { beforeAll, describe, expect, it } from "vitest";
import { features } from "web-features";
import { accountForJavaScriptKeys, findProblems } from "../scripts/qa/check-mapping.mjs";
import { UNDETECTED_KEYS } from "../scripts/qa/javascript-keys.mjs";
import { placeOf, UNSEEN_MEMBERS, usesOf } from "../scripts/qa/key-uses.mjs";
import { findMissingReports } from "../scripts/qa/lint-uses.mjs";

type Accounts = Awaited<ReturnType<typeof accountForJavaScriptKeys>>;

const recent = { baseline: "low", baseline_low_date: "2030-01-01" };
const [excused] = UNDETECTED_KEYS[0].keys;

describe("accounting for JavaScript compatibility keys", () => {
  let accounts: Accounts;

  beforeAll(async () => {
    accounts = await accountForJavaScriptKeys(features);
  });

  function keysOf(problems: ReturnType<typeof findProblems>) {
    return { ...problems, missing: problems.missing.map(({ key }) => key) };
  }

  it("finds a report or a reason for every key in the installed data", () => {
    expect(keysOf(findProblems(accounts))).toEqual({ missing: [], stale: [], false: [] });
  });

  it.each([
    ["is a new member", "map", "javascript.builtins.Map.futureMethod"],
    ["is new syntax", "generators", "javascript.operators.future_yield"],
  ])("names a key that %s", async (_, featureId, key) => {
    const future = { [featureId]: { kind: "feature", compat_features: [key], status: recent } };
    const added = await accountForJavaScriptKeys(future);
    expect(keysOf(findProblems([...accounts, ...added])).missing).toEqual([key]);
  });

  it("names a key when only some of its uses are reported", () => {
    const at = "javascript.builtins.TypedArray.at";
    const changed = accounts.map((account) =>
      account.key === at ? { ...account, unreportedUses: ["Int8Array"] } : account,
    );
    expect(keysOf(findProblems(changed)).missing).toEqual([at]);
  });

  it("names a reason for a key that is reported or gone", () => {
    const reported = accounts.map((account) =>
      account.key === excused ? { ...account, uses: 1, unreportedUses: [] } : account,
    );
    expect(findProblems(reported).stale).toEqual([excused]);
    expect(findProblems(accounts.filter(({ key }) => key !== excused)).stale).toEqual([excused]);
  });

  it("names a reason that relies on an older symbol", () => {
    const species = "javascript.builtins.Map.@@species";
    const changed = accounts.map((account) =>
      account.key === species ? { ...account, date: recent.baseline_low_date } : account,
    );
    expect(findProblems(changed).false).toEqual([species]);
  });
});

describe("uses of a built-in member", () => {
  it.each([
    ["Array.at", "value.at;"],
    ["Array.of", "Array.of();"],
    ["Error.cause", "value.cause;"],
    ["Function.name", "value.name;"],
    ["Intl.Locale", "new Intl.Locale();"],
    ["BigInt.sqrt", "BigInt.sqrt();"],
    ["Iterator.zip", "Iterator.zip();"],
    ["Set.isDisjointFrom", "value.isDisjointFrom;"],
    ["Symbol.dispose", "Symbol.dispose;"],
    ["TypedArray.at", "value.at;"],
  ])("read %s where the specification puts it", (path, use) => {
    const uses = usesOf(`javascript.builtins.${path}`);
    expect(uses.length).toBeGreaterThan(0);
    for (const { code } of uses) expect(code.replace(/^declare const value: .*?; /, "")).toBe(use);
  });

  it("agree with the running engine about the members that it has", () => {
    for (const [place, owners] of Object.entries(UNSEEN_MEMBERS))
      for (const [owner, properties] of Object.entries(owners))
        for (const property of properties)
          expect(`${place} ${owner}.${property}`).toBe(
            `${placeOf(owner, property)} ${owner}.${property}`,
          );
  });

  it("do not exist for a key that names no known member", () => {
    expect(usesOf("javascript.builtins.Map.futureMethod")).toEqual([]);
  });
});

describe("reports that a use must have", () => {
  it("compares the feature, the name and the target", async () => {
    const use = { featureId: "array-at", code: "[1].at(0);", target: 1900 };
    const expected = [
      use,
      { ...use, subjects: ["The 'at' member of "] },
      { ...use, subjects: ["The 'flat' member of "] },
      { ...use, featureId: "array-flat" },
      { ...use, code: "[1].concat(0);" },
      { ...use, target: 9999 },
    ];
    expect(await findMissingReports(expected)).toEqual(expected.slice(2));
  });

  it("distinguishes symbol uses reported under the same feature", async () => {
    const wrong = usesOf("javascript.builtins.FinalizationRegistry.register.symbol_as_target").map(
      (use) => ({
        ...use,
        code: "new WeakRef(Symbol());",
        featureId: "weak-references",
        target: 1900,
      }),
    );
    expect(wrong).toHaveLength(2);
    expect(await findMissingReports(wrong)).toEqual(wrong);
  });

  it("rejects a program that does not parse", async () => {
    const use = { featureId: "array-at", code: "[1].at(", target: 1900 };
    await expect(findMissingReports([use])).rejects.toThrow("[1].at(");
  });
});
