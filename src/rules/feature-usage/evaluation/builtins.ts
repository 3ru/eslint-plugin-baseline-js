import type { Node } from "estree";
import type { Value } from "./objects";

export interface Invocation {
  readonly self: Value;
  readonly args: readonly Value[];
  readonly at: Node;
}

/**
 * The effect of each specified operation that writes members, moves them, or runs a callback at a
 * specified time. The key is the name the specification uses. Everything else is an unknown call,
 * which leaves the members of its arguments alone and may run the functions it receives.
 */
export type Builtins = Readonly<Record<string, (invocation: Invocation) => Value>>;

export function createBuiltins(): Builtins {
  throw new Error("not implemented");
}
