import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "webidl2";
import { classifyWebApiCompatFeature } from "../scripts/data/classify-web-apis.mjs";
import { buildWebIdlInstanceMembers, readDefinitions } from "../scripts/data/web-idl-members.mjs";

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

it("preserves own properties and setters across partial interfaces, mixins and inheritance", () => {
  const members = buildWebIdlInstanceMembers(
    readDefinitions({
      dom: parse(`
        interface Entry { readonly attribute long started; };
        partial interface Entry { [LegacyUnforgeable] readonly attribute long id; };
        partial interface Entry { attribute long limit; undefined stop(); };
        partial interface Entry { [Replaceable] readonly attribute long rank; };
        partial interface Entry { [PutForwards=value] readonly attribute Tokens tokens; };
        interface Detail : Entry {};
        interface mixin Links { [LegacyUnforgeable] stringifier attribute USVString href; };
        Detail includes Links;
        [Global=Root] interface Root : Entry { readonly attribute long size; };
        interface mixin Metadata { readonly attribute long version; };
        Root includes Metadata;
      `),
    }),
  );
  const own = (iface: string) =>
    [...(members.get(iface) ?? [])].flatMap(([name, member]) => (member.own ? name : []));
  expect(own("Detail").sort()).toEqual(["href", "id", "toString"]);
  expect(own("Root").sort()).toEqual(["id", "size", "version"]);
  expect(members.get("Root")?.get("started")).toMatchObject({ own: false });
  const settable = [...(members.get("Detail") ?? [])].filter(([, member]) => member.setter);
  expect(settable.map(([name]) => name).sort()).toEqual(["href", "limit", "tokens"]);
  expect(members.get("Detail")?.get("unknown")).toBeUndefined();
});

it("classifies a root compat key by its Web IDL member", () => {
  const definitions = readDefinitions({
    scope: parse(`
      interface mixin WindowOrWorkerGlobalScope {
        readonly attribute Store store;
        undefined run();
      };
      interface Store {};
      dictionary StoreOptions {};
    `),
  });
  const classify = (key: string) => classifyWebApiCompatFeature(key, definitions);
  expect(classify("api.run")).toEqual([{ kind: "callGlobal", name: "run" }]);
  expect(classify("api.store")).toEqual([{ kind: "member", base: "window", prop: "store" }]);
  expect(classify("api.Store")).toEqual([]);
  expect(classify("api.StoreOptions")).toEqual([]);
});
