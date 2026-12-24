import type { Scope } from "eslint";
import type { Node } from "estree";
import { entryOf } from "../memoize";
import { createMemory, type Frame, type Memory } from "./frames";
import { maxElements } from "./limits";
import type { Machine } from "./machine";
import { AbstractObject, Elements, type List, type Property, type Value } from "./objects";
import { Cell, isSameSet, type Path, union } from "./state";

/**
 * Runs loops whose number of passes is not known, and keeps apart what their passes make. Each place
 * in the loop has the object of the latest pass, and another one for those of all earlier passes, of
 * which a write reaches only some. This is recency abstraction (Balakrishnan and Reps, SAS 2006).
 */
export class Passes {
  constructor(private readonly machine: Machine) {}

  /**
   * Goes on with another pass of a loop. The variables in the head of a loop are new ones in each
   * pass, and begin with what the last pass left in its own.
   */
  advance(loop: Node, run: number | "latest"): void {
    const { bindings, frames } = this.machine;
    const last = frames.passOf(loop);
    frames.current = frames.pass(loop, run);
    if (!last || last.memory === frames.current.memory) return;
    for (const [variable, { holds }] of last.memory.variables)
      if (variable.scope.block === loop) bindings.carry(variable, holds);
  }

  /** Whether a pass left everything as it was at a position, apart from what only passes have. */
  isIdle(last: Frame, position: number): boolean {
    const { frames, state } = this.machine;
    const { memory } = frames.current;
    const isSameHead = [...memory.variables].every(([variable, { holds }]) =>
      isSameSet(holds, last.memory.variables.get(variable)?.holds ?? []),
    );
    const own = new Set([...cellsIn(last.memory), ...cellsIn(memory)]);
    return isSameHead && state.isAsAt(position, own);
  }

  /** Runs a loop as a part of the activation, which has what the latest pass declares and makes. */
  within<Result>(loop: Node, action: () => Result): Result {
    const { frames } = this.machine;
    return frames.within(frames.pass(loop, "latest"), action);
  }

  /** A visitor for items that something else gives one by one. Each visit is a pass of its own. */
  visitor(loop: Node, visit: (item: Value) => boolean): (item: Value) => boolean {
    const { frames, state } = this.machine;
    const { depth, position } = state;
    let count = 0;
    return (item) => {
      if (state.depth === depth && count < maxElements)
        return frames.within(frames.pass(loop, count++), () => visit(item));
      return this.within(loop, () => {
        this.handOver(position);
        return visit(item);
      });
    };
  }

  /** Runs passes of the current loop until another one adds nothing. */
  repeat(pass: Path): void {
    const { state } = this.machine;
    const start = state.position;
    state.repeat(() => [
      () => {
        this.handOver(start);
        return pass();
      },
    ]);
  }

  /** Counts what the current pass made since a position among the objects of earlier passes. */
  private handOver(position: number): void {
    const { frames, state } = this.machine;
    const { current } = frames;
    const { loop } = current as Frame & Required<Pick<Frame, "loop">>;
    const earlier = frames.pass(loop, "earlier").memory;
    new Handover(this.machine, current, earlier).run(state.changedSince(position));
  }
}

/** The variables that some code declares, and what says whether its objects exist. */
function* cellsIn({ objects, runs, variables }: Memory): Iterable<Cell<unknown>> {
  yield* variables.values();
  for (const roles of objects.values()) for (const { exists } of roles.values()) yield exists;
  for (const memories of runs.values())
    for (const memory of memories.values()) yield* cellsIn(memory);
}

/** Turns the objects of the latest pass into earlier ones, before the next pass makes its own. */
class Handover {
  /** The memory of the earlier passes for each part of the memory of the latest one. */
  private readonly memories = new Map<Memory, Memory>();
  /** The objects that the latest pass made, each with a way to get its earlier counterpart. */
  private readonly made = new Map<AbstractObject, () => AbstractObject>();
  /** What the pass declares. The next pass declares it anew. */
  private readonly declared = new Set<Cell<unknown>>();
  private readonly frames = new Map<Frame, Frame>();
  private readonly renamed = new Map<AbstractObject, AbstractObject>();
  private readonly pending: (() => void)[] = [];

  constructor(
    private readonly machine: Machine,
    private readonly latest: Frame,
    earlier: Memory,
  ) {
    this.visit(latest.memory, earlier);
  }

  private visit(memory: Memory, earlier: Memory): void {
    this.memories.set(memory, earlier);
    for (const [{ scope }, cell] of memory.variables)
      if (scope.block !== this.latest.loop) this.declared.add(cell);
    for (const [site, roles] of memory.objects)
      for (const [role, object] of roles)
        if (object.exists.holds.length)
          this.made.set(object, () =>
            entryOf(
              entryOf(earlier.objects, site, () => new Map<unknown, AbstractObject>()),
              role,
              () => this.machine.heap.adoptEarlier(object),
            ),
          );
    for (const [site, runs] of memory.runs)
      for (const [run, inner] of runs)
        this.visit(
          inner,
          entryOf(
            entryOf(earlier.runs, site, () => new Map()),
            run,
            createMemory,
          ),
        );
  }

  /** Renames the objects in the locations that outlive the pass. */
  run(changed: Iterable<Cell<unknown>>): void {
    const { state } = this.machine;
    state.spend(this.made.size);
    const owners = new Set<Cell<unknown>>([...this.made.keys()].map(({ exists }) => exists));
    for (const cell of changed) {
      const isLeft = owners.has(cell) || (cell.owner && owners.has(cell.owner));
      if (isLeft || this.declared.has(cell)) continue;
      const holds = this.renameAll(cell, cell);
      if (!isSameSet(holds, cell.holds)) state.write(cell, holds);
    }
    for (let next = this.pending.pop(); next; next = this.pending.pop()) next();
    for (const { exists } of this.made.keys()) state.write(exists, []);
  }

  /** What a location of the latest pass holds, as a location of the same kind holds it later. */
  private renameAll<T>(from: Cell<T>, to: Cell<T>): readonly T[] {
    const renamed = from.holds.map((held): T => {
      if (held instanceof AbstractObject) return this.rename(held) as T;
      if (typeof held !== "object" || held === null) return held;
      if (to instanceof Elements) {
        const { items, isExact } = held as unknown as List;
        return to.listOf(items.map(this.renameValue), isExact) as T;
      }
      return this.renameProperty(held as unknown as Property) as T;
    });
    return [...new Set(renamed)];
  }

  private readonly renameValue = (value: Value): Value =>
    value.map((thing) => (thing instanceof AbstractObject ? this.rename(thing) : thing));

  private renameProperty(property: Property): Property {
    const { model } = this.machine;
    if ("value" in property) {
      const [value] = this.renameValue([property.value]);
      return value === property.value ? property : model.intern({ ...property, value });
    }
    const [get, set] = this.renameValue([property.get, property.set]);
    const isSame = get === property.get && set === property.set;
    return isSame ? property : model.intern({ ...property, get, set });
  }

  private rename(object: AbstractObject): AbstractObject {
    const counterpart = this.made.get(object);
    if (!counterpart || this.isSameInEveryPass(object)) return object;
    return entryOf(this.renamed, object, () => {
      const earlier = counterpart();
      this.pending.push(() => this.handOver(object, earlier));
      return earlier;
    });
  }

  /** Whether an object is a function that uses nothing of the pass which made it. */
  private isSameInEveryPass(object: AbstractObject): boolean {
    const { calls, index, sourceCode } = this.machine;
    const closure = calls.closureOf(object);
    if (!closure) return false;
    const { frame, home, node } = closure;
    if (home || index.countTokens(node.range, "this") > 0) return false;
    const { through = [] } = sourceCode.scopeManager.acquire(node, true) ?? {};
    const isOwn = ({ resolved }: Scope.Reference) => {
      for (let owner: Frame | undefined = frame; owner; owner = owner.parent)
        if (resolved && this.memories.has(owner.memory) && owner.memory.variables.has(resolved))
          return true;
      return false;
    };
    return !through.some(isOwn);
  }

  /** Adds what an object holds to what its earlier counterpart holds. */
  private handOver(object: AbstractObject, earlier: AbstractObject): void {
    const { calls, state } = this.machine;
    const isKnown = earlier.exists.holds.length > 0;
    const add = <T>(from: Cell<T>, to: Cell<T>) => {
      const holds = this.renameAll(from, to);
      state.write(to, isKnown ? union([to.holds, holds]) : holds);
    };
    for (const key of new Set([...object.properties.keys(), ...earlier.properties.keys()]))
      add(object.properties.get(key) ?? object.others, earlier.slot(key));
    add(object.others, earlier.others);
    add(object.elements, earlier.elements);
    if (object.prototype) {
      earlier.prototype ??= new Cell([], earlier.exists);
      add(object.prototype, earlier.prototype);
    }
    if (object.oneOf) {
      earlier.oneOf ??= new Cell([], earlier.exists);
      add(object.oneOf, earlier.oneOf);
      this.machine.identity.refer(earlier);
    }
    state.write(earlier.exists, [true]);
    const closure = calls.closureOf(object);
    if (closure)
      calls.close(earlier, {
        node: closure.node,
        frame: this.renameFrame(closure.frame),
        home: closure.home && this.rename(closure.home),
      });
  }

  /** The activation in which a function of an earlier pass finds its variables. */
  private renameFrame(frame: Frame): Frame {
    const memory = this.memories.get(frame.memory);
    if (!memory) return frame;
    const known = this.frames.get(frame);
    if (known) return known;
    const renamed: Frame = {
      ...frame,
      memory,
      parent: frame.parent && this.renameFrame(frame.parent),
      self: this.renameValue(frame.self),
      home: frame.home && this.rename(frame.home),
    };
    this.frames.set(frame, renamed);
    this.pending.push(() => {
      for (const [variable, cell] of frame.memory.variables) {
        const earlier = entryOf(memory.variables, variable, () => new Cell([]));
        this.machine.state.write(earlier, union([earlier.holds, this.renameAll(cell, earlier)]));
      }
    });
    return renamed;
  }
}
