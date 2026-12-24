import type { Scope } from "eslint";
import type { Node } from "estree";
import { entryOf } from "../memoize";
import { contains } from "../source-index";
import type { Generator } from "./generators";
import type { Machine } from "./machine";
import type { AbstractObject, Arguments, Thing, Value } from "./objects";
import type { Cell, Path } from "./state";
import type { FunctionNode } from "./syntax";
import { createTask, type Rest, type Task } from "./tasks";

/** A place that a `break`, `continue` or `return` goes to, or a `finally` block on its way. */
export interface JumpTarget {
  readonly kind: "loop" | "iteration" | "switch" | "block" | "function" | "finally";
  readonly label?: string;
  /** Goes to the place. For a `finally` block, runs it and returns whether the jump goes on. */
  readonly leave: Path;
  readonly outer?: JumpTarget;
  /** What follows the statement of a `finally` block. */
  readonly rest?: Rest;
}

export interface Context {
  readonly self: Value;
  /** The object whose prototype `super` reads. */
  readonly home?: AbstractObject;
  /** Runs before the body, once the parameters are bound. */
  readonly start?: () => void;
  /** Runs `super()`. */
  readonly initializeParent?: (args: Arguments) => void;
}

/** What one place keeps between its runs of some code, so that repeated runs can converge. */
export interface Memory {
  readonly variables: Map<Scope.Variable, Cell<Thing>>;
  readonly objects: Map<Node, Map<unknown, AbstractObject>>;
  /** By the place that starts them. */
  readonly runs: Map<Node, Map<Run, Memory>>;
}

/** The function that a call runs, or a pass of a loop: its number, or which one if none is known. */
type Run = Node | number | "latest" | "earlier";

/** One activation of the module body, a function, or a class initializer. */
export interface Frame extends Context {
  self: Value;
  readonly scope: Scope.Scope | null;
  readonly parent?: Frame;
  /** The place whose pass this is, if the frame is a part of the activation around it. */
  readonly loop?: Node;
  readonly memory: Memory;
  /** The innermost place that a jump can go to. */
  target?: JumpTarget;
  readonly returned: Thing[];
  /** The call that started a function other than an arrow function, and its `arguments`. */
  passed?: { readonly args: Arguments; readonly node: FunctionNode; list?: AbstractObject };
  /** Only an async function and the module have one. */
  readonly task?: Task;
  /** The generator whose body the activation runs. */
  generator?: Generator;
}

/** Owns the activation that runs now. */
export class Frames {
  current: Frame;
  readonly outermost: Frame;

  constructor(machine: Machine) {
    const { globalScope } = machine.sourceCode.scopeManager;
    const context = { self: [undefined] };
    this.current = createFrame(createMemory(), globalScope, undefined, context, createTask());
    this.outermost = this.current;
  }

  /** The activation that `arguments` belongs to. An arrow function has none. */
  get called(): Frame | undefined {
    let owner: Frame | undefined = this.current;
    while (owner && (owner.loop || !owner.passed)) owner = owner.parent;
    return owner;
  }

  /** An activation that `site` starts. It keeps what an earlier one from the same site left. */
  activate(
    site: Node,
    code: Node,
    scope: Scope.Scope | null,
    parent: Frame,
    context: Context,
    task?: Task,
  ): Frame {
    return createFrame(this.memoryOf(site, code), scope, parent, context, task);
  }

  /**
   * One pass of a loop, or of an operation that calls a function for each element. What a pass
   * declares and makes is not what another one does. It stands beside the pass that is under way.
   */
  pass(loop: Node, run: number | "latest" | "earlier"): Frame {
    const { current } = this;
    const parent = this.passOf(loop)?.parent ?? current;
    return { ...current, loop, parent, memory: this.memoryOf(loop, run, parent) };
  }

  /** The pass of a loop that the current code is a part of. */
  passOf(loop: Node): Frame | undefined {
    let owner: Frame | undefined = this.current;
    while (owner && owner.loop !== loop) owner = owner.parent;
    return owner;
  }

  /** The nearest activation or pass around the current code that has the variable. */
  ownerOf({ scope: { block, variableScope } }: Scope.Variable): Frame {
    const [start] = block.range ?? [0];
    const isOwner = ({ loop, scope }: Frame) =>
      loop ? contains(loop, start) : scope === variableScope;
    let owner = this.current;
    while (owner.parent && !isOwner(owner)) owner = owner.parent;
    return owner;
  }

  private memoryOf(site: Node, run: Run, { memory }: Frame = this.current): Memory {
    const runs = entryOf(memory.runs, site, () => new Map<Run, Memory>());
    return entryOf(runs, run, createMemory);
  }

  /** An activation of the same code that shares no object and no variable with the current one. */
  beside(): Frame {
    const { scope, parent, ...context } = this.current;
    return createFrame(createMemory(), scope, parent, context);
  }

  within<Result>(frame: Frame, action: () => Result): Result {
    const previous = this.current;
    this.current = frame;
    try {
      return action();
    } finally {
      this.current = previous;
    }
  }
}

function createFrame(
  memory: Memory,
  scope: Scope.Scope | null,
  parent: Frame | undefined,
  { self, home, initializeParent }: Context,
  task?: Task,
): Frame {
  const context = { self, home, initializeParent };
  return { memory, scope, parent, ...context, returned: [], task };
}

export function createMemory(): Memory {
  return { variables: new Map(), objects: new Map(), runs: new Map() };
}
