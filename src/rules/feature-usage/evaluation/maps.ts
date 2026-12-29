import type { Node } from "estree";
import { isSame } from "./identity";
import type { Machine } from "./machine";
import { AbstractObject, argumentsOf, type List, summarize, type Value } from "./objects";
import { argument, callEach, type Operation, undefinedValue } from "./operation";
import { union, unseen } from "./state";

/** The two items of an entry. A map keeps its entries as arrays, because an iteration gives them. */
function partsOf(machine: Machine, entry: Value): readonly [Value, Value] {
  const parts = entry.map((it) => machine.heap.visibleElements([it]));
  const at = (index: number) =>
    summarize(parts.map((items) => (items ? (items[index] ?? undefinedValue) : [unseen])));
  return [at(0), at(1)];
}

/** Applies an action to each list of items that a map or a set may have. */
function onItems(
  action: (list: List, collection: AbstractObject, machine: Machine) => Value,
  machine: Machine,
  self: Value,
  otherwise: () => Value,
): Value {
  return machine.model.collect(machine.identity.choices(self), (collection) => {
    if (!(collection instanceof AbstractObject) || collection.elements.holds.includes(unseen))
      return otherwise();
    return machine.model.collect(collection.elements.holds, (list) =>
      list === unseen ? [] : action(list, collection, machine),
    );
  });
}

/** The items whose key is the given one, and those that may have it. */
function search(machine: Machine, list: List, key: Value, isMap: boolean) {
  const answers = list.items.map((item) => isSame(isMap ? partsOf(machine, item)[0] : item, key));
  const found = answers.indexOf(true);
  return {
    index: found,
    candidates: list.items.filter((_item, index) => answers[index] !== false),
    isKnown: list.isExact && !answers.includes(undefined),
  };
}

function store(isMap: boolean): Operation {
  return (machine, invocation) => {
    const { self, at } = invocation;
    const { heap, model, state } = machine;
    const [key, value] = [0, 1].map((index) => argument(invocation, index, machine));
    const added = isMap ? [heap.makeEntry(at, [key, value])] : key;
    onItems(
      (list, collection) => {
        const { index, isKnown } = search(machine, list, key, isMap);
        const items = [...list.items];
        if (index < 0) items.push(added);
        else if (isMap) items[index] = added;
        model.setList(collection, items, isKnown && (index >= 0 || state.certain));
        return [];
      },
      machine,
      self,
      () => {
        machine.identity.lose(union([key, value]));
        return [];
      },
    );
    return self;
  };
}

const get: Operation = (machine, invocation) => {
  const { heap } = machine;
  const key = argument(invocation, 0, machine);
  return onItems(
    (list) => {
      const { candidates, index, isKnown } = search(machine, list, key, true);
      const values = candidates.map((entry) => partsOf(machine, entry)[1]);
      if (index >= 0 && isKnown) return partsOf(machine, list.items[index])[1];
      if (isKnown) return undefinedValue;
      return machine.identity.pick(union([summarize(values), undefinedValue]), invocation.at);
    },
    machine,
    invocation.self,
    () => [heap.typed(invocation.at)],
  );
};

function has(isMap: boolean): Operation {
  return (machine, invocation) => {
    const key = argument(invocation, 0, machine);
    return onItems(
      (list) => {
        const { index, isKnown } = search(machine, list, key, isMap);
        return [isKnown ? index >= 0 : unseen];
      },
      machine,
      invocation.self,
      () => [unseen],
    );
  };
}

function remove(isMap: boolean): Operation {
  return (machine, invocation) => {
    const key = argument(invocation, 0, machine);
    return onItems(
      (list, collection) => {
        const { index, isKnown } = search(machine, list, key, isMap);
        const items = isKnown ? list.items.filter((_item, at) => at !== index) : list.items;
        machine.model.setList(collection, items, isKnown);
        return [unseen];
      },
      machine,
      invocation.self,
      () => [unseen],
    );
  };
}

const clear: Operation = (machine, { self }) =>
  onItems(
    (_list, collection) => {
      machine.model.setList(collection, []);
      return undefinedValue;
    },
    machine,
    self,
    () => undefinedValue,
  );

/** Gives the items, their keys or their values as a list that an iteration goes through. */
function list(part: "key" | "value" | "item", isMap: boolean): Operation {
  return (machine, { self, at }) =>
    onItems(
      ({ items, isExact }) => {
        const parts = items.map((item, index): Value => {
          if (part === "item")
            return isMap ? item : [machine.heap.makeEntry(at, [item, item], index)];
          return isMap ? partsOf(machine, item)[part === "key" ? 0 : 1] : item;
        });
        return [machine.heap.makeList(at, parts, isExact)];
      },
      machine,
      self,
      () => [machine.heap.typed(at)],
    );
}

function forEach(isMap: boolean): Operation {
  return (machine, invocation) => {
    const { args, at, self } = invocation;
    const { calls, frames, passes } = machine;
    const [callbacks = [], receiver = undefinedValue] = args.values;
    const visit = (item: Value) => {
      const [key, value] = isMap ? partsOf(machine, item) : [item, item];
      callEach(machine, callbacks, receiver, argumentsOf(value, key, self), at);
      return true;
    };
    return onItems(
      ({ items, isExact }) => {
        if (isExact)
          for (const [index, item] of items.entries())
            frames.within(frames.pass(at, index), () => visit(item));
        else
          passes.within(at, () => passes.repeat(() => visit(machine.identity.pick(items[0], at))));
        return undefinedValue;
      },
      machine,
      self,
      () => calls.callPlatform({ ...args, values: [self, ...args.values] }, at, "language"),
    );
  };
}

const deref: Operation = (machine, { self, at }) =>
  onItems(
    ({ items }) => items[0],
    machine,
    self,
    () => [machine.heap.typed(at)],
  );

/** Fills a new map, set or reference with what the constructor gets. */
function fillCollection(
  machine: Machine,
  name: string,
  collection: AbstractObject,
  given: Value,
  at: Node,
): void {
  const { heap, model, protocols } = machine;
  if (name === "WeakRef") {
    model.setList(collection, [given]);
    return;
  }
  const isEmpty = given.every((it) => it === undefined || it === null);
  // Weak collection constructors read the insertion method before consuming the iterable.
  const method = name === "WeakMap" ? "set" : name === "WeakSet" ? "add" : undefined;
  if (!isEmpty && method && machine.tracked.has(method) && machine.realm.isPatched(method))
    machine.members.read([collection], method, at);
  const source = isEmpty ? given : protocols.toList(given, at);
  const items = isEmpty ? [] : heap.visibleElements(source);
  if (!items) model.setList(collection, [heap.itemsIn(source, at)], false);
  else if (name.endsWith("Set")) model.setList(collection, items);
  else {
    model.setList(
      collection,
      items.map((entry, index) => [heap.makeEntry(at, partsOf(machine, entry), index)]),
    );
  }
}

/** The constructors of collections. Without `new` they throw. */
const constructors = Object.fromEntries(
  ["Map", "Set", "WeakMap", "WeakSet", "WeakRef"].map((name): [string, Operation] => [
    name,
    (machine, invocation) => {
      const { at } = invocation;
      const collection = machine.heap.instance(at, name);
      const given = argument(invocation, 0, machine);
      fillCollection(machine, name, collection, given, at);
      return [collection];
    },
  ]),
);

const keyed: Readonly<Record<string, Operation>> = {
  ...{ "Map.prototype.get": get, "WeakMap.prototype.get": get, "WeakRef.prototype.deref": deref },
  ...Object.fromEntries(
    ["Map", "Set"].flatMap((name) => {
      const isMap = name === "Map";
      return [name, `Weak${name}`].flatMap((iface): [string, Operation][] => [
        [`${iface}.prototype.${isMap ? "set" : "add"}`, store(isMap)],
        [`${iface}.prototype.has`, has(isMap)],
        [`${iface}.prototype.delete`, remove(isMap)],
      ]);
    }),
  ),
};

/** The methods of maps, sets and weak references, as ECMAScript specifies them. */
export const mapMethods: Readonly<Record<string, Operation>> = {
  ...constructors,
  ...keyed,
  ...Object.fromEntries(
    ["Map", "Set"].flatMap((name): [string, Operation][] => {
      const isMap = name === "Map";
      return [
        [`${name}.prototype.clear`, clear],
        [`${name}.prototype.entries`, list("item", isMap)],
        [`${name}.prototype.forEach`, forEach(isMap)],
        [`${name}.prototype.keys`, list("key", isMap)],
        [`${name}.prototype.values`, list("value", isMap)],
      ];
    }),
  ),
};
