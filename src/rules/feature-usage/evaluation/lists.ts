import type { Node } from "estree";
import type { Machine } from "./machine";
import {
  AbstractObject,
  type Arguments,
  argumentsOf,
  type List,
  plain,
  summarize,
  type Thing,
  type Value,
} from "./objects";
import { callEach, isConstant, type Operation, undefinedValue } from "./operation";
import { truthOf, unanimous } from "./operators";
import { union, unseen } from "./state";

interface Call {
  readonly machine: Machine;
  readonly array: AbstractObject;
  readonly args: Arguments;
  readonly at: Node;
}

/** What a method does with one of the lists that an array may have. */
type ListMethod = (list: List, call: Call) => Value;

/** Only a declared type describes an array whose elements no visible code gives. */
function onLists(method: ListMethod): Operation {
  return (machine, { self, args, at }) =>
    machine.model.collect(machine.identity.choices(self), (array) => {
      if (!(array instanceof AbstractObject) || array.elements.holds.includes(unseen))
        return machine.calls.callPlatform(
          { ...args, values: [[array], ...args.values] },
          at,
          "language",
        );
      return machine.model.collect(array.elements.holds, (list) =>
        list === unseen ? [] : method(list, { machine, array, args, at }),
      );
    });
}

/** Turns arguments into primitive values, which can run a method of the file. */
function convert(values: readonly Value[], hint: "string" | "number", { machine, at }: Call): void {
  for (const value of values) machine.protocols.toPrimitive(value, hint, at);
}

/** Turns the elements into texts. */
function convertItems({ isExact, items }: List, call: Call): void {
  const convertAll = () => {
    convert(items, "string", call);
    return true;
  };
  if (isExact) convertAll();
  else call.machine.state.repeat(() => [convertAll]);
}

const findPosition: ListMethod = (_list, call) => {
  convert(call.args.values.slice(1), "number", call);
  return [unseen];
};

// Methods that move elements

/**
 * The arguments of a method are positions or elements, and the last role repeats. The method gives
 * an element, another list, the array, or its length.
 */
interface Move {
  readonly roles: readonly ("position" | "element")[];
  readonly gives: "element" | "list" | "array" | "length";
  readonly changes?: true;
}

const moves = {
  at: { roles: ["position"], gives: "element" },
  copyWithin: { roles: ["position"], gives: "array", changes: true },
  fill: { roles: ["element", "position"], gives: "array", changes: true },
  pop: { roles: [], gives: "element", changes: true },
  push: { roles: ["element"], gives: "length", changes: true },
  reverse: { roles: [], gives: "array", changes: true },
  shift: { roles: [], gives: "element", changes: true },
  slice: { roles: ["position"], gives: "list" },
  splice: { roles: ["position", "position", "element"], gives: "list", changes: true },
  toReversed: { roles: [], gives: "list" },
  toSpliced: { roles: ["position", "position", "element"], gives: "list" },
  unshift: { roles: ["element"], gives: "length", changes: true },
  with: { roles: ["position", "element"], gives: "list" },
} as const satisfies Record<string, Move>;

const engine = Array.prototype as unknown as Record<keyof typeof moves, () => unknown>;

/** These methods never look at an element, so the engine's own method moves the values. */
function move(name: keyof typeof moves): ListMethod {
  const { roles, gives, changes }: Move = moves[name];
  return (list, call) => {
    const { machine, array, args, at } = call;
    const { heap, identity, model, state } = machine;
    const isElement = (index: number) => roles[Math.min(index, roles.length - 1)] === "element";
    const added = args.values.filter((_value, index) => isElement(index));
    const positions = args.values.filter((_value, index) => roles.length && !isElement(index));
    convert(positions, "number", call);
    if (args.open && roles.includes("element")) added.push(args.rest ?? [unseen]);
    const given = args.values.map((value, index) => (isElement(index) ? value : value[0]));
    const isPlaced = args.values.every((value, index) => isElement(index) || isPosition(value));
    // A list that may grow again has no known order.
    const isKnown = list.isExact && !args.open && isPlaced;
    if (isKnown && (state.certain || !changes || !added.length)) {
      const items = [...list.items];
      const result = Reflect.apply(engine[name], items, given) as Value & Value[];
      if (changes) model.setList(array, items);
      if (gives === "element") return result ?? undefinedValue;
      if (gives === "list") return [heap.makeArray(at, result)];
      return gives === "array" ? [array] : [items.length];
    }
    const items = [...list.items, ...added];
    if (changes) model.setList(array, items, false);
    if (gives === "element") return identity.pick(union([summarize(items), undefinedValue]), at);
    if (gives === "list") return [heap.makeList(at, items, false)];
    return gives === "array" ? [array] : [unseen];
  };
}

function isPosition([position, ...others]: Value): boolean {
  return !others.length && (typeof position === "number" || position === undefined);
}

/** `concat` adds the elements of an array, and everything else as an element. */
const concat: ListMethod = (list, { machine, args, at }) => {
  const { heap } = machine;
  const parts = args.values.map((value) => {
    const isList = value.some((thing) => mayBeList(machine, thing));
    return heap.visibleElements(value) ?? (isList ? undefined : [value]);
  });
  const isKnown = list.isExact && !args.open && parts.every((part) => part !== undefined);
  if (isKnown) return [heap.makeArray(at, [...list.items, ...parts.flat()])];
  const others = args.values.flatMap((value) => [value, heap.itemsIn(value, at)]);
  return [heap.makeList(at, [...list.items, ...others, args.rest ?? []], false)];
};

/** Whether a value can be an array. The type of a platform object does not say so for certain. */
function mayBeList({ classes }: Machine, thing: Thing): boolean {
  if (!(thing instanceof AbstractObject)) return thing === unseen;
  const { invoke, isMethod, member, type } = thing.origin;
  const isFunction = !!invoke || !!isMethod || !!member || classes.has(thing);
  return !thing.elements.holds.includes(unseen) || (!isFunction && !!type);
}

// Methods that call back

/** Calls the callback with an element. What the call makes is its own. */
function visit({ machine, array, args, at }: Call, item: Value, index: number): Value {
  const [callbacks = [], self = undefinedValue] = args.values;
  return machine.frames.within(machine.frames.pass(at, index), () =>
    callEach(machine, callbacks, self, argumentsOf(item, [index], [array]), at),
  );
}

/** Calls the callback for any number of elements. Gives everything that it returns. */
function visitAny({ machine, array, args, at }: Call, items: readonly Value[]): Value {
  const [callbacks = [], self = undefinedValue] = args.values;
  const results: Value[] = [];
  machine.passes.within(at, () =>
    machine.passes.repeat(() => {
      const item = machine.identity.pick(summarize(items), at);
      results.push(callEach(machine, callbacks, self, argumentsOf(item, [unseen], [array]), at));
      return true;
    }),
  );
  return summarize(results);
}

/** A method that stops at the first element for which the callback gives an answer. */
interface Search {
  readonly stopsAt: boolean;
  readonly found: (item: Value, index: number) => Value;
  readonly otherwise: Value;
  readonly isBackward?: true;
}

const itself = (item: Value) => item;
const position = (_item: Value, index: number): Value => [index];
const searches: Readonly<Record<string, Search>> = {
  every: { stopsAt: false, found: () => [false], otherwise: [true] },
  some: { stopsAt: true, found: () => [true], otherwise: [false] },
  find: { stopsAt: true, found: itself, otherwise: undefinedValue },
  findIndex: { stopsAt: true, found: position, otherwise: [-1] },
  findLast: { stopsAt: true, found: itself, otherwise: undefinedValue, isBackward: true },
  findLastIndex: { stopsAt: true, found: position, otherwise: [-1], isBackward: true },
};

function search({ stopsAt, found, otherwise, isBackward }: Search): ListMethod {
  return (list, call) => {
    const { identity, model } = call.machine;
    if (!list.isExact) {
      visitAny(call, list.items);
      const items = summarize(list.items);
      return identity.pick(union([found === itself ? items : [unseen], otherwise]), call.at);
    }
    const entries = [...list.items.entries()];
    if (isBackward) entries.reverse();
    const searchFrom = (start: number): Value => {
      if (start === entries.length) return otherwise;
      const [index, item] = entries[start];
      const answer = unanimous(visit(call, item, index), truthOf);
      const proceed = (isFound: boolean) => (isFound ? found(item, index) : searchFrom(start + 1));
      return answer === undefined
        ? model.collect([true, false], proceed)
        : proceed(answer === stopsAt);
    };
    return identity.pick(searchFrom(0), call.at);
  };
}

const forEach: ListMethod = (list, call) => {
  if (!list.isExact) visitAny(call, list.items);
  else for (const [index, item] of list.items.entries()) visit(call, item, index);
  return undefinedValue;
};

const map: ListMethod = (list, call) => {
  const { heap } = call.machine;
  if (!list.isExact) return [heap.makeList(call.at, [visitAny(call, list.items)], false)];
  return [
    heap.makeArray(
      call.at,
      list.items.map((item, index) => visit(call, item, index)),
    ),
  ];
};

const flatMap: ListMethod = (list, call) => {
  const [result] = map(list, call);
  return flatten(call.machine, result as AbstractObject, call.at);
};

/** The elements of the arrays in an array. Everything else in it stays an element. */
function flatten(machine: Machine, array: AbstractObject, at: Node): Value {
  return concat(
    { items: [], isExact: !!machine.heap.visibleElements([array]) },
    {
      ...{ machine, array, at },
      args: argumentsOf(...machine.model.itemsOf(array)),
    },
  );
}

const filter: ListMethod = (list, call) => {
  const { heap } = call.machine;
  if (!list.isExact) {
    visitAny(call, list.items);
    return [heap.makeList(call.at, list.items, false)];
  }
  const answers = list.items.map((item, index) => unanimous(visit(call, item, index), truthOf));
  const kept = list.items.filter((_item, index) => answers[index] !== false);
  return [heap.makeList(call.at, kept, !answers.includes(undefined))];
};

function reduce(isBackward: boolean): ListMethod {
  return (list, { machine, array, args, at }) => {
    const [callbacks = [], ...start] = args.values;
    const entries = [...list.items.entries()];
    if (isBackward) entries.reverse();
    const [first] = start.length ? [] : list.isExact ? entries.splice(0, 1) : entries;
    let result = start[0] ?? first?.[1] ?? [];
    const add = (item: Value, index: Value) =>
      callEach(machine, callbacks, undefinedValue, argumentsOf(result, item, index, [array]), at);
    if (list.isExact)
      for (const [index, item] of entries)
        result = machine.frames.within(machine.frames.pass(at, index), () => add(item, [index]));
    else
      machine.passes.within(at, () =>
        machine.passes.repeat(() => {
          result = summarize([result, add(machine.identity.pick(list.items[0], at), [unseen])]);
          return true;
        }),
      );
    return result;
  };
}

/** The comparison runs at least once for each pair of neighbors. */
function sort(isCopy: boolean): ListMethod {
  return (list, call) => {
    const { machine, array, args, at } = call;
    const [compare = undefinedValue] = args.values;
    const { frames, heap, model } = machine;
    if (compare.includes(undefined)) convertItems(list, call);
    for (const [index, item] of list.items.entries())
      if (index > 0)
        frames.within(frames.pass(at, index), () =>
          callEach(machine, compare, undefinedValue, argumentsOf(item, list.items[index - 1]), at),
        );
    const isOrdered = list.isExact && list.items.length < 2;
    const items = isOrdered ? list.items : list.items.map(() => summarize(list.items));
    if (isCopy) return [heap.makeList(at, items, list.isExact)];
    model.setList(array, items, list.isExact);
    return [array];
  };
}

/** The entries of an array, or their keys. */
function entries(isKeys: boolean): ListMethod {
  return (list, { machine: { heap }, at }) => {
    const items = list.items.map((item, index): Value => {
      const key: Value = [list.isExact ? index : unseen];
      return isKeys ? key : [heap.makeEntry(at, [key, item], index)];
    });
    return [heap.makeList(at, items, list.isExact)];
  };
}

const methods: Readonly<Record<string, ListMethod>> = {
  ...Object.fromEntries((Object.keys(moves) as (keyof typeof moves)[]).map((it) => [it, move(it)])),
  ...Object.fromEntries(Object.entries(searches).map(([name, it]) => [name, search(it)])),
  ...{ includes: findPosition, indexOf: findPosition, lastIndexOf: findPosition },
  concat,
  entries: entries(false),
  filter,
  flat: (_list, call) => {
    const { machine, array, args, at } = call;
    convert(args.values, "number", call);
    return args.values.length ? [machine.heap.typed(at)] : flatten(machine, array, at);
  },
  flatMap,
  forEach,
  join: (list, call) => {
    const { args } = call;
    const parts = [...list.items, ...args.values];
    convertItems(list, call);
    convert(args.values, "string", call);
    const isKnown = list.isExact && parts.every((part) => part.length === 1 && isConstant(part[0]));
    return [isKnown ? list.items.join(args.values[0]?.join()) : unseen];
  },
  keys: entries(true),
  map,
  /** An iterator of a collection is a list that loses its first item in each step. */
  next: (list, { machine, array, at }) => {
    const { heap, model, state } = machine;
    const [value = undefinedValue, ...others] = list.items;
    const isKnown = list.isExact && state.certain;
    model.setList(array, isKnown ? others : list.items, isKnown);
    const result = heap.make(at, {}, "step");
    model.write(result, "value", isKnown ? value : union([value, undefinedValue]), plain);
    model.write(result, "done", [isKnown ? !list.items.length : unseen], plain);
    return [result];
  },
  reduce: reduce(false),
  reduceRight: reduce(true),
  sort: sort(false),
  toSorted: sort(true),
  values: (list, { machine, at }) => [machine.heap.makeList(at, list.items, list.isExact)],
};

/** The methods of arrays, as ECMAScript specifies them. */
export const listMethods: Readonly<Record<string, Operation>> = Object.fromEntries(
  Object.entries(methods).map(([name, it]) => [`Array.prototype.${name}`, onLists(it)]),
);
