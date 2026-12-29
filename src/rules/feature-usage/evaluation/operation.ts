import type { Node } from "estree";
import type ts from "typescript";
import { getValueSource, unwrap } from "../../../util/ast";
import type { PlatformTypes } from "../platform-types";
import type { SourceIndex } from "../source-index";
import { maxAlternatives } from "./limits";
import type { Machine } from "./machine";
import { AbstractObject, type Arguments, type Thing, type Value } from "./objects";
import { union, unseen } from "./state";

export interface Invocation {
  readonly self: Value;
  readonly args: Arguments;
  readonly at: Node;
}

/** The effect of a built-in function, as its specification states it. */
export type Operation = (machine: Machine, invocation: Invocation) => Value;

export const undefinedValue: Value = [undefined];

/** What code outside the file passes. */
export const anyArguments: Arguments = { values: [], open: true };

export function argument({ args, at }: Invocation, index: number, machine: Machine): Value {
  if (index in args.values || !args.open) return args.values[index] ?? undefinedValue;
  return union([args.rest ?? [machine.heap.typed(at)], undefinedValue]);
}

/** What a value can be where an operation throws for `null` and `undefined`. */
export function present(value: Value): Value {
  return value.filter((thing) => thing !== null && thing !== undefined);
}

/** The names that a key can give a member, or `any` if only a run tells one of them. */
export type Keys = readonly string[] | "any";

export function keysIn(value: Value): Keys {
  const keys = value.map((item) => {
    if (item instanceof AbstractObject) return item.origin.key;
    // Only a symbol can have the internal name `@@iterator`.
    if (typeof item === "string" && item.startsWith("@@")) return `@${item}`;
    return typeof item === "string" || typeof item === "number" ? String(item) : undefined;
  });
  return keys.every((key) => key !== undefined) ? keys : "any";
}

/** A cast on the source of a member, binding or call can assert a key it never supplies. */
export function canSupplyKey(index: SourceIndex, types: PlatformTypes, place: Node): boolean {
  let given: Node | null | undefined;
  if (place.type === "MemberExpression") given = place.object;
  if (place.type === "CallExpression") given = place.callee;
  if (place.type === "Identifier") {
    const definition = index.variableOf(place)?.defs[0];
    if (definition?.type === "Variable" && definition.node.id.type !== "Identifier")
      given = definition.node.init;
  }
  if (!given) return true;
  const source = getValueSource(given, index.sourceCode);
  if (source === given) return true;
  // A later guard can narrow an alias. Compare the value at its declaration.
  const alias = given.type === "Identifier" ? index.variableOf(given)?.defs[0] : undefined;
  const init = alias?.type === "Variable" ? alias.node.init : undefined;
  return supportsAssertion(types, types.typeAt(source), types.typeAt(init ?? given));
}

function supportsAssertion(
  types: PlatformTypes,
  before: ts.Type | undefined,
  after: ts.Type | undefined,
): boolean {
  if (!before || !after || types.isAny(before)) return false;
  return (
    before === after || types.branches(before).every((part) => types.isAssignable(part, after))
  );
}

/** The names that a key's type gives when the caller is outside the file. */
export function typedKeys(
  index: SourceIndex,
  types: PlatformTypes,
  expression: Node,
  value?: Value,
): Keys {
  const key = unwrap(expression);
  if (key.type !== "Identifier" && key.type !== "MemberExpression") return "any";
  const symbol = types.symbolKey(key);
  const names = symbol ? [] : types.literalKeys(key);
  if (!symbol && (!names.length || names.length > maxAlternatives)) return "any";
  const keys = symbol ? [symbol.prop] : keysIn(names);
  // Alias analysis only needs possible names. A definite write must agree with the value
  // behind any assertions or arguments, or follow a narrowing test.
  if (!value || keys === "any" || keys.length !== 1) return keys;

  function agrees(node: Node): boolean {
    if (symbol) return types.symbolKey(node)?.prop === symbol.prop;
    const given = types.literalKeys(node);
    return given.length === 1 && given[0] === names[0];
  }

  function narrowed(node: Node): boolean {
    if (node.type !== "Identifier") return false;
    const variable = index.variableOf(node);
    if (variable?.defs.length !== 1 || index.changesTo(variable).length) return false;
    const [definition] = variable.defs;
    const init = definition.type === "Variable" && definition.node.init;
    return !agrees(definition.name) && !(init && agrees(init)) && agrees(node);
  }

  // A default or a branch can supply the same name as a declared key.
  const matches = value.every((item) => {
    if (!(item instanceof AbstractObject)) return !symbol && item === names[0];
    const { place, origin } = item;
    if (item.knownBy !== "type" || !place || !agrees(place)) return false;
    // A caller can assert the shape of the object before the callee extracts its key.
    if (origin.suppliedAs && !supportsAssertion(types, origin.suppliedBy, origin.suppliedAs()))
      return false;
    return canSupplyKey(index, types, place);
  });
  return matches || narrowed(key) || narrowed(getValueSource(key, index.sourceCode)) ? keys : "any";
}

/** Runs an action for each name that a key can give, or another one if only a run tells it. */
export function eachKey(
  { model }: Machine,
  keys: Keys,
  known: (name: string) => void,
  unknown: () => void,
): void {
  if (keys === "any") unknown();
  else model.each(keys, known);
}

/** Whether a value is a primitive one that the file shows. */
export function isConstant(thing: Thing): thing is Exclude<Thing, AbstractObject | typeof unseen> {
  return thing !== unseen && !(thing instanceof AbstractObject);
}

export function callEach(
  machine: Machine,
  callees: Value,
  self: Value,
  args: Arguments,
  at: Node,
): Value {
  const results: Value[] = [];
  machine.model.each(callees, (callee) => {
    if (callee !== undefined) results.push(machine.calls.call(callee, self, args, at));
  });
  return union(results);
}
