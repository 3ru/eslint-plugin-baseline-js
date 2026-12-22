import { describe, expect, it } from "vitest";
import { features as webFeatures } from "web-features";
import { checkDescriptors } from "../scripts/qa/check-descriptor-compat.mjs";
import apiDescriptors from "../src/baseline/data/descriptors.api";

const urlParse = {
  featureId: "url",
  kind: "callStatic",
  base: "URL",
  prop: "parse",
};

describe("descriptor compatibility validation", () => {
  it("requires the declared owner for argument member patterns", () => {
    const patterns = apiDescriptors.filter(
      (descriptor) => descriptor.kind === "callMemberWithArgs",
    );
    expect(patterns.length).toBeGreaterThan(0);
    expect(checkDescriptors(patterns, webFeatures, "api.")).toEqual([]);
    for (const pattern of patterns) {
      for (const mutation of [
        { ...pattern, iface: "CustomReceiver" },
        { ...pattern, iface: undefined },
      ]) {
        expect(
          checkDescriptors([mutation], webFeatures, "api."),
          JSON.stringify(mutation),
        ).toHaveLength(1);
      }
    }
  });

  it("requires the key of the nearest interface for listeners and handlers", () => {
    const patterns = apiDescriptors.filter(
      (descriptor) => descriptor.kind === "event" || /_event$/.test(descriptor.compatKey),
    );
    expect(new Set(patterns.map(({ kind }) => kind))).toEqual(new Set(["event", "instanceMember"]));
    const accepted = patterns
      .map((pattern) => ({ ...pattern, iface: "Range" }))
      .filter((mutation) => checkDescriptors([mutation], webFeatures, "api.").length === 0);
    expect(accepted).toEqual([]);

    const scrollend = {
      featureId: "scrollend",
      kind: "event",
      type: "scrollend",
      compatKey: "api.Element.scrollend_event",
    };
    const rejected = ["Element", "SVGElement", "Document", "Window"].filter(
      (iface) => checkDescriptors([{ ...scrollend, iface }], webFeatures, "api.").length > 0,
    );
    expect(rejected).toEqual(["Document", "Window"]);
  });

  it("rejects an owned key that describes the wrong API", () => {
    const descriptor = { ...urlParse, compatKey: "api.URL" };
    expect(checkDescriptors([descriptor], webFeatures, "api.")).toEqual([
      { featureId: "url", descriptor, reason: "no-compat-key-match" },
    ]);
    expect(
      checkDescriptors([{ ...urlParse, compatKey: "api.URL.parse_static" }], webFeatures, "api."),
    ).toEqual([]);
  });

  it.each([
    ["Map", "bogus", "map", "javascript.builtins.Map", false],
    ["Float16Array", "frm", "float16array", "javascript.builtins.Float16Array", false],
    ["Float16Array", "from", "float16array", "javascript.builtins.Float16Array", true],
    ["Uint8Array", "from", "array-from", "javascript.builtins.TypedArray.from", true],
    ["Map", "from", "array-from", "javascript.builtins.TypedArray.from", false],
  ])("checks the key of %s.%s in %s", (base, prop, featureId, compatKey, valid) => {
    const descriptor = { featureId, kind: "callStatic", base, prop, compatKey };
    expect(checkDescriptors([descriptor], webFeatures, "javascript.builtins.")).toHaveLength(
      valid ? 0 : 1,
    );
  });

  it("tells a constructor from its call without arguments", () => {
    const constructor = {
      featureId: "typed-arrays",
      kind: "newIdent",
      name: "Uint8Array",
      compatKey: "javascript.builtins.Uint8Array.Uint8Array",
    };
    const withoutArguments = {
      ...constructor,
      withoutArguments: true,
      compatKey: `${constructor.compatKey}.constructor_without_parameters`,
    };
    const problems = (descriptor: object) =>
      checkDescriptors([descriptor], webFeatures, "javascript.builtins.");
    expect(problems(constructor)).toEqual([]);
    expect(problems(withoutArguments)).toEqual([]);
    expect(problems({ ...withoutArguments, compatKey: constructor.compatKey })).toHaveLength(1);
  });

  it("accepts an explicitly keyed constructor option", () => {
    expect(
      checkDescriptors(
        [
          {
            featureId: "js-modules-workers",
            kind: "newWithOptions",
            name: "Worker",
            objectArg: { index: 1, keyValues: [{ key: "type", values: ["module"] }] },
            compatKey: "api.Worker.Worker.ecmascript_modules",
          },
        ],
        webFeatures,
        "api.",
      ),
    ).toEqual([]);
  });
});
