import { describe, expect, it, onTestFinished, vi } from "vitest";
import { features as wfFeatures } from "web-features";
import { classifyJsBuiltinCompatFeature } from "../scripts/data/classify-js-builtins.mjs";
import descriptors from "../src/baseline/data/descriptors.jsbi";

type GeneratedDescriptor = (typeof descriptors)[number];

function keyOf(value: GeneratedDescriptor): string {
  const { compatKey: _, ...pattern } = value;
  return JSON.stringify(pattern);
}

function collectAutoClassifiedDescriptors(): GeneratedDescriptor[] {
  const out: GeneratedDescriptor[] = [];
  for (const [featureId, feature] of Object.entries(wfFeatures)) {
    const compatFeatures = Array.isArray(feature.compat_features) ? feature.compat_features : [];
    for (const compatKey of compatFeatures) {
      for (const pattern of classifyJsBuiltinCompatFeature(compatKey))
        out.push({ featureId, ...pattern } as GeneratedDescriptor);
    }
  }
  return out;
}

describe("descriptors.jsbi generation (auto builtin classification)", () => {
  it("covers every auto-classified javascript.builtins.* member", () => {
    const generated = new Set(descriptors.map((descriptor) => keyOf(descriptor)));
    const missing = collectAutoClassifiedDescriptors().filter(
      (descriptor) => !generated.has(keyOf(descriptor)),
    );

    expect(missing).toEqual([]);
  });

  it("classifies iterator methods independently of the host runtime", () => {
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    vi.stubGlobal("Iterator", undefined);
    const from = classifyJsBuiltinCompatFeature("javascript.builtins.Iterator.from");
    vi.stubGlobal("Iterator", { from: () => [] });

    expect(classifyJsBuiltinCompatFeature("javascript.builtins.Iterator.from")).toEqual(from);
    expect(classifyJsBuiltinCompatFeature("javascript.builtins.Iterator.map")).toEqual([
      {
        kind: "instanceMember",
        iface: "Iterator",
        prop: "map",
      },
    ]);
  });

  it("classifies representative builtin surfaces by evidence, not by base-local allowlists", () => {
    expect(classifyJsBuiltinCompatFeature("javascript.builtins.Promise.try")).toEqual([
      {
        kind: "callStatic",
        base: "Promise",
        prop: "try",
      },
    ]);
    expect(classifyJsBuiltinCompatFeature("javascript.builtins.ArrayBuffer.isView")).toEqual([
      {
        kind: "callStatic",
        base: "ArrayBuffer",
        prop: "isView",
      },
    ]);
    expect(classifyJsBuiltinCompatFeature("javascript.builtins.Symbol.for")).toEqual([
      {
        kind: "callStatic",
        base: "Symbol",
        prop: "for",
      },
    ]);
    expect(classifyJsBuiltinCompatFeature("javascript.builtins.RegExp.escape")).toEqual([
      {
        kind: "callStatic",
        base: "RegExp",
        prop: "escape",
      },
    ]);
    expect(classifyJsBuiltinCompatFeature("javascript.builtins.Number.EPSILON")).toEqual([
      {
        kind: "staticMember",
        base: "Number",
        prop: "EPSILON",
        write: "keeps",
        fixed: true,
      },
    ]);
    expect(classifyJsBuiltinCompatFeature("javascript.builtins.Promise.then")).toEqual([
      {
        kind: "instanceMember",
        iface: "Promise",
        prop: "then",
      },
    ]);
    expect(classifyJsBuiltinCompatFeature("javascript.builtins.Map.getOrInsert")).toEqual([
      {
        kind: "instanceMember",
        iface: "Map",
        prop: "getOrInsert",
      },
    ]);
    expect(classifyJsBuiltinCompatFeature("javascript.builtins.Intl.Collator")).toEqual([
      {
        kind: "newMember",
        base: "Intl",
        prop: "Collator",
      },
    ]);
  });

  it("expands the names that browser-compat-data shortens", () => {
    const names = (key: string) =>
      classifyJsBuiltinCompatFeature(key).map((pattern) =>
        "prop" in pattern
          ? [pattern.kind, "iface" in pattern ? pattern.iface : pattern.base, pattern.prop]
          : [],
      );
    expect(names("javascript.builtins.RegExp.n")).toEqual(
      ["$1", "$2", "$3", "$4", "$5", "$6", "$7", "$8", "$9"].map((name) => [
        "staticMember",
        "RegExp",
        name,
      ]),
    );
    expect(names("javascript.builtins.TypedArray.at")).toContainEqual([
      "instanceMember",
      "Uint8Array",
      "at",
    ]);
    expect(names("javascript.builtins.TypedArray.of")).toContainEqual([
      "callStatic",
      "Float64Array",
      "of",
    ]);
  });

  it("tells what an assignment does", () => {
    const write = (key: string) =>
      classifyJsBuiltinCompatFeature(`javascript.builtins.${key}`).map((pattern) =>
        "write" in pattern ? pattern.write : "replaces",
      );
    const settable = ["Array.length", "RegExp.lastIndex", "RegExp.input"];
    expect(new Set(settable.flatMap(write))).toEqual(new Set(["sets"]));
    const fixed = ["Map.size", "ArrayBuffer.resizable", "Intl.Locale.language", "RegExp.lastMatch"];
    expect(new Set(fixed.flatMap(write))).toEqual(new Set(["keeps"]));
    const data = ["Error.cause", "Error.message", "AggregateError.errors", "SuppressedError.error"];
    expect(new Set([...data, "Array.at"].flatMap(write))).toEqual(new Set(["replaces"]));
  });

  it("tells what no program can delete or redefine", () => {
    const isFixed = (key: string) =>
      classifyJsBuiltinCompatFeature(`javascript.builtins.${key}`).every(
        (pattern) => "fixed" in pattern,
      );
    expect(["Symbol.dispose", "Math.PI", "Array.length"].filter(isFixed)).toHaveLength(3);
    const open = [
      "RegExp.lastMatch",
      "TypedArray.name",
      "Function.name",
      "Map.size",
      "Temporal.Now",
    ];
    expect(open.filter(isFixed)).toEqual([]);
  });

  it("separates instances from the members of a single object", () => {
    expect(classifyJsBuiltinCompatFeature("javascript.builtins.Math.trunc")).toEqual([
      { kind: "callStatic", base: "Math", prop: "trunc" },
    ]);
    expect(classifyJsBuiltinCompatFeature("javascript.builtins.Intl.Locale.maximize")).toEqual([
      { kind: "instanceMember", iface: "Locale", prop: "maximize" },
    ]);
    expect(classifyJsBuiltinCompatFeature("javascript.builtins.Intl.Locale.futureMethod")).toEqual(
      [],
    );
  });
});
