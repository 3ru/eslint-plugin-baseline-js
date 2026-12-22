import type { Node } from "estree";
import type { Machine } from "./machine";
import type { Arguments, Value } from "./objects";
import { union } from "./state";

interface Invocation {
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
  return args.values[index] ?? (args.open ? [machine.heap.typed(at)] : undefinedValue);
}

export function keysIn(value: Value): readonly string[] {
  return value.every((item) => typeof item === "string" || typeof item === "number")
    ? value.map(String)
    : [];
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
