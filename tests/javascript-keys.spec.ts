import { beforeAll, describe, expect, it } from "vitest";
import { features } from "web-features";
import {
  accountForJavaScriptKeys,
  findProblems,
  findUnknownRules,
} from "../scripts/qa/check-mapping.mjs";
import { UNDETECTED_KEYS } from "../scripts/qa/javascript-keys.mjs";
import { findMissingReports } from "../scripts/qa/lint-uses.mjs";
import mapping from "../src/baseline/mapping/syntax";

type Accounts = Awaited<ReturnType<typeof accountForJavaScriptKeys>>;

const recent = { baseline: "low", baseline_low_date: "2030-01-01" };
const [excused] = UNDETECTED_KEYS[0].keys;

describe("accounting for JavaScript compatibility keys", () => {
  let accounts: Accounts;

  beforeAll(async () => {
    accounts = await accountForJavaScriptKeys(features);
  }, 60_000);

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
  }, 60_000);

  it("rejects a program that does not parse", async () => {
    const use = { featureId: "array-at", code: "[1].at(", target: 1900 };
    await expect(findMissingReports([use])).rejects.toThrow("[1].at(");
  });
});

describe("rules that the syntax mapping names", () => {
  it("exist", () => {
    expect(findUnknownRules(mapping)).toEqual([]);
  });

  it.each(["core", "es-x", "self"] as const)("reports a missing %s rule", (plugin) => {
    const missing = { plugin, rule: "no-such-rule" };
    expect(findUnknownRules({ generators: [missing] })).toEqual([`${plugin}/no-such-rule`]);
  });
});
