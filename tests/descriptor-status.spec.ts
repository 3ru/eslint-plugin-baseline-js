import { describe, expect, it } from "vitest";
import type { features as webFeatures } from "web-features";
import {
  buildCompatStatusOverrides,
  canonicalizeDescriptors,
} from "../scripts/data/descriptor-status.mjs";

describe("descriptor canonicalization", () => {
  it.each([
    { kind: "newIdent", name: "Widget", key: "api.Widget" },
    { kind: "newMember", base: "Intl", prop: "Widget", key: "javascript.builtins.Intl.Widget" },
  ] as const)(
    "prefers the constructor key for $kind regardless of input order",
    ({ key, ...pattern }) => {
      const broad = { featureId: "widget", ...pattern, compatKey: key };
      const exact = { ...broad, compatKey: `${key}.Widget` };
      expect(canonicalizeDescriptors([broad, exact])).toEqual([exact]);
      expect(canonicalizeDescriptors([exact, broad])).toEqual([exact]);
    },
  );

  it("deduplicates overlaps while preserving different patterns and feature owners", () => {
    const member = {
      featureId: "first",
      kind: "member" as const,
      base: "window",
      prop: "widget",
      compatKey: "api.Window.widget",
    };
    const call = {
      featureId: "first",
      kind: "callGlobal" as const,
      name: "widget",
      compatKey: "api.Window.widget",
    };
    const otherFeature = { ...member, featureId: "second" };
    const reordered = {
      compatKey: member.compatKey,
      prop: member.prop,
      base: member.base,
      kind: member.kind,
      featureId: member.featureId,
    };
    expect(canonicalizeDescriptors([member, reordered, call, otherFeature])).toEqual([
      member,
      call,
      otherFeature,
    ]);
  });

  it("rejects ambiguous keys instead of selecting the first candidate", () => {
    const descriptor = {
      featureId: "widget",
      kind: "callStatic",
      base: "Widget",
      prop: "parse",
    } as const;
    expect(() =>
      canonicalizeDescriptors([
        { ...descriptor, compatKey: "api.Widget.parse" },
        { ...descriptor, compatKey: "api.Widget.parse_static" },
      ]),
    ).toThrow("Ambiguous compat keys");
  });
});

describe("descriptor compatibility status projection", () => {
  const headline = {
    baseline: "high" as const,
    baseline_low_date: "2015-01-01",
    baseline_high_date: "2017-07-01",
    support: {},
  };
  const widget = {
    kind: "feature",
    name: "Widget",
    description: "A widget",
    description_html: "A widget",
    spec: ["https://example.test/widget"],
    status: headline,
  } satisfies (typeof webFeatures)[string];
  const descriptor = (prop: string) => ({
    featureId: "widget",
    kind: "instanceMember",
    iface: "Widget",
    prop,
    compatKey: `api.Widget.${prop}`,
  });

  it("stores only changed exact statuses, without inheriting dates or browser support", () => {
    const descriptors = ["same", "absent", "unknown", "limited", "undated", "recent"].map(
      descriptor,
    );
    const [first, ...rest] = descriptors;
    const features: typeof webFeatures = {
      widget: {
        ...widget,
        compat_features: [first.compatKey, ...rest.map(({ compatKey }) => compatKey)],
        status: {
          ...headline,
          by_compat_key: {
            "api.Widget.same": { ...headline, support: { chrome: "1" } },
            // @ts-expect-error An incomplete upstream status must not inherit the headline dates.
            "api.Widget.unknown": {},
            "api.Widget.limited": { baseline: false, support: {} },
            "api.Widget.undated": { baseline: "high", support: {} },
            "api.Widget.recent": {
              baseline: "low",
              baseline_low_date: "2025-01-01",
              support: { chrome: "100" },
            },
          },
        },
      },
    };
    expect(buildCompatStatusOverrides(descriptors, features)).toEqual({
      widget: {
        "api.Widget.unknown": {},
        "api.Widget.limited": { baseline: false },
        "api.Widget.undated": { baseline: "high" },
        "api.Widget.recent": { baseline: "low", baseline_low_date: "2025-01-01" },
      },
    });
  });

  it("rejects keys belonging to another feature", () => {
    expect(() =>
      buildCompatStatusOverrides([descriptor("parse")], {
        widget: { ...widget, compat_features: ["api.Widget.other"] },
      }),
    ).toThrow("Unknown compat key for widget: api.Widget.parse");
  });
});
