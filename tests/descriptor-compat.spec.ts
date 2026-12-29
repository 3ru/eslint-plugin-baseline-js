import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import { features as webFeatures } from "web-features";
import { checkDescriptors, findUncoveredEvents } from "../scripts/qa/check-descriptor-compat.mjs";
import apiDescriptors from "../src/baseline/data/descriptors.api";
import builtinDescriptors from "../src/baseline/data/descriptors.jsbi";
import type { GeneratedDescriptor } from "../src/baseline/types";

/** Feed deliberately malformed rows to the runtime validator while checking their identity. */
function checkMalformed(
  rows: readonly Pick<GeneratedDescriptor, "kind" | "featureId" | "compatKey">[],
  prefix: "api." | "javascript.builtins.",
) {
  return checkDescriptors(rows as readonly GeneratedDescriptor[], webFeatures, prefix);
}

const urlParse = {
  featureId: "url",
  kind: "callStatic",
  base: "URL",
  prop: "parse",
} as const;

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
        expect(checkMalformed([mutation], "api."), JSON.stringify(mutation)).toHaveLength(1);
      }
    }
  });

  it("checks the receiver path and the argument that selects each API capability", () => {
    const methods = apiDescriptors.filter((desc) => desc.kind === "callMemberWithArgs");
    const invalid = methods.flatMap<GeneratedDescriptor>((desc) => {
      const { objectArg, stringArg, viaMember } = desc;
      return [
        { ...desc, prop: "otherMethod" },
        { ...desc, globals: ["unrelated"] },
        { ...desc, viaMember: { prop: "other", ifaces: ["Element"] } },
        ...(desc.promiseResult ? [{ ...desc, promiseResult: undefined }] : []),
        ...(viaMember
          ? [
              { ...desc, viaMember: undefined },
              {
                ...desc,
                viaMember: { ...viaMember, ifaces: ["Set"] },
              } satisfies GeneratedDescriptor,
            ]
          : []),
        ...(objectArg
          ? [
              { ...desc, objectArg: undefined },
              { ...desc, objectArg: { ...objectArg, index: objectArg.index + 1 } },
            ]
          : [{ ...desc, objectArg: { index: 0, hasKeys: ["extra"] } }]),
        ...(stringArg
          ? [
              { ...desc, stringArg: { ...stringArg, index: stringArg.index + 1 } },
              { ...desc, stringArg: { ...stringArg, values: ["unrelated"] } },
            ]
          : []),
      ];
    });
    expect(checkDescriptors(invalid, webFeatures, "api.")).toHaveLength(invalid.length);
  });

  it("ties returned metadata to the reviewed method and property", () => {
    const returned = apiDescriptors.filter((desc) => desc.kind === "awaitedMember");
    expect(returned.length).toBeGreaterThan(0);
    expect(checkDescriptors(returned, webFeatures, "api.")).toEqual([]);
    const invalid = returned.flatMap((desc) => [
      { ...desc, iface: "Map" },
      { ...desc, method: "getAll" },
      { ...desc, prop: "value" },
      { ...desc, globals: ["document"] },
      { ...desc, typedOnly: false },
    ]);
    expect(checkMalformed(invalid, "api.")).toHaveLength(invalid.length);
  });

  it("rejects swapped report types, permission names and request option positions", () => {
    const patterns = apiDescriptors
      .filter(
        (desc) =>
          desc.kind === "newWithOptions" ||
          desc.kind === "callGlobal" ||
          desc.kind === "callMemberWithArgs",
      )
      .filter(({ objectArg }) => objectArg?.arrayIncludes || objectArg?.keyValues);
    expect(patterns.some(({ featureId }) => featureId === "local-network-access")).toBe(true);
    expect(
      patterns.some((desc) => desc.kind === "newWithOptions" && desc.name === "ReportingObserver"),
    ).toBe(true);
    expect(checkDescriptors(patterns, webFeatures, "api.")).toEqual([]);
    const invalid = patterns.flatMap((desc) => [
      { ...desc, objectArg: { ...desc.objectArg, index: 9 } },
      ...patterns
        .filter(
          (other) =>
            other.kind === desc.kind &&
            other.compatKey !== desc.compatKey &&
            !isDeepStrictEqual(other.objectArg, desc.objectArg),
        )
        .flatMap((other) => (other.objectArg ? [{ ...desc, objectArg: other.objectArg }] : [])),
    ]);
    expect(checkDescriptors(invalid, webFeatures, "api.")).toHaveLength(invalid.length);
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
      kind: "event" as const,
      type: "scrollend",
      compatKey: "api.Element.scrollend_event",
    };
    const rejected = ["Element", "SVGElement", "Document", "Window"].filter(
      (iface) => checkDescriptors([{ ...scrollend, iface }], webFeatures, "api.").length > 0,
    );
    expect(rejected).toEqual(["Document", "Window"]);
  });

  it("names the events that no listener covers", () => {
    expect(findUncoveredEvents(apiDescriptors)).toEqual([]);
    const isPassedToWindow = (descriptor: (typeof apiDescriptors)[number]) =>
      descriptor.kind === "event" && descriptor.iface === "Window" && descriptor.type === "wheel";
    const rest = apiDescriptors.filter((descriptor) => !isPassedToWindow(descriptor));
    expect(rest).toHaveLength(apiDescriptors.length - 1);
    expect(findUncoveredEvents(rest)).toEqual(["Window wheel"]);
    const wheel = apiDescriptors.filter(isPassedToWindow);
    const moved = wheel.map((descriptor) => ({
      ...descriptor,
      compatKey: "api.Window.wheel_event",
    }));
    expect(findUncoveredEvents([...rest, ...moved])).toEqual(["Window wheel"]);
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
    ["ReadableStream", "transferable", "transferable-streams"],
    ["Clipboard", "type_image-png", "async-clipboard"],
    ["ClipboardItem", "type_image_svg_xml", "clipboard-svg"],
    ["ClipboardItem", "type_web", "clipboard-custom-format"],
    ["GPUSupportedFeatures", "feature_subgroups", "webgpu-subgroups"],
  ])("rejects a member %s.%s that only labels a behavior", (iface, prop, featureId) => {
    const descriptor = {
      featureId,
      kind: "instanceMember" as const,
      iface,
      prop,
      compatKey: `api.${iface}.${prop}`,
    };
    expect(checkDescriptors([descriptor], webFeatures, "api.")).toEqual([
      { featureId, descriptor, reason: "no-compat-key-match" },
    ]);
    const statics = (["callStatic", "staticMember"] as const).map((kind) => ({
      featureId,
      kind,
      base: iface,
      prop,
      compatKey: descriptor.compatKey,
    }));
    expect(checkDescriptors(statics, webFeatures, "api.")).toHaveLength(statics.length);
  });

  it("distinguishes static operations and attributes even with a _static key", () => {
    const statics = apiDescriptors.filter(
      (desc) => desc.kind === "callStatic" || desc.kind === "staticMember",
    );
    expect(new Set(statics.map(({ kind }) => kind)).size).toBe(2);
    expect(checkDescriptors(statics, webFeatures, "api.")).toEqual([]);
    const invalid = statics.map<GeneratedDescriptor>((desc) => ({
      ...desc,
      kind: desc.kind === "callStatic" ? "staticMember" : "callStatic",
    }));
    expect(checkDescriptors(invalid, webFeatures, "api.")).toHaveLength(invalid.length);
  });

  it("rejects a focus option treated as a constructor option or a dotted global", () => {
    const featureId = "focus-events";
    const compatKey = "api.HTMLElement.focus.options_preventScroll_parameter";
    const invalid: GeneratedDescriptor[] = [
      {
        featureId,
        compatKey,
        kind: "newWithOptions",
        name: "HTMLElement",
        objectArg: { index: 1, hasKeys: ["preventScroll"] },
      },
      { featureId, compatKey, kind: "callGlobal", name: compatKey.slice(4) },
      { featureId, compatKey, kind: "newIdent", name: compatKey.slice(4) },
    ];
    expect(checkDescriptors(invalid, webFeatures, "api.")).toHaveLength(invalid.length);
  });

  it("checks the argument positions for non-registered symbols and rejects behavior labels as members", () => {
    const patterns = builtinDescriptors.filter(({ compatKey }) =>
      /\.symbol_as_(?:keys|target)$/.test(compatKey),
    );
    expect(new Set(patterns.map(({ compatKey }) => compatKey)).size).toBe(5);
    expect(checkDescriptors(patterns, webFeatures, "javascript.builtins.")).toEqual([]);
    const invalid = patterns.flatMap<GeneratedDescriptor>((desc) => {
      const { featureId, compatKey } = desc;
      const split = compatKey.lastIndexOf(".");
      const prop = compatKey.slice(split + 1);
      const base = compatKey.slice("javascript.builtins.".length, split);
      return [
        { featureId, compatKey, kind: "instanceMember", iface: base, prop },
        { featureId, compatKey, kind: "callStatic", base, prop },
        { featureId, compatKey, kind: "staticMember", base, prop },
        ...(desc.kind === "newIdent"
          ? [
              { ...desc, weakSymbol: undefined },
              {
                ...desc,
                weakSymbol: desc.weakSymbol === "target" ? "entries" : "target",
              } satisfies GeneratedDescriptor,
            ]
          : [
              { ...desc, weakSymbolArgs: undefined },
              { ...desc, weakSymbolArgs: [1] },
            ]),
      ];
    });
    expect(checkDescriptors(invalid, webFeatures, "javascript.builtins.")).toHaveLength(
      invalid.length,
    );
  });

  it("requires the reviewed ClipboardItem type and argument for each format key", () => {
    const formats = apiDescriptors
      .filter((descriptor) => descriptor.kind === "newWithOptions")
      .filter(({ name }) => name === "ClipboardItem");
    expect(formats).toHaveLength(2);
    expect(checkDescriptors(formats, webFeatures, "api.")).toEqual([]);
    const wrong = formats.flatMap<GeneratedDescriptor>((descriptor) => [
      ...(["callStatic", "staticMember"] as const).map((kind) => ({
        kind,
        featureId: descriptor.featureId,
        compatKey: descriptor.compatKey,
        base: descriptor.name,
        prop: descriptor.compatKey.slice(descriptor.compatKey.lastIndexOf(".") + 1),
      })),
      { ...descriptor, name: "Blob" },
      { ...descriptor, objectArg: { ...descriptor.objectArg, index: 1 } },
      {
        ...descriptor,
        objectArg: {
          index: 0,
          clipboardType: descriptor.objectArg.clipboardType === "web" ? "image/svg+xml" : "web",
        },
      },
    ]);
    expect(checkDescriptors(wrong, webFeatures, "api.")).toHaveLength(wrong.length);
  });

  it.each([
    ["Map", "bogus", "map", "javascript.builtins.Map", false],
    ["Float16Array", "frm", "float16array", "javascript.builtins.Float16Array", false],
    ["Float16Array", "from", "float16array", "javascript.builtins.Float16Array", true],
    ["Uint8Array", "from", "array-from", "javascript.builtins.TypedArray.from", true],
    ["Map", "from", "array-from", "javascript.builtins.TypedArray.from", false],
  ])("checks the key of %s.%s in %s", (base, prop, featureId, compatKey, valid) => {
    const descriptor: GeneratedDescriptor = {
      featureId,
      kind: "callStatic",
      base,
      prop,
      compatKey,
    };
    expect(checkDescriptors([descriptor], webFeatures, "javascript.builtins.")).toHaveLength(
      valid ? 0 : 1,
    );
  });

  it("tells a constructor from its call without arguments", () => {
    const construction: GeneratedDescriptor = {
      featureId: "typed-arrays",
      kind: "newIdent",
      name: "Uint8Array",
      compatKey: "javascript.builtins.Uint8Array.Uint8Array",
    };
    const withoutArguments: GeneratedDescriptor = {
      ...construction,
      withoutArguments: true,
      compatKey: `${construction.compatKey}.constructor_without_parameters`,
    };
    const problems = (descriptor: GeneratedDescriptor) =>
      checkDescriptors([descriptor], webFeatures, "javascript.builtins.");
    expect(problems(construction)).toEqual([]);
    expect(problems(withoutArguments)).toEqual([]);
    expect(problems({ ...withoutArguments, compatKey: construction.compatKey })).toHaveLength(1);
  });

  it("requires the key that names the constructor and the option", () => {
    const options = builtinDescriptors.filter((desc) => desc.kind === "newWithOptions");
    const problems = (descriptors: GeneratedDescriptor[]) =>
      checkDescriptors(descriptors, webFeatures, "javascript.builtins.");
    const malformed = options.flatMap((option) => [
      { ...option, objectArg: undefined },
      { ...option, objectArg: { ...option.objectArg, index: 9 } },
    ]);
    expect(checkMalformed(malformed, "javascript.builtins.")).toHaveLength(malformed.length);
    expect(problems(options)).toEqual([]);
    const swapped = options.flatMap((descriptor) =>
      options
        .filter(
          ({ featureId, compatKey }) =>
            featureId === descriptor.featureId && compatKey !== descriptor.compatKey,
        )
        .map(({ compatKey }) => ({ ...descriptor, compatKey })),
    );
    expect(swapped.length).toBeGreaterThan(options.length);
    expect(problems(swapped)).toHaveLength(swapped.length);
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
