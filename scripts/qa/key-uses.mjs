import { features } from "web-features";

/**
 * A program that uses a compatibility key.
 *
 * @typedef {{
 *   code: string,
 *   subjects?: readonly string[],
 *   featureId?: string,
 * }} KeyUse `subjects` are the names that a diagnostic can give the use, when the code has others.
 * `featureId` is set when the feature of another key reports it.
 */

/** @param {string} code @param {string} featureId @returns {KeyUse} */
function reportedAs(featureId, code) {
  return { code, featureId };
}

/**
 * Uses of the keys whose name does not say how a program uses them.
 *
 * @type {Readonly<Record<string, string | KeyUse>>}
 */
const WRITTEN_USES = {
  "builtins.Array.@@unscopables": "with ([]) { keys; }",
  "builtins.ArrayBuffer.ArrayBuffer.maxByteLength_option":
    "new ArrayBuffer(8, { maxByteLength: 16 });",
  "builtins.AsyncFunction": "(async function () {}).constructor;",
  "builtins.AsyncFunction.AsyncFunction": "new (async function () {}).constructor();",
  "builtins.AsyncGenerator": "(async function* () {})();",
  "builtins.AsyncGeneratorFunction": "(async function* () {}).constructor;",
  "builtins.AsyncGeneratorFunction.AsyncGeneratorFunction":
    "new (async function* () {}).constructor();",
  "builtins.BigInt.BigInt": "BigInt(1);",
  "builtins.BigInt.toLocaleString.locales_parameter": 'BigInt(1).toLocaleString("en");',
  "builtins.BigInt.toLocaleString.options_parameter": 'BigInt(1).toLocaleString("en", {});',
  "builtins.DataView.DataView.sharedarraybuffer_support": "new DataView(new SharedArrayBuffer(8));",
  "builtins.Date.toLocaleDateString.iana_time_zone_names":
    'new Date().toLocaleDateString("en", { timeZone: "Asia/Tokyo" });',
  "builtins.Date.toLocaleString.iana_time_zone_names":
    'new Date().toLocaleString("en", { timeZone: "Asia/Tokyo" });',
  "builtins.Date.toLocaleTimeString.iana_time_zone_names":
    'new Date().toLocaleTimeString("en", { timeZone: "Asia/Tokyo" });',
  "builtins.Generator": "(function* () {})();",
  "builtins.GeneratorFunction": "(function* () {}).constructor;",
  "builtins.GeneratorFunction.GeneratorFunction": "new (function* () {}).constructor();",
  "builtins.Intl": "new Intl.NumberFormat();",
  "builtins.Intl.DateTimeFormat.DateTimeFormat.locales_parameter": 'new Intl.DateTimeFormat("en");',
  "builtins.Intl.DateTimeFormat.DateTimeFormat.options_parameter":
    'new Intl.DateTimeFormat("en", {});',
  "builtins.Intl.DateTimeFormat.DateTimeFormat.options_parameter.options_timeZoneName_parameter.extended_values":
    'new Intl.DateTimeFormat("en", { timeZoneName: "shortOffset" });',
  "builtins.Intl.DateTimeFormat.DateTimeFormat.options_parameter.options_timeZone_parameter.iana_time_zones":
    'new Intl.DateTimeFormat("en", { timeZone: "Asia/Tokyo" });',
  "builtins.Intl.DateTimeFormat.resolvedOptions.computed_timezone":
    "new Intl.DateTimeFormat().resolvedOptions().timeZone;",
  "builtins.Intl.NumberFormat.NumberFormat.locales_parameter": 'new Intl.NumberFormat("en");',
  "builtins.Intl.NumberFormat.NumberFormat.options_parameter": 'new Intl.NumberFormat("en", {});',
  "builtins.Intl.NumberFormat.NumberFormat.options_parameter.options_signDisplay_parameter.negative":
    'new Intl.NumberFormat("en", { signDisplay: "negative" });',
  "builtins.Intl.NumberFormat.NumberFormat.options_parameter.options_useGrouping_parameter.string_values":
    'new Intl.NumberFormat("en", { useGrouping: "min2" });',
  "builtins.Intl.RelativeTimeFormat.RelativeTimeFormat.locales_parameter":
    'new Intl.RelativeTimeFormat("en");',
  "builtins.Intl.Segments": 'new Intl.Segmenter().segment("text").containing(0);',
  "builtins.Intl.supportedValuesOf.key_parameter_calendar": 'Intl.supportedValuesOf("calendar");',
  "builtins.Intl.supportedValuesOf.key_parameter_collation": 'Intl.supportedValuesOf("collation");',
  "builtins.Intl.supportedValuesOf.key_parameter_currency": 'Intl.supportedValuesOf("currency");',
  "builtins.Intl.supportedValuesOf.key_parameter_numberingSystem":
    'Intl.supportedValuesOf("numberingSystem");',
  "builtins.Intl.supportedValuesOf.key_parameter_timeZone": 'Intl.supportedValuesOf("timeZone");',
  "builtins.Intl.supportedValuesOf.key_parameter_unit": 'Intl.supportedValuesOf("unit");',
  "builtins.Iterator": reportedAs("iterator-methods", "(class extends Iterator {});"),
  "builtins.JSON.json_superset": 'String("\u2028");',
  "builtins.JSON.parse.reviver_parameter_context_argument":
    'JSON.parse("1", (key, value, context) => context);',
  "builtins.Math.sumPrecise": "Math.sumPrecise([1]);",
  "builtins.Object.defineGetter": '({}).__defineGetter__("name", () => 1);',
  "builtins.Object.defineSetter": '({}).__defineSetter__("name", () => {});',
  "builtins.Object.lookupGetter": '({}).__lookupGetter__("name");',
  "builtins.Object.lookupSetter": '({}).__lookupSetter__("name");',
  "builtins.Object.proto": "({}).__proto__;",
  "builtins.RegExp.dotAll": "/a/s;",
  "builtins.RegExp.hasIndices": "/a/d;",
  "builtins.RegExp.sticky": "/a/y;",
  "builtins.RegExp.sticky.anchored_sticky_flag": "/^a/y;",
  "builtins.RegExp.unicode": "/a/u;",
  "builtins.RegExp.unicodeSets": "/a/v;",
  "builtins.SharedArrayBuffer.@@species": "SharedArrayBuffer[Symbol.species];",
  "builtins.SharedArrayBuffer.SharedArrayBuffer.maxByteLength_option":
    "new SharedArrayBuffer(8, { maxByteLength: 16 });",
  "builtins.Temporal": "Temporal.Now;",
  "builtins.TypedArray.constructor_without_parameters": "new Uint8Array();",
  classes: "(class {});",
  "classes.constructor": "(class { constructor() {} });",
  "classes.extends": "(class extends Object {});",
  "classes.private_class_fields": "(class { #field; });",
  "classes.private_class_fields_in": "(class { #field; has(value) { return #field in value; } });",
  "classes.private_class_methods": "(class { #method() {} });",
  "classes.public_class_fields": "(class { field; });",
  "classes.static": "(class { static method() {} });",
  "classes.static.class_fields": "(class { static field; });",
  "classes.static.initialization_blocks": "(class { static {} });",
  "functions.arguments.callee": "(function () { arguments.callee; });",
  "functions.arrow_functions": "() => {};",
  "functions.arrow_functions.trailing_comma": "(a,) => a;",
  "functions.block_level_functions": '"use strict"; { function inner() {} }',
  "functions.default_parameters": "(function (a = 1) {});",
  "functions.default_parameters.destructured_parameter_with_default_value_assignment":
    "(function ([a] = [1]) {});",
  "functions.default_parameters.parameters_without_defaults_after_default_parameters":
    "(function (a = 1, b) {});",
  "functions.get.computed_property_names": '({ get ["name"]() { return 1; } });',
  "functions.method_definitions.async_generator_methods": "({ async *method() {} });",
  "functions.method_definitions.async_methods": reportedAs(
    "async-await",
    "({ async method() {} });",
  ),
  "functions.rest_parameters": "(function (...values) {});",
  "functions.rest_parameters.destructuring": reportedAs(
    "destructuring",
    "(function (...[first]) {});",
  ),
  "functions.set.computed_property_names": '({ set ["name"](value) {} });',
  "grammar.hashbang_comments": "#!/usr/bin/env node",
  "grammar.numeric_separators": "1_000;",
  "grammar.template_literals.template_literal_revision": "String.raw`\\unicode`;",
  "grammar.trailing_commas.trailing_commas_in_dynamic_import": 'import("./module.js",);',
  "grammar.trailing_commas.trailing_commas_in_functions": "String(1,);",
  "operators.async_function": "(async function () {});",
  "operators.async_generator_function": "(async function* () {});",
  "operators.await": "(async function () { await 1; });",
  "operators.await.top_level": "await 1; export {};",
  "operators.class": "(class {});",
  "operators.destructuring": "const { a } = {};",
  "operators.destructuring.computed_property_names": 'const { ["a"]: a } = {};',
  "operators.destructuring.rest_in_arrays": "const [...a] = [];",
  "operators.destructuring.rest_in_objects": "const { ...a } = {};",
  "operators.exponentiation": "2 ** 2;",
  "operators.exponentiation_assignment": "let a = 2; a **= 2;",
  "operators.function.trailing_comma": reportedAs("functions", "(function (a,) {});"),
  "operators.generator_function": "(function* () {});",
  "operators.generator_function.trailing_comma": "(function* (a,) {});",
  "operators.import": 'import("./module.js");',
  "operators.import.defer": 'import.defer("./module.js");',
  "operators.import_meta": "import.meta.url;",
  "operators.import_meta.resolve": 'import.meta.resolve("./module.js");',
  "operators.logical_and_assignment": "let a = 1; a &&= 2;",
  "operators.logical_or_assignment": "let a = 1; a ||= 2;",
  "operators.new_target": "(function () { new.target; });",
  "operators.nullish_coalescing": "let a = 1 ?? 2;",
  "operators.nullish_coalescing_assignment": reportedAs("logical-assignments", "let a; a ??= 2;"),
  "operators.object_initializer.spread_properties": reportedAs("spread", "({ ...{} });"),
  "operators.optional_chaining": "({})?.a;",
  "operators.spread.spread_in_object_literals": "({ ...{} });",
  "operators.super": "(class extends Object { constructor() { super(); } });",
  "operators.yield": "(function* () { yield; });",
  "operators.yield_star": "(function* () { yield* []; });",
  "regular_expressions.character_escape.unicode": "/\\u{61}/u;",
  "regular_expressions.lookbehind_assertion": "/(?<=a)b/;",
  "regular_expressions.modifier": "/(?i:a)/;",
  "regular_expressions.named_backreference": "/(?<name>a)\\k<name>/;",
  "regular_expressions.named_capturing_group": "/(?<name>a)/;",
  "regular_expressions.named_capturing_group.duplicate_named_capturing_groups":
    "/(?<name>a)|(?<name>b)/;",
  "regular_expressions.unicode_character_class_escape": "/\\p{Letter}/u;",
  "statements.async_function": "async function f() {}",
  "statements.async_generator_function": "async function* f() {}",
  "statements.await_using": "async function f() { await using a = null; }",
  "statements.class": "class A {}",
  "statements.export": "export const a = 1;",
  "statements.export.arbitrary_module_namespace_identifier_names":
    'const a = 1; export { a as "a name" };',
  "statements.export.default": "export default 1;",
  "statements.export.namespace": 'export * as a from "./module.js";',
  "statements.for_await_of": reportedAs(
    "async-generators",
    "async function f() { for await (const a of []); }",
  ),
  "statements.for_of.async_iterators": reportedAs(
    "async-generators",
    "async function f() { for await (const a of (async function* () {})()); }",
  ),
  "statements.function.trailing_comma_in_parameters": "function f(a,) {}",
  "statements.generator_function": "function* f() {}",
  "statements.generator_function.IteratorResult_object": "(function* () {})().next();",
  "statements.generator_function.not_constructable_with_new": "function* f() {} new f();",
  "statements.generator_function.trailing_comma_in_parameters": reportedAs(
    "functions",
    "function* f(a,) {}",
  ),
  "statements.import": 'import "./module.js";',
  "statements.import.arbitrary_module_namespace_identifier_names":
    'import { "a name" as a } from "./module.js"; a;',
  "statements.import.defer": 'import defer * as a from "./module.js"; a;',
  "statements.import.import_assertions": 'import "./data.json" assert { type: "json" };',
  "statements.import.import_assertions.type_css": 'import "./style.css" assert { type: "css" };',
  "statements.import.import_assertions.type_json": 'import "./data.json" assert { type: "json" };',
  "statements.import.import_attributes": 'import "./data.bin" with { type: "bytes" };',
  "statements.import.import_attributes.type_css": 'import "./style.css" with { type: "css" };',
  "statements.import.import_attributes.type_json": 'import "./data.json" with { type: "json" };',
  "statements.import.import_attributes.type_text": 'import "./text.txt" with { type: "text" };',
  "statements.let": "let a = 1;",
  "statements.try_catch.optional_catch_binding": "try {} catch {}",
  "statements.using": "{ using a = null; }",
  "statements.with": "with ({}) {}",
};

/** The constructors that browser-compat-data shortens to `TypedArray`, with their features. */
const TYPED_ARRAY_FEATURES = new Map(
  Object.entries(features).flatMap(([featureId, feature]) =>
    ("compat_features" in feature ? (feature.compat_features ?? []) : []).flatMap((key) => {
      const name = /^javascript\.builtins\.(\w+Array)\.\1$/.exec(key)?.[1];
      return name ? [/** @type {const} */ ([name, featureId])] : [];
    }),
  ),
);

export const TYPED_ARRAYS = [...TYPED_ARRAY_FEATURES.keys()];

/**
 * The property names behind the `RegExp` keys that stand for more than one.
 * https://github.com/tc39/proposal-regexp-legacy-features
 *
 * @type {ReadonlyMap<string, readonly string[]>}
 */
export const REGEXP_PROPERTIES = new Map([
  ["input", ["input", "$_"]],
  ["lastMatch", ["lastMatch", "$&"]],
  ["lastParen", ["lastParen", "$+"]],
  ["leftContext", ["leftContext", "$`"]],
  ["rightContext", ["rightContext", "$'"]],
  ["n", ["$1", "$2", "$3", "$4", "$5", "$6", "$7", "$8", "$9"]],
]);

/** Static members, whose report names the namespace. */
const TEMPORAL_STATICS = /^Temporal\.(?:Now\.\w+|\w+\.(?:compare|from\w*))$/;

/** The instance types that no constructor gives. */
const INSTANCE_TYPES = new Map([
  ["AsyncGenerator", "AsyncGenerator<unknown>"],
  ["BigInt", "bigint"],
  ["Generator", "Generator<unknown>"],
  ["Intl.Segments", "Intl.Segments"],
  ["Iterator", "IteratorObject<unknown>"],
  ["Symbol", "symbol"],
]);

/** @param {string} owner @param {string} property @returns {KeyUse} */
function memberUse(owner, property) {
  const access = /^[\w$]+$/.test(property) ? `.${property}` : `[${JSON.stringify(property)}]`;
  const member = `${owner}${access}`;
  const type = INSTANCE_TYPES.get(owner) ?? `InstanceType<typeof ${owner}>`;
  return {
    // The key does not say whether the member is static, so this tries both.
    code: `declare const value: ${type}; value${access}; ${member}; ${member}(); new ${member}();`,
    subjects: [
      `'${owner}.${property}'`,
      `'${owner}.prototype.${property}'`,
      `The '${property}' member of `,
    ],
  };
}

/**
 * The uses that a report must cover before the key counts as detected.
 *
 * @param {string} compatKey
 * @returns {readonly KeyUse[]}
 */
export function usesOf(compatKey) {
  const written = WRITTEN_USES[compatKey.replace("javascript.", "")];
  if (written) return [typeof written === "string" ? { code: written } : written];

  const path = /^javascript\.builtins\.([\w.]+)$/.exec(compatKey)?.[1];
  if (!path) return [];
  const option = /^((?:\w+\.)?(\w+))\.\2(?:\.options_parameter)?\.options_(\w+)_parameter$/.exec(
    path,
  );
  if (option) {
    const object = `{ ${option[3]}: 1 }`;
    return [{ code: `new ${option[1]}(${object}, ${object}, ${object});` }];
  }
  const withoutArguments = /^(\w+)\.\1\.constructor_without_parameters$/.exec(path)?.[1];
  if (withoutArguments) return [{ code: `new ${withoutArguments}();` }];
  const constructor = /^((?:\w+\.)?(\w+))\.\2$/.exec(path)?.[1];
  if (constructor)
    return [{ code: `new ${constructor}();` }, { code: `(class extends ${constructor} {});` }];
  const trap = /^Proxy\.handler\.(\w+)$/.exec(path)?.[1];
  if (trap) return [{ code: `new Proxy({}, { ${trap}() {} });` }];

  if (TEMPORAL_STATICS.test(path))
    return [{ code: `${path}();`, subjects: ["'Temporal'", "'Temporal.Now'"] }];
  const [, owner, property] = /^((?:(?:Intl|Temporal)\.)?\w+)\.(\w+)$/.exec(path) ?? [];
  if (!owner) return path.includes(".") ? [] : [{ code: `${path}; new ${path}();` }];
  if (owner === "TypedArray") {
    return [...TYPED_ARRAY_FEATURES].map(([name, featureId]) =>
      // The feature of a newer constructor reports a call of the static methods that it inherits.
      featureId !== "typed-arrays" && ["from", "of"].includes(property)
        ? reportedAs(featureId, `${name}.${property}();`)
        : memberUse(name, property),
    );
  }
  const properties = (owner === "RegExp" && REGEXP_PROPERTIES.get(property)) || [property];
  return properties.map((name) => memberUse(owner, name));
}
