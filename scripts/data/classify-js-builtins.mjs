import ts from "typescript";
import { createLibraryProgram } from "./library-program.mjs";

/** @typedef {import("../../src/baseline/types").DescriptorPattern} DescriptorPattern */

// https://tc39.es/ecma262/#table-the-typedarray-constructors
export const TYPED_ARRAYS = [
  "Int8Array",
  "Uint8Array",
  "Uint8ClampedArray",
  "Int16Array",
  "Uint16Array",
  "Int32Array",
  "Uint32Array",
  "BigInt64Array",
  "BigUint64Array",
  "Float16Array",
  "Float32Array",
  "Float64Array",
];

// These constructors are newer than `TypedArray.from` and `TypedArray.of`. Their own reports cover a
// call of either method.
const NEWER_TYPED_ARRAYS = new Set(["BigInt64Array", "BigUint64Array", "Float16Array"]);

/**
 * Spellings of the static `RegExp` properties that browser-compat-data describes under one key.
 * The key `n` stands for `$1` to `$9`.
 * https://github.com/mdn/browser-compat-data/blob/main/javascript/builtins/RegExp.json
 *
 * @type {ReadonlyMap<string, string>}
 */
export const REGEXP_ALIASES = new Map([
  ["$_", "input"],
  ["$&", "lastMatch"],
  ["$+", "lastParen"],
  ["$`", "leftContext"],
  ["$'", "rightContext"],
  ["$1", "n"],
  ["$2", "n"],
  ["$3", "n"],
  ["$4", "n"],
  ["$5", "n"],
  ["$6", "n"],
  ["$7", "n"],
  ["$8", "n"],
  ["$9", "n"],
]);

// The built-ins that stay the engine's when something is assigned to them. They have a setter, or the
// engine acts on the new value: it cuts an array, and starts the next match of a pattern there.
// https://github.com/tc39/proposal-regexp-legacy-features#additional-properties-of-the-regexp-constructor
// https://tc39.es/ecma262/#sec-array-exotic-objects-defineownproperty-p-desc
// https://tc39.es/ecma262/#sec-regexpbuiltinexec
const SETTABLE = new Set(["RegExp.input", "RegExp.$_", "RegExp.lastIndex", "Array.length"]);

// The data properties that an assignment changes or adds, as on any other object.
// https://tc39.es/ecma262/#sec-error.prototype.message
// https://tc39.es/ecma262/#sec-installerrorcause
// https://tc39.es/ecma262/#sec-aggregate-error
// https://tc39.es/ecma262/#sec-object.prototype.constructor
// https://tc39.es/proposal-explicit-resource-management/#sec-suppressederror
// https://tc39.es/proposal-temporal/#sec-value-properties-of-the-temporal-object
const REPLACEABLE = new Set([
  "Error.message",
  "Error.name",
  "Error.cause",
  "AggregateError.errors",
  "Object.constructor",
  "SuppressedError.error",
  "SuppressedError.suppressed",
  "Temporal.Now",
]);

// The properties of instances that no program can delete or redefine.
// https://tc39.es/ecma262/#sec-properties-of-array-instances-length
// https://tc39.es/ecma262/#sec-lastindex
// https://tc39.es/ecma262/#sec-properties-of-string-instances-length
const FIXED = new Set(["Array.length", "RegExp.lastIndex", "String.length"]);

const { checker, location } = createLibraryProgram();
const globals = new Map(
  checker
    .getSymbolsInScope(
      location,
      ts.SymbolFlags.Value | ts.SymbolFlags.Type | ts.SymbolFlags.Namespace,
    )
    .map((symbol) => [symbol.name, symbol]),
);

/** @param {string} owner a global such as `Map`, or a namespace member such as `Intl.Locale` */
function librarySymbol(owner) {
  const [name, ...path] = owner.split(".");
  let symbol = globals.get(name);
  for (const segment of path) {
    symbol &&= checker.getExportsOfModule(symbol).find((exported) => exported.name === segment);
  }
  return symbol;
}

/** @param {ts.Symbol} symbol @returns {"construct" | "call" | "read"} */
function useOf(symbol) {
  const type = checker.getTypeOfSymbolAtLocation(symbol, location);
  if (type.getConstructSignatures().length > 0) return "construct";
  return type.getCallSignatures().length > 0 ? "call" : "read";
}

/**
 * What an assignment to a built-in does. It replaces a function. Everything that no list names is an
 * accessor without a setter or a fixed value, so the engine refuses the assignment.
 *
 * @param {string} owner @param {string} prop @param {ts.Symbol} member
 * @returns {import("../../src/baseline/types").PropertyTraits}
 */
function propertyTraits(owner, prop, member) {
  const path = `${owner}.${prop}`;
  const isReplaced = useOf(member) !== "read" || REPLACEABLE.has(path);
  return {
    ...(!isReplaced && { write: SETTABLE.has(path) ? "sets" : "keeps" }),
    ...(FIXED.has(path) && { fixed: true }),
  };
}

/** @param {string} owner @param {string} prop @returns {DescriptorPattern[]} */
function classifyMember(owner, prop) {
  const symbol = librarySymbol(owner);
  // TypeScript's `Iterator` is the protocol. The built-in class is `IteratorObject`.
  const instanceSymbol = owner === "Iterator" ? globals.get("IteratorObject") : symbol;
  if (!symbol || !instanceSymbol) return [];
  const value = checker.getTypeOfSymbolAtLocation(symbol, location);
  const instance = checker.getDeclaredTypeOfSymbol(instanceSymbol);
  // `Math` is one object, so its value has the interface type and there are no instances.
  const instanceMember = instance === value ? undefined : instance.getProperty(prop);
  if (instanceMember) {
    const traits = propertyTraits(owner, prop, instanceMember);
    return [{ kind: "instanceMember", iface: symbol.name, prop, ...traits }];
  }
  // `no-temporal` reports a static member at the namespace. All of Temporal has one status.
  if (owner.startsWith("Temporal.")) return [];
  const member = value.getProperty(prop);
  if (!member) return [];
  const use = useOf(member);
  if (use === "construct") return [{ kind: "newMember", base: owner, prop }];
  if (use === "call") return [{ kind: "callStatic", base: owner, prop }];
  const traits = propertyTraits(owner, prop, member);
  // The rest are constants. The static members of `RegExp` are accessors, and the name of a function
  // can be redefined: https://tc39.es/ecma262/#sec-function-instances-name
  const isConstant = traits.write === "keeps" && owner !== "RegExp" && prop !== "name";
  return [
    { kind: "staticMember", base: owner, prop, ...traits, ...(isConstant && { fixed: true }) },
  ];
}

/** @param {string} owner @returns {DescriptorPattern[]} */
function classifyConstructor(owner) {
  const symbol = librarySymbol(owner);
  if (!symbol || useOf(symbol) !== "construct") return [];
  const dot = owner.lastIndexOf(".");
  if (dot === -1) return [{ kind: "newIdent", name: owner }];
  return [{ kind: "newMember", base: owner.slice(0, dot), prop: owner.slice(dot + 1) }];
}

/**
 * browser-compat-data and TypeScript's library both call this constructor parameter `options`.
 *
 * @param {string} owner @param {string} option @returns {DescriptorPattern[]}
 */
function classifyConstructorOption(owner, option) {
  const symbol = librarySymbol(owner);
  if (!symbol) return [];
  const signatures = checker.getTypeOfSymbolAtLocation(symbol, location).getConstructSignatures();
  const index = Math.max(
    ...signatures.map(({ parameters }) => parameters.findIndex(({ name }) => name === "options")),
  );
  if (index < 0) return [];
  // An error installs a cause that is present, even as `undefined`.
  // https://tc39.es/ecma262/#sec-installerrorcause
  const keys = option === "cause" ? { keyValues: [{ key: option }] } : { hasKeys: [option] };
  return [{ kind: "newWithOptions", name: owner, objectArg: { index, ...keys } }];
}

/**
 * Convert a built-in compat key into the patterns that use it. A key that TypeScript's library
 * cannot place returns no pattern, and `check:mapping` then asks for a manual row or a reason.
 *
 * @param {string} compatKey
 * @returns {DescriptorPattern[]}
 */
export function classifyJsBuiltinCompatFeature(compatKey) {
  const constructorOption =
    /^javascript\.builtins\.((?:\w+\.)?(\w+))\.\2(?:\.options_parameter)?\.options_(\w+)_parameter$/.exec(
      compatKey,
    );
  if (constructorOption) {
    const [, owner, , option] = constructorOption;
    return classifyConstructorOption(owner, option);
  }

  const withoutArguments = /^javascript\.builtins\.(\w+)\.\1\.constructor_without_parameters$/.exec(
    compatKey,
  );
  if (withoutArguments) {
    return [{ kind: "newIdent", name: withoutArguments[1], withoutArguments: true }];
  }

  const member = /^javascript\.builtins\.((?:\w+\.)?(\w+))\.(\w+)$/.exec(compatKey);
  if (!member) return [];
  const [, owner, ownerName, prop] = member;
  if (prop === ownerName) return classifyConstructor(owner);
  if (owner === "TypedArray") {
    return TYPED_ARRAYS.flatMap((name) => classifyMember(name, prop)).filter(
      (pattern) => pattern.kind !== "callStatic" || !NEWER_TYPED_ARRAYS.has(pattern.base),
    );
  }
  if (owner !== "RegExp") return classifyMember(owner, prop);
  const aliases = [...REGEXP_ALIASES].filter(([, name]) => name === prop).map(([alias]) => alias);
  return [prop, ...aliases].flatMap((name) => classifyMember(owner, name));
}
