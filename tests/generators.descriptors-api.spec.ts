import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { features } from "web-features";
import { parse } from "webidl2";
import { createWebApiClassifier } from "../scripts/data/classify-web-apis.mjs";
import {
  buildWebIdlInstanceMembers,
  lineageOf,
  loadWebIdl,
  readDefinitions,
} from "../scripts/data/web-idl-members.mjs";

function readDescriptorsApi(): string {
  const p = resolve(process.cwd(), "src/baseline/data/descriptors.api.ts");
  return readFileSync(p, "utf8");
}

describe("descriptors.api generation (manual + auto WebGL)", () => {
  it("contains typed heading offset properties", () => {
    // web-features: https://github.com/web-platform-dx/web-features/blob/v3.39.0/features/heading-offset.yml
    // spec: https://html.spec.whatwg.org/multipage/sections.html#heading-levels-&-offsets
    const src = readDescriptorsApi();
    for (const prop of ["headingOffset", "headingReset"]) {
      expect(src).toMatch(
        new RegExp(
          `(?:"featureId"|featureId):\\s*"heading-offset"[\\s\\S]*?(?:"kind"|kind):\\s*"instanceMember"[\\s\\S]*?(?:"iface"|iface):\\s*"HTMLElement"[\\s\\S]*?(?:"prop"|prop):\\s*"${prop}"`,
        ),
      );
    }
  });

  it("contains Canvas 2D willReadFrequently option", () => {
    const src = readDescriptorsApi();
    expect(src).toMatch(
      /(?:"featureId"|featureId):\s*"canvas-2d-willreadfrequently"[\s\S]*?(?:"kind"|kind):\s*"callMemberWithArgs"[\s\S]*?(?:"prop"|prop):\s*"getContext"[\s\S]*?(?:"values"|values):\s*\[\s*"2d"\s*\][\s\S]*?(?:"hasKeys"|hasKeys):\s*\[\s*"willReadFrequently"\s*\]/,
    );
  });

  it("contains WebGL extension EXT_sRGB (getExtension + includes via getSupportedExtensions)", () => {
    const src = readDescriptorsApi();
    expect(src).toMatch(
      /(?:"featureId"|featureId):\s*"ext-srgb"[\s\S]*?(?:"prop"|prop):\s*"getExtension"[\s\S]*?(?:"values"|values):\s*\[\s*"EXT_sRGB"\s*\]/,
    );
    expect(src).toMatch(
      /(?:"featureId"|featureId):\s*"ext-srgb"[\s\S]*?(?:"prop"|prop):\s*"includes"[\s\S]*?(?:"values"|values):\s*\[\s*"EXT_sRGB"\s*\][\s\S]*?(?:"viaCall"|viaCall):[\s\S]*?"getSupportedExtensions"/,
    );
  });
});

it("keeps Web IDL collection bindings distinct", () => {
  const members = buildWebIdlInstanceMembers(
    readDefinitions({
      collections: parse(`
        interface Pairs { iterable<DOMString, long>; };
        interface Values { getter DOMString (unsigned long i); iterable<DOMString>; };
        interface Indexed { getter DOMString (unsigned long i); };
        interface Named { getter DOMString (DOMString key); };
        interface AsyncValues { async_iterable<DOMString>; };
        interface AsyncPairs { async iterable<DOMString, long>; };
        interface ReadMap { readonly maplike<DOMString, long>; };
        interface WriteMap { maplike<DOMString, long>; };
        interface ReadSet { readonly setlike<DOMString>; };
        interface WriteSet { setlike<DOMString>; };
        interface StringValue { stringifier attribute DOMString value; };
        interface StringForm { stringifier; };
      `),
    }),
  );
  const iteration = ["@@iterator", "entries", "forEach", "keys", "values"];
  for (const [name, expected] of Object.entries({
    Pairs: iteration,
    Values: iteration,
    Indexed: ["@@iterator"],
    Named: [],
    AsyncValues: ["@@asyncIterator", "values"],
    AsyncPairs: ["@@asyncIterator", "keys", "entries", "values"],
    ReadMap: [...iteration, "size", "get", "has"],
    WriteMap: [...iteration, "size", "get", "has", "set", "delete", "clear"],
    ReadSet: [...iteration, "size", "has"],
    WriteSet: [...iteration, "size", "has", "add", "delete", "clear"],
    StringValue: ["value", "toString"],
    StringForm: ["toString"],
  })) {
    expect(new Set(members.get(name)?.keys()), name).toEqual(new Set(expected));
  }
});

it("knows own properties and the effect of a write across partial interfaces, mixins and inheritance", () => {
  const members = buildWebIdlInstanceMembers(
    readDefinitions({
      dom: parse(`
        interface Entry { readonly attribute long started; };
        partial interface Entry { [LegacyUnforgeable] readonly attribute long id; };
        partial interface Entry { attribute long limit; undefined stop(); };
        partial interface Entry { [Replaceable] readonly attribute long rank; };
        partial interface Entry { const long KIND = 1; readonly maplike<DOMString, long>; };
        partial interface Entry { [PutForwards=value] readonly attribute Tokens tokens; };
        partial interface Entry { [LegacyLenientSetter] readonly attribute boolean full; };
        interface Detail : Entry {};
        interface mixin Links { [LegacyUnforgeable] stringifier attribute USVString href; };
        interface mixin Moves { [LegacyUnforgeable] undefined reload(); };
        Detail includes Moves;
        Detail includes Links;
        [Global=Root] interface Root : Entry { readonly attribute long size; };
        interface mixin Metadata { readonly attribute long version; };
        Root includes Metadata;
      `),
    }),
  );
  const own = (iface: string) =>
    [...(members.get(iface) ?? [])].flatMap(([name, member]) => (member.own ? name : []));
  expect(own("Detail").sort()).toEqual(["href", "id", "reload", "toString"]);
  expect(own("Root").sort()).toEqual(["id", "size", "version"]);
  expect(members.get("Root")?.get("started")).toMatchObject({ own: false });
  const written = (effect: string) =>
    [...(members.get("Detail") ?? [])].flatMap(([name, { write }]) =>
      write === effect ? name : [],
    );
  expect(written("sets").sort()).toEqual(["full", "href", "limit", "tokens"]);
  const kept = ["KIND", "id", "reload", "size", "started", "toString"];
  expect(written("keeps").sort()).toEqual(kept);
  expect(written("replaces")).toEqual(expect.arrayContaining(["rank", "stop", "get"]));
  const fixed = [...(members.get("Detail") ?? [])].flatMap(([name, it]) => (it.fixed ? name : []));
  expect(fixed.sort()).toEqual(["KIND", "href", "id", "reload", "toString"]);
  expect(members.get("Detail")?.get("unknown")).toBeUndefined();
});

describe("compat keys of Web APIs", () => {
  const classify = createWebApiClassifier(
    readDefinitions({
      platform: parse(`
        interface mixin WindowOrWorkerGlobalScope {
          readonly attribute Store store;
          [Replaceable] readonly attribute Store shelf;
          undefined run();
        };
        interface Store {};
        dictionary StoreOptions {};
        interface Screen { undefined dim(); };
        interface Window : Screen { undefined flash(); attribute long depth; };
        interface Meter {
          static readonly attribute long level;
          static undefined reset();
          undefined reset();
          attribute long max_depth;
        };
        namespace Units { readonly attribute long base; };
        partial namespace Units { undefined convert(); };
      `),
    }),
  );

  it("tells an interface from a global that windows and workers share", () => {
    expect(classify("api.run")).toEqual([{ kind: "callGlobal", name: "run" }]);
    expect(classify("api.shelf")).toEqual([{ kind: "member", base: "window", prop: "shelf" }]);
    expect(classify("api.Store")).toEqual([]);
    expect(classify("api.Units")).toEqual([]);
  });

  it("stops without the mixin that has the shared globals", () => {
    const renamed = readDefinitions({
      platform: parse("interface mixin GlobalScope { undefined run(); }; interface Store {};"),
    });
    expect(() => createWebApiClassifier(renamed)).toThrow("WindowOrWorkerGlobalScope");
  });

  it("reads a static attribute and calls a static operation", () => {
    const uses = ["Meter.level", "Meter.reset", "Units.base", "Units.convert"].flatMap((name) =>
      classify(`api.${name}_static`),
    );
    expect(uses).toEqual([
      { kind: "staticMember", base: "Meter", prop: "level", write: "keeps" },
      { kind: "callStatic", base: "Meter", prop: "reset" },
      { kind: "staticMember", base: "Units", prop: "base", write: "keeps" },
      { kind: "callStatic", base: "Units", prop: "convert" },
    ]);
  });

  it("calls an operation of the window without the window", () => {
    const uses = ["flash", "dim", "depth"].map((name) => classify(`api.Window.${name}`));
    expect(uses).toEqual([
      [
        { kind: "member", base: "window", prop: "flash" },
        { kind: "callGlobal", name: "flash" },
      ],
      [
        { kind: "member", base: "window", prop: "dim" },
        { kind: "callGlobal", name: "dim" },
      ],
      [{ kind: "member", base: "window", prop: "depth", write: "sets" }],
    ]);
  });

  it("gives no descriptor to a label of a behavior", () => {
    const labels = ["worker_support", "permission_camera", "first-paint", "transferable"];
    expect(labels.flatMap((name) => classify(`api.Meter.${name}`))).toEqual([]);
    expect(classify("api.Meter.max_depth")).toEqual([
      { kind: "instanceMember", iface: "Meter", prop: "max_depth", write: "sets" },
    ]);
  });

  it.each([
    "api.Gauge.Gauge",
    "api.Meter.gauge",
    "api.Meter.gauge_static",
    "api.Meter.max_depth_static",
    "api.Window.gauge",
    "api.gauge",
    "api.Gauge",
    "api.StoreOptions",
  ])("stops at %s, which no definition lists", (key) => {
    expect(() => classify(key)).toThrow(key);
  });
});

it("supplements Web IDL only with members that the data lists", async () => {
  const { supplement, ...specs } = await loadWebIdl();
  const published = buildWebIdlInstanceMembers(readDefinitions(specs));
  const definitions = readDefinitions({ ...specs, supplement });
  const keys = new Set(
    Object.values(features).flatMap((feature) =>
      "compat_features" in feature ? (feature.compat_features ?? []) : [],
    ),
  );
  const isNeeded = (owner: string, member: string) =>
    [...published.keys(), owner].some(
      (iface) =>
        lineageOf(definitions, iface).includes(owner) &&
        keys.has(`api.${iface}.${member}`) &&
        !published.get(iface)?.has(member),
    );
  const unneeded = [...readDefinitions({ supplement })].flatMap(([owner, { members }]) =>
    [...members.keys()].filter((member) => !isNeeded(owner, member)).map((it) => `${owner}.${it}`),
  );
  expect(unneeded).toEqual([]);
});
