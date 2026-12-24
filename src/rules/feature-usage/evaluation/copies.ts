import type { Node } from "estree";
import type { Machine } from "./machine";
import { AbstractObject, argumentsOf, type Value } from "./objects";
import { anyArguments, argument, callEach, type Operation, undefinedValue } from "./operation";
import { unseen } from "./state";

/**
 * Copies data as JSON or the structured clone algorithm does. A value that the platform has under a
 * name stays that value in the copy.
 */
function copyData(machine: Machine, given: Value, at: Node, asJson: boolean): Value {
  const { heap, model, realm } = machine;
  const copies = new Map<AbstractObject, Value>();

  const copy = (value: Value): Value =>
    value.flatMap((thing): Value => {
      if (!(thing instanceof AbstractObject) || thing.origin.member) return [thing];
      if (thing.origin.invoke) return undefinedValue;
      const known = copies.get(thing);
      if (known) return known;
      return asJson && givesData(thing) ? copy(dataOf(thing)) : copyObject(thing);
    });

  /** Whether `JSON.stringify` asks the object for its data. */
  const givesData = (thing: AbstractObject) =>
    realm.hasData(thing) ||
    model.find(thing, "toJSON").some((it) => typeof it === "object" && "property" in it);

  const dataOf = (thing: AbstractObject) =>
    callEach(machine, model.get(thing, "toJSON", at), [thing], argumentsOf(), at);

  function copyObject(source: AbstractObject): Value {
    const { elements, origin } = source;
    const role = `copy ${copies.size}`;
    if (!elements.holds.includes(unseen)) {
      const items = heap.visibleElements([source]);
      const list = heap.makeArray(at, [], role);
      copies.set(source, [list]);
      model.setList(list, (items ?? model.itemsOf(source)).map(copy), !!items);
      return [list];
    }
    // A clone of a platform object is one too. JSON keeps only its own properties.
    if (!asJson && realm.isPlatformObject(source)) return [heap.instance(at)];
    const { isSnapshot, type } = origin;
    const target = heap.make(at, isSnapshot ? { type, isSnapshot } : {}, role);
    copies.set(source, [target]);
    model.copy(target, [source], "define", at);
    for (const [key, { holds }] of [...target.properties]) {
      const values = holds.flatMap(
        (held): Value => (typeof held === "object" && "value" in held ? [held.value] : []),
      );
      if (values.length === holds.length) model.define(target, key, { value: copy(values) });
    }
    return [target];
  }

  return copy(given);
}

/** JSON calls the function for the whole value last, and before that for each part of it. */
function convert(machine: Machine, callbacks: Value, at: Node): Value {
  machine.calls.callPlatform(argumentsOf(callbacks), at, "language");
  callEach(machine, callbacks, [unseen], anyArguments, at);
  return [machine.heap.typed(at)];
}

/** The operations that copy what an object holds. */
export const copies: Readonly<Record<string, Operation>> = {
  "JSON.parse": (machine, invocation) => {
    const { args, at } = invocation;
    const [text = [], reviver = undefinedValue] = args.values;
    const data = text.map((it) => (it instanceof AbstractObject ? it.origin.data : undefined));
    if (reviver[0] !== undefined) return convert(machine, reviver, at);
    if (!data.every((it) => it !== undefined))
      return machine.calls.callPlatform(args, at, "language");
    return copyData(machine, data.flat(), at, false);
  },
  "JSON.stringify": (machine, invocation) => {
    const { args, at } = invocation;
    const [, replacer = undefinedValue] = args.values;
    const data = copyData(machine, argument(invocation, 0, machine), at, true);
    if (replacer[0] !== undefined) return convert(machine, replacer, at);
    const type = () => machine.types.typeAt(at);
    return [machine.heap.make(at, { type, data }, "text")];
  },
  structuredClone: (machine, invocation) =>
    copyData(machine, argument(invocation, 0, machine), invocation.at, false),
};
