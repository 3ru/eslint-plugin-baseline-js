import { describe, expect, it } from "vitest";
import { features } from "web-features";
import {
  accountForJavaScriptKeys,
  findProblems,
  readBuiltinDescriptors,
} from "../scripts/qa/check-mapping.mjs";
import mapping from "../src/baseline/mapping/syntax";

type Feature = Parameters<typeof accountForJavaScriptKeys>[0][string];

const recent = { baseline: "low", baseline_low_date: "2030-01-01" };

/** Checks the installed data after changing or adding features. */
function problemsWith(changes: Record<string, Feature> = {}) {
  const { missing, stale } = findProblems(
    accountForJavaScriptKeys({ ...features, ...changes }, mapping, readBuiltinDescriptors()),
  );
  return { missing: missing.map(({ key }) => key), stale };
}

function withKey(featureId: string, key: string): Record<string, Feature> {
  const feature = features[featureId] as Feature;
  return {
    [featureId]: {
      ...feature,
      compat_features: [...(feature.compat_features ?? []), key],
      status: {
        ...feature.status,
        by_compat_key: { ...feature.status?.by_compat_key, [key]: recent },
      },
    },
  };
}

describe("accounting for JavaScript compatibility keys", () => {
  it("finds a detection or a reason for every key in the installed data", () => {
    expect(problemsWith()).toEqual({ missing: [], stale: [] });
  });

  it.each([
    ["a new feature", "javascript.builtins.Iterator.futureMethod"],
    ["a new feature", "javascript.operators.future_operator"],
  ])("reports %s that nothing detects: %s", (_, key) => {
    const future = { kind: "feature", compat_features: [key], status: recent };
    expect(problemsWith({ future }).missing).toEqual([key]);
  });

  it.each([
    ["has only member checks", "map", "javascript.builtins.Map.futureMethod"],
    ["has a delegate for the whole feature", "generators", "javascript.operators.future_yield"],
    ["reports the parent key", "class-syntax", "javascript.classes.static.future_member"],
  ])("reports a newer key in a feature that %s", (_, featureId, key) => {
    expect(problemsWith(withKey(featureId, key)).missing).toEqual([key]);
  });

  it("names an excuse that no longer matches an undetected key", () => {
    const { "stable-array-sort": _, ...rest } = features;
    const { stale } = findProblems(
      accountForJavaScriptKeys(rest, mapping, readBuiltinDescriptors()),
    );
    expect(stale).toHaveLength(1);
    expect(stale[0]).toContain("stable_sorting");
  });
});
