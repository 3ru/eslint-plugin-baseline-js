import type { Node } from "estree";
import type { Child } from "../source-index";
import type { Settlers } from "./jobs";
import { maxRounds, maxWaits } from "./limits";
import type { Machine } from "./machine";
import type { Value } from "./objects";
import type { Path } from "./state";
import { enclosingFunction } from "./syntax";

/** How a statement goes on from a part of it that an `await` interrupts. */
export interface Rest {
  readonly goOn: (rest: Path) => boolean;
  readonly outer?: Rest;
}

/** A run of code that an `await` can interrupt: of an async function, or of the module. */
export interface Task extends Partial<Settlers> {
  /** What starts again after an `await` in it, and the values that it has by now. */
  step?: { readonly code: Path; readonly values: Map<Node, Value> };
  /** A step that starts again. It takes the values up to the `await` where it ended. */
  replay?: { readonly node: Node; readonly values: ReadonlyMap<Node, Value> };
  rest?: Rest;
  /** How often each `await` interrupted the run. */
  readonly interruptions: Map<Node, number>;
  /** How many jobs wait to go on with the run. */
  waiting: number;
}

/** The module has no promise. */
export function createTask(promise: Partial<Settlers> = {}): Task {
  return { ...promise, interruptions: new Map(), waiting: 0 };
}

/**
 * Splits a run at each `await`. The rest of it is a job, as in ECMAScript. The evaluator cannot keep
 * its own calls for the job, so every statement says how it goes on from a part of it.
 */
export class Tasks {
  constructor(private readonly machine: Machine) {}

  private get current(): Task | undefined {
    return this.machine.frames.current.task;
  }

  /** Runs code that starts again after an `await` in it. */
  step(code: Path): boolean {
    const { current } = this;
    if (!current) return code();
    const { step } = current;
    current.step = { code, values: new Map() };
    try {
      return code();
    } finally {
      current.step = step;
    }
  }

  /** What follows the statement that is under way. */
  get rest(): Rest | undefined {
    return this.current?.rest;
  }

  /** Runs a part of a statement. After an `await` in the part, `goOn` runs the rest of both. */
  part(part: Path, goOn: (rest: Path) => boolean, outer = this.rest): boolean {
    const { current } = this;
    if (!current) return part();
    const { rest } = current;
    current.rest = { goOn, outer };
    try {
      return part();
    } finally {
      current.rest = rest;
    }
  }

  /** Runs a part inside something that also surrounds the rest of the part after an `await`. */
  around(part: Path, surround: (part: Path) => boolean): boolean {
    return surround(() => this.part(part, (rest) => this.around(rest, surround)));
  }

  /** Runs something for each item in order. `resumed` takes the place of the first run. */
  inOrder<Item>(
    items: readonly Item[],
    run: (item: Item, index: number) => boolean,
    start = 0,
    resumed?: Path,
  ): boolean {
    for (let at = start; at < items.length; at++) {
      const part = (at === start && resumed) || (() => run(items[at], at));
      if (!this.part(part, (rest) => this.inOrder(items, run, at, rest))) return false;
    }
    return true;
  }

  /** The value that a node had before the `await` that interrupted the current step. */
  known(node: Node): Value | undefined {
    return this.current?.replay?.values.get(node);
  }

  record(node: Node, value: Value): Value {
    this.current?.step?.values.set(node, value);
    return value;
  }

  /** Gives what a value settles to, or leaves the function and queues what follows the `await`. */
  wait(node: Node, awaited: Value, turns?: number): Value {
    const { frames, jobs, state, statements } = this.machine;
    const { current } = frames;
    const { task } = current;
    if (task?.replay?.node === node) {
      task.replay = undefined;
      return jobs.receive(awaited, node);
    }
    const count = task?.interruptions.get(node) ?? 0;
    // Code that repeats without a known end would queue jobs without an end.
    const limit = state.isUnconditional ? maxRounds : maxWaits;
    if (!task?.step || count >= limit) {
      if (enclosingFunction(node as Child)) statements.mayStop();
      jobs.passTime(awaited);
      return jobs.receive(awaited, node);
    }
    const { rest, step } = task;
    const replay = { node, values: new Map(step.values) };
    task.interruptions.set(node, count + 1);
    task.waiting++;
    const repeatStep = () => {
      task.replay = replay;
      try {
        return this.step(step.code);
      } finally {
        task.replay = undefined;
      }
    };
    const resume = () => {
      task.waiting--;
      let path: Path = repeatStep;
      for (let outer = rest; outer; { outer } = outer) {
        const [{ goOn }, part] = [outer, path];
        path = () => goOn(part);
      }
      statements.complete(path);
    };
    jobs.afterwards(awaited, () => frames.within(current, resume), turns);
    statements.suspend();
    return state.depart();
  }
}
