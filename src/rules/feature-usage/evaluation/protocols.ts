import type { Node } from "estree";
import { maxElements } from "./limits";
import type { Machine } from "./machine";
import { AbstractObject, argumentsOf, type Thing, type Value } from "./objects";
import { callEach } from "./operation";
import { truthOf } from "./operators";
import { union, unseen } from "./state";
import { callbacksIn } from "./web-builtins";

/** What takes the values of an iteration. */
export interface Consumer {
  /** Gets a value, which is `unseen` if nothing shows it. Returns whether the iteration goes on. */
  visit(value: Value): boolean;
  /** Runs after the consumer left the iteration and code of the file closed the iterator. */
  closed?(): void;
}

/** The members that the language or a built-in function calls on an object that it gets. */
const conversions = ["@@toPrimitive", "toString", "valueOf", "toJSON"];

/** The calls that ECMAScript makes without a call expression: conversions, iterations and the like. */
export class Protocols {
  /** The arrays whose text is under way. An array inside itself has an empty one. */
  private readonly converting = new Set<Thing>();

  constructor(private readonly machine: Machine) {}

  /** What an object has under a name, if visible code gave it one. */
  private methodOf(thing: Thing, key: string, at: Node): Value | undefined {
    const { index, model } = this.machine;
    if (!(thing instanceof AbstractObject) || !index.hasChange(key)) return;
    const isVisible = model
      .find(thing, key)
      .some((end) => typeof end === "object" && "property" in end);
    if (!isVisible) return;
    if (
      key === "@@iterator" &&
      (at.type === "SpreadElement" || at.type === "NewExpression") &&
      this.machine.tracked.has(key)
    )
      return this.machine.members.read([thing], key, at);
    return model.get(thing, key, at);
  }

  /** Calls a method that visible code gave to one of the values. */
  private send(value: Value, key: string, args: readonly Value[], at: Node): Value | undefined {
    const results: Value[] = [];
    this.machine.model.each(value, (thing) => {
      const method = this.methodOf(thing, key, at);
      if (method) results.push(callEach(this.machine, method, [thing], argumentsOf(...args), at));
    });
    return results.length ? union(results) : undefined;
  }

  /** `ToPrimitive`. The first method that gives no object decides. */
  toPrimitive(value: Value, hint: "string" | "number" | "default", at: Node): Value {
    if (!value.some((thing) => thing instanceof AbstractObject)) return value;
    const names = hint === "string" ? ["toString", "valueOf"] : ["valueOf", "toString"];
    const results = [
      this.send(value, "@@toPrimitive", [[hint]], at),
      ...names.map((name) => () => this.send(value, name, [], at)),
    ];
    for (const result of results) {
      const primitive = typeof result === "function" ? result() : result;
      if (primitive?.every((thing) => !(thing instanceof AbstractObject))) return primitive;
    }
    for (const thing of value) {
      this.methodOf(thing, "@@toStringTag", at);
      this.convertItems(thing, at);
    }
    return [unseen];
  }

  /** The text of an array has the text of each element. */
  private convertItems(thing: Thing, at: Node): void {
    const isList = thing instanceof AbstractObject && thing.origin.iface === "Array";
    if (!isList || this.converting.has(thing)) return;
    this.converting.add(thing);
    for (const item of this.machine.model.itemsOf(thing)) this.toPrimitive(item, "string", at);
    this.converting.delete(thing);
  }

  /** `HasProperty`, which the trap of a proxy can answer. */
  hasProperty(key: Value, target: Value, at: Node): void {
    const name = this.toPrimitive(key, "string", at);
    for (const thing of target)
      if (thing instanceof AbstractObject) thing.origin.trap?.("has", [name], at);
  }

  /** `InstanceofOperator` */
  hasInstance(value: Value, target: Value, at: Node): void {
    this.send(target, "@@hasInstance", [value], at);
  }

  /** What the end of a block calls on an object that a `using` declaration holds. */
  dispose(value: Value, at: Node): void {
    this.send(value, "@@asyncDispose", [], at);
    this.send(value, "@@dispose", [], at);
  }

  /** `PromiseResolve`. An object with a `then` method settles the promise in a later job. */
  toPromise(value: Value, at: Node): Value {
    const { jobs, model, state } = this.machine;
    return model.collect(value, (thing) => {
      const then = this.methodOf(thing, "then", at);
      if (!then) return [thing];
      const { doubt, makeSettlers, promise, reject } = jobs.makePromise(at);
      const args = argumentsOf(...makeSettlers());
      const settle = () => {
        callEach(this.machine, then, [thing], args, at);
        return true;
      };
      jobs.afterwards([], () => state.attempt(settle, reject, doubt));
      return [promise];
    });
  }

  // Iteration

  /** Whether an iteration of one of the values runs code of the file. */
  runsCode(value: Value, at: Node): boolean {
    const { generators } = this.machine;
    return value.some((it) => generators.has(it) || !!this.methodOf(it, "@@iterator", at));
  }

  /** Takes every value that an object gives. Returns whether the iteration gets to its end. */
  iterate(value: Value, at: Node, consumer: Consumer): boolean {
    const { state } = this.machine;
    return state.branch(value.map((thing) => () => this.iterateOver(thing, at, consumer)));
  }

  private iterateOver(thing: Thing, at: Node, consumer: Consumer): boolean {
    const { state } = this.machine;
    const iterator = this.send([thing], "@@iterator", [], at);
    if (!iterator) return this.takeItems(thing, at, consumer);
    return state.branch(iterator.map((it) => () => this.drain(it, at, consumer)));
  }

  /** Takes the items of a generator, of a collection, or of an object that no visible code makes. */
  private takeItems(thing: Thing, at: Node, consumer: Consumer): boolean {
    const { generators, heap, state } = this.machine;
    if (generators.has(thing)) return generators.run(thing, consumer);
    const elements = heap.visibleElements([thing]);
    if (elements && elements.length <= maxElements)
      return elements.every((it) => consumer.visit(it));
    state.repeat(() => [() => consumer.visit(heap.itemsIn([thing], at))]);
    return true;
  }

  /** Takes every value out of an iterator. */
  private drain(iterator: Thing, at: Node, consumer: Consumer): boolean {
    const { model, state } = this.machine;
    if (!this.methodOf(iterator, "next", at)) return this.takeItems(iterator, at, consumer);
    const read = (result: Value, key: string) =>
      model.collect(result, (thing) => model.get(thing, key, at));
    const advance = () => {
      const result = this.send([iterator], "next", [], at) ?? [unseen];
      const isDone = new Set(read(result, "done").map(truthOf));
      return {
        isDone: isDone.size === 1 ? [...isDone][0] : undefined,
        value: read(result, "value"),
      };
    };
    const isKept = () => {
      const goesOn = consumer.visit(step.value);
      if (!goesOn && this.send([iterator], "return", [], at)) consumer.closed?.();
      return goesOn;
    };
    let step = advance();
    for (let count = 0; step.isDone === false && count < maxElements; count++) {
      if (!isKept()) return false;
      step = advance();
    }
    if (step.isDone) return true;
    state.repeat(() => [
      () => {
        if (!isKept()) return false;
        step = advance();
        return true;
      },
    ]);
    return true;
  }

  /** The values that an iteration gives, as an array. It takes no more than `count` of them. */
  toList(value: Value, at: Node, count = Number.POSITIVE_INFINITY): Value {
    if (!this.runsCode(value, at)) return value;
    const { heap, model, state } = this.machine;
    const { depth } = state;
    const list = heap.makeArray(at, [], "list");
    let length = 0;
    const visit = (item: Value) => {
      const items = state.depth === depth ? heap.visibleElements([list]) : undefined;
      if (items) model.setList(list, [...items, item]);
      else heap.loosen(list, item);
      return ++length < count;
    };
    this.iterate(value, at, { visit });
    return [list];
  }

  // Built-in functions

  /**
   * What a built-in function that is not modeled may run with the objects that it gets: accessors,
   * conversions and iterations.
   */
  runsOf(given: Value, at: Node): readonly (() => void)[] {
    const { calls, generators, heap } = this.machine;
    return [...heap.reachableFrom(given)].flatMap((self) => {
      const accessors: Value = [...self.properties.values()].flatMap(({ holds }) =>
        holds.flatMap((slot) => (typeof slot === "object" && "get" in slot ? [slot.get] : [])),
      );
      const methods = conversions.flatMap((key) => this.methodOf(self, key, at) ?? []);
      const isIterable = generators.has(self) || this.methodOf(self, "@@iterator", at);
      return [
        ...callbacksIn(self, [...accessors, ...methods]).map((it) => () => calls.callBack(it, at)),
        ...(isIterable ? [() => this.iterate([self], at, { visit: () => true })] : []),
      ];
    });
  }
}
