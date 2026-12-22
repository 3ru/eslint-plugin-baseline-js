import type { Scope } from "eslint";
import type { Node } from "estree";
import type { Machine } from "./machine";
import type { AbstractObject, Arguments, Thing, Value } from "./objects";
import type { Cell } from "./state";

/** A place that a `break`, `continue`, `throw` or `return` goes to. */
export interface JumpTarget {
  readonly kind: "loop" | "iteration" | "switch" | "block" | "try" | "function";
  readonly label?: string;
  readonly leave: () => false;
}

export interface Context {
  readonly self: Value;
  /** The object whose prototype `super` reads. */
  readonly home?: AbstractObject;
  /** Runs `super()`. */
  readonly initializeParent?: (args: Arguments) => void;
}

/** What one call site keeps between its calls of a function, so that repeated runs can converge. */
interface Memory {
  readonly variables: Map<Scope.Variable, Cell<Thing>>;
  readonly objects: Map<Node, Map<unknown, AbstractObject>>;
  readonly calls: Map<Node, Map<Node, Memory>>;
}

/** One activation of the module body, a function, or a class initializer. */
export interface Frame extends Context {
  readonly scope: Scope.Scope | null;
  readonly parent?: Frame;
  readonly memory: Memory;
  readonly targets: JumpTarget[];
  readonly returned: Thing[];
  /** What the current statement awaits. */
  awaited?: Value;
  /** Whether a queued job runs the rest of the body. */
  isSuspended: boolean;
}

/** Owns the activation that runs now. */
export class Frames {
  current: Frame;

  constructor(machine: Machine) {
    const { globalScope } = machine.sourceCode.scopeManager;
    this.current = createFrame(createMemory(), globalScope, undefined, { self: [undefined] });
  }

  /** An activation that `site` starts. It keeps what an earlier one from the same site left. */
  activate(
    site: Node,
    code: Node,
    scope: Scope.Scope | null,
    parent: Frame,
    context: Context,
  ): Frame {
    const calls = entryOf(this.current.memory.calls, site, () => new Map());
    return createFrame(entryOf(calls, code, createMemory), scope, parent, context);
  }

  within<Result>(frame: Frame, action: () => Result): Result {
    const previous = this.current;
    this.current = frame;
    const result = action();
    this.current = previous;
    return result;
  }
}

function createFrame(
  memory: Memory,
  scope: Scope.Scope | null,
  parent: Frame | undefined,
  { self, home, initializeParent }: Context,
): Frame {
  const context = { self, home, initializeParent };
  return { memory, scope, parent, ...context, targets: [], returned: [], isSuspended: false };
}

function createMemory(): Memory {
  return { variables: new Map(), objects: new Map(), calls: new Map() };
}

export function entryOf<Key, Entry>(map: Map<Key, Entry>, key: Key, create: () => Entry): Entry {
  let entry = map.get(key);
  if (!entry) {
    entry = create();
    map.set(key, entry);
  }
  return entry;
}
