import type { Node } from "estree";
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
