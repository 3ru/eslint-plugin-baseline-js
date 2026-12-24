import type { Node, YieldExpression } from "estree";
import { entryOf } from "../memoize";
import type { Child } from "../source-index";
import type { Frame } from "./frames";
import type { Machine } from "./machine";
import type { AbstractObject, Arguments, Thing, Value } from "./objects";
import type { Consumer } from "./protocols";
import { Cell, union, unseen } from "./state";
import type { FunctionNode } from "./syntax";

/**
 * How a run of the body goes on after a statement: it runs, it waits for the next request, or its
 * consumer has left it.
 */
type Stage = "running" | "paused" | "left";

/** A statement of the body, or the end of it. */
interface Position {
  readonly index: number;
}

/** A generator object. What its cells hold is unknown after too many rounds of a loop. */
export interface Generator {
  readonly node: FunctionNode;
  frame: Frame;
  /** Where the next request starts. */
  readonly position: Cell<Position | typeof unseen>;
  readonly stage: Cell<Stage | typeof unseen>;
  /** What gets the values of the current run. */
  consumer?: Consumer;
  /** The call of `next` that the current run answers. It ends at the next `yield`. */
  request?: Node;
  /** Where the run goes on if the current statement pauses it, and how deep it is in branches. */
  next: number;
  depth: number;
}

/** The position after the last statement. */
const end: Position = { index: Number.POSITIVE_INFINITY };

/** Owns the generator objects, and runs a part of their body when something asks for a value. */
export class Generators {
  private readonly generators = new Map<Thing, Generator>();
  private readonly positions = new Map<number, Position>();

  constructor(private readonly machine: Machine) {}

  has(thing: Thing): boolean {
    return this.generators.has(thing);
  }

  /** A call of a generator function binds the parameters and makes this object. */
  make(node: FunctionNode, frame: Frame, at: Node): Value {
    const { heap, outside, region, state, types } = this.machine;
    const object: AbstractObject = heap.make(
      at,
      { type: () => types.typeAt(at), read: (key) => this.methodOf(object, key) },
      "generator",
    );
    let generator = this.generators.get(object);
    if (!generator) {
      const position: Generator["position"] = new Cell<Position | typeof unseen>([], object.exists);
      const stage: Generator["stage"] = new Cell<Stage | typeof unseen>([], object.exists);
      const cells = { position, stage };
      generator = { node, frame, ...cells, next: 0, depth: 0 };
      this.generators.set(object, generator);
    }
    generator.frame = frame;
    frame.generator = generator;
    state.write(generator.position, [this.positionAt(0)]);
    state.write(generator.stage, ["running"]);
    if (region.isInvolved(node))
      outside.admitCode(object, region.callerOfGenerators(node), () => this.exhaust(object));
    return [object];
  }

  /** Equal positions are one object, so that a repeated write leaves the state as it was. */
  private positionAt(index: number): Position {
    return entryOf(this.positions, index, () => ({ index }));
  }

  /** The generators that have code left to run. */
  *unfinished(): Iterable<Thing> {
    for (const [thing, { position }] of this.generators)
      if (position.holds.some((start) => start !== end)) yield thing;
  }

  /** Runs the rest of the body. Returns whether it gets to its end. */
  run(thing: Thing, consumer: Consumer): boolean {
    const generator = this.generators.get(thing);
    return !generator || this.advance(generator, consumer);
  }

  /** Runs the rest of the body for code that is not visible. */
  exhaust(thing: Thing): void {
    this.run(thing, { visit: () => true });
  }

  private methodOf(object: AbstractObject, key: string): Value | undefined {
    const generator = this.generators.get(object);
    if (!generator) return;
    if (key === "@@iterator" || key === "@@asyncIterator") return [object];
    if (key !== "next" && key !== "return" && key !== "throw") return;
    const { heap } = this.machine;
    const invoke = (_self: Value, args: Arguments, at: Node): Value =>
      key === "next" ? this.step(generator, at) : this.close(generator, args, at);
    return [heap.make(generator.node, { type: () => undefined, invoke }, `${key} of generator`)];
  }

  /** `next()` runs the body up to the next `yield`. */
  private step(generator: Generator, at: Node): Value {
    const values: Value[] = [];
    const visit = (value: Value) => {
      values.push(value);
      return true;
    };
    this.advance(generator, { visit }, at);
    const { holds } = generator.position;
    const isDone = holds.every((position) => position === end);
    const returned = isDone || holds.includes(end) ? generator.frame.returned : [];
    return this.resultOf(generator, union([[], ...values, returned]), isDone, at);
  }

  private close(generator: Generator, { values: [value = [undefined]] }: Arguments, at: Node) {
    this.machine.state.write(generator.position, [end]);
    this.finish(generator);
    return this.resultOf(generator, value, true, at);
  }

  private resultOf({ node }: Generator, value: Value, isDone: boolean, at: Node): Value {
    const { heap, jobs, model, types } = this.machine;
    const result = heap.make(at, { type: () => types.typeAt(at) }, "result");
    model.define(result, "value", { value, writable: true, enumerable: true });
    model.define(result, "done", { value: [isDone || unseen], writable: true, enumerable: true });
    if (!node.async) return [result];
    const { promise, settle } = jobs.makePromise(at);
    settle([result]);
    return [promise];
  }

  /** The `finally` blocks around the last `yield` run when the consumer leaves the generator. */
  private finish({ consumer, node }: Generator): void {
    if (!this.machine.index.countTokens(node.range, "finally")) return;
    this.machine.giveUp(node);
    consumer?.closed?.();
  }

  private advance(generator: Generator, { visit, closed }: Consumer, request?: Node): boolean {
    const { frames, state, statements } = this.machine;
    const { frame, node, position } = generator;
    if (generator.consumer) {
      // The body asks for a value of its own generator, which throws.
      state.noteRisk();
      return true;
    }
    if (position.holds.includes(unseen)) {
      this.machine.giveUp(node);
      return true;
    }
    const { current } = frames;
    generator.consumer = {
      visit: (value) => frames.within(current, () => visit(value)),
      closed: () => frames.within(current, () => closed?.()),
    };
    generator.request = request;
    try {
      return state.branch(
        position.holds.map((start) => () => {
          if (start === end || start === unseen) return true;
          state.write(position, [end]);
          state.write(generator.stage, ["running"]);
          return frames.within(frame, () => statements.resume(node, start.index));
        }),
      );
    } finally {
      generator.consumer = undefined;
    }
  }

  /** Notes which statement of a block runs, if the block is the body of a generator. */
  enter(owner: Node, index: number): void {
    const { frames, state } = this.machine;
    const { generator } = frames.current;
    if (generator?.node.body !== owner) return;
    generator.next = index;
    generator.depth = state.depth;
  }

  /** Gives a value to the consumer. */
  yield(node: YieldExpression): Value {
    const { expressions, frames, identity, protocols, state, types } = this.machine;
    const { generator } = frames.current;
    const value = node.argument ? expressions.evaluate(node.argument) : [undefined];
    if (!generator?.consumer) return [unseen];
    const { consumer, depth, request, stage } = generator;
    const isDirect =
      statementAround(node as YieldExpression & Child).parent === generator.node.body;
    const isCertain = !!request && isDirect && !node.delegate && depth === state.depth;
    const typeOfItem = () =>
      node.argument && !node.delegate ? types.typeAt(node.argument) : undefined;
    const visit = (item: Value) => {
      if (!request || isCertain) return consumer.visit(item);
      return (
        consumer.visit(identity.obscure(item, request, typeOfItem)) && this.mayPause(generator)
      );
    };
    const goesOn = node.delegate
      ? protocols.iterate(value, node, { ...consumer, visit })
      : visit(value);
    if (!goesOn) state.write(stage, ["left"]);
    else if (isCertain) state.write(stage, ["paused"]);
    return [unseen];
  }

  /** The body waits here. The next request runs the whole statement again, up to here or past it. */
  private mayPause(generator: Generator): boolean {
    const { state } = this.machine;
    return state.branch([() => this.pause(generator, generator.next), () => true]);
  }

  private pause({ position }: Generator, next: number): false {
    this.machine.state.write(position, [this.positionAt(next)]);
    this.machine.statements.suspend();
    return false;
  }

  /** Whether the body goes on after a statement that may have a `yield` in it. */
  goesOn(): boolean {
    const { generator } = this.machine.frames.current;
    if (!generator) return true;
    const { node, stage } = generator;
    const { state } = this.machine;
    if (stage.holds.length === 1 && stage.holds[0] === "running") return true;
    if (stage.holds.includes(unseen)) {
      this.machine.giveUp(node);
      return true;
    }
    return state.branch(
      stage.holds.map((next) => () => {
        if (next === "running") state.write(stage, ["running"]);
        else if (next === "paused") return this.pause(generator, generator.next + 1);
        else this.finish(generator);
        return next === "running";
      }),
    );
  }
}

function statementAround(node: Child): Child {
  let statement = node;
  while (!/Statement$|Declaration$/.test(statement.type)) statement = statement.parent;
  return statement;
}
