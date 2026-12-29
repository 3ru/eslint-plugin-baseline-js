import type { Node } from "estree";
import { getGlobalPath } from "../../../util/ast";
import type { PlatformTypes } from "../platform-types";
import type { SourceIndex } from "../source-index";
import { copies } from "./copies";
import { maxAlternatives, maxElements } from "./limits";
import { listMethods } from "./lists";
import type { Machine } from "./machine";
import { mapMethods } from "./maps";
import {
  AbstractObject,
  type Arguments,
  argumentsOf,
  type Descriptor,
  type KeySelection,
  type Origin,
  plain,
  type Slot,
  type Thing,
  type Value,
} from "./objects";
import {
  anyArguments,
  argument,
  callEach,
  eachKey,
  type Keys,
  keysIn,
  type Operation,
  present,
  typedKeys,
  undefinedValue,
} from "./operation";
import { truthOf, unanimous } from "./operators";
import { Cell, union, unseen } from "./state";
import { textMethods } from "./texts";
import { isVisibleFunction, webBuiltins } from "./web-builtins";

const noType = () => undefined;

function readDescriptors(
  { model }: Machine,
  value: Value,
  at: Node,
): readonly (Descriptor | undefined)[] {
  const [source] = value;
  if (value.length !== 1 || !(source instanceof AbstractObject)) return [undefined];
  let choices: Record<string, Value | boolean>[] = [{}];
  // ToPropertyDescriptor reads each field once, in this order.
  for (const field of ["enumerable", "configurable", "value", "writable", "get", "set"]) {
    const found = model.find(source, field);
    if (found.every((end) => typeof end === "string")) continue;
    if (found.some((end) => typeof end === "object" && "describedBy" in end)) return [undefined];
    const supplied: Thing[] = [];
    const held = model.get(source, field, at, (end, items) => {
      if (typeof end === "object") supplied.push(...items);
    });
    const isFlag = field !== "value" && field !== "get" && field !== "set";
    const result = isFlag ? unanimous(supplied, truthOf) : supplied.length ? supplied : held;
    if (result === undefined)
      choices = choices.flatMap((known) => [
        { ...known, [field]: true },
        { ...known, [field]: false },
      ]);
    // An omitted field can keep a native method. An explicit undefined value replaces it.
    else if (found.some((end) => typeof end === "string"))
      choices = choices.flatMap((known) => [known, { ...known, [field]: result }]);
    else for (const known of choices) known[field] = result;
  }
  return choices.length > maxAlternatives ? [undefined] : choices;
}

function writeDescriptor(machine: Machine, slot: Slot, at: Node, role: string): Value {
  if (typeof slot !== "object") return slot === unseen ? [machine.heap.typed(at)] : undefinedValue;
  const descriptor = machine.heap.make(at, {}, role);
  for (const [field, value] of Object.entries(slot))
    machine.model.define(descriptor, field, { value: [value], enumerable: true, writable: true });
  return [descriptor];
}

/** A direct write can take a key whose type fixes the internal name at the call. */
export function typedWriteName(
  at: Node,
  index: SourceIndex,
  types: PlatformTypes,
  value?: Value,
): string | undefined {
  if (at.type !== "CallExpression") return;
  // A spread, `call` or `bind` can put the key in a different position.
  const [target, key] = at.arguments;
  if (!key || target.type === "SpreadElement") return;
  const path = getGlobalPath(at.callee, index.sourceCode)?.names.join(".");
  if (!path || namedWrites.get(path) !== 1) return;
  const keys = typedKeys(index, types, key, value);
  return keys === "any" || keys.length !== 1 ? undefined : keys[0];
}

function writtenKeys(machine: Machine, at: Node, value: Value): Keys {
  const keys = keysIn(value);
  if (keys !== "any") return keys;
  const name = typedWriteName(at, machine.index, machine.types, value);
  return name === undefined ? keys : [name];
}

function defineProperty(onFailure: "throw" | "ignore"): Operation {
  return (machine, invocation) => {
    const { model } = machine;
    const [target, key, field] = [0, 1, 2].map((index) => argument(invocation, index, machine));
    const objects = present(target);
    const descriptors = readDescriptors(machine, field, invocation.at);
    const define = (name?: string) => {
      if (name === undefined) machine.calls.callUnseen(invocation.args, invocation.at);
      model.each(objects, (thing) =>
        model.each(descriptors, (descriptor) => {
          if (name === undefined) model.defineAny(thing, descriptor, onFailure);
          else model.define(thing, name, descriptor, onFailure);
        }),
      );
    };
    eachKey(machine, writtenKeys(machine, invocation.at, key), define, define);
    return onFailure === "throw" ? objects : [unseen];
  };
}

function defineAll(machine: Machine, target: Value, descriptors: Value, at: Node): void {
  const { model } = machine;
  model.each(present(descriptors), (source) => {
    const names =
      source instanceof AbstractObject ? model.namesOf(source, "enumerable") : undefined;
    const define = (name: string) => {
      const choices = readDescriptors(machine, model.get(source, name, at), at);
      model.each(names?.isExact ? [true] : [true, false], (isDefined) => {
        if (isDefined)
          model.each(target, (thing) =>
            model.each(choices, (descriptor) => model.define(thing, name, descriptor)),
          );
      });
    };
    const defineAny = () => model.each(target, (thing) => model.setAny(thing, [unseen]));
    for (const key of names?.items ?? [[unseen]]) eachKey(machine, keysIn(key), define, defineAny);
  });
}

const defineProperties: Operation = (machine, invocation) => {
  const target = present(argument(invocation, 0, machine));
  defineAll(machine, target, argument(invocation, 1, machine), invocation.at);
  return target;
};

const getPrototypeOf: Operation = (machine, invocation) => {
  const prototypesOf = (value: Value): Value =>
    union(
      value.map((thing) => {
        if (!(thing instanceof AbstractObject)) return [unseen];
        return thing.oneOf ? prototypesOf(thing.oneOf.holds) : machine.realm.prototypesOf(thing);
      }),
    );
  return prototypesOf(argument(invocation, 0, machine));
};

const setPrototypeOf: Operation = (machine, invocation) => {
  const target = present(argument(invocation, 0, machine));
  const prototype = argument(invocation, 1, machine);
  machine.model.each(target, (thing) => machine.heap.setPrototype(thing, prototype));
  return target;
};

const getOwnPropertyDescriptor: Operation = (machine, invocation) => {
  const { at } = invocation;
  const { heap, model } = machine;
  const [sources, key] = [0, 1].map((index) => argument(invocation, index, machine));
  const names = keysIn(key);
  return model.collect(sources, (source) => {
    if (!(source instanceof AbstractObject) || source.oneOf || names === "any")
      return [heap.typed(at)];
    const role = `descriptor ${sources.indexOf(source)}`;
    return model.collect(names, (name) =>
      union(
        source.slot(name).holds.map((slot, index) => {
          if (slot === "absent" && source.origin.type) return [heap.typed(at)];
          return writeDescriptor(machine, slot, at, `${role} ${name} ${index}`);
        }),
      ),
    );
  });
};

const getOwnPropertyDescriptors: Operation = (machine, invocation) => {
  const { at } = invocation;
  const { heap, model } = machine;
  const sources = argument(invocation, 0, machine);
  return model.collect(sources, (source) => {
    if (!(source instanceof AbstractObject) || source.oneOf) return [heap.typed(at)];
    const role = `descriptors ${sources.indexOf(source)}`;
    const result = heap.make(at, {}, role);
    // A member that the source may lack has no single descriptor.
    if (source.others.holds.some((slot) => slot !== "absent")) model.hide(result);
    for (const [key, { holds }] of source.properties) {
      const isListed = holds.some((slot) => typeof slot === "object");
      const isKnown = holds.length === 1 && isListed;
      if (
        isKnown ||
        (!isListed && holds.every((slot) => slot === "absent" || slot === "skipped"))
      ) {
        if (isKnown)
          model.define(result, key, {
            value: writeDescriptor(machine, holds[0], at, `${role} ${key}`),
            enumerable: true,
          });
      } else model.define(result, key, { value: [unseen], enumerable: true });
    }
    return [result];
  });
};

type ListEntry = (
  key: Value,
  value: () => Value,
  machine: Machine,
  at: Node,
  index: number,
) => Value;

/** Lists the members of an object as an array. */
function listProperties(mode: KeySelection, entryOf: ListEntry = (key) => key): Operation {
  return (machine, invocation) => {
    const { at } = invocation;
    const { heap, model } = machine;
    return model.collect(argument(invocation, 0, machine), (source) => {
      const names = source instanceof AbstractObject ? model.namesOf(source, mode) : undefined;
      if (!names) return [heap.typed(at)];
      const read = (key: Value) => {
        const names = keysIn(key);
        return names === "any" ? model.getAny(source, at) : model.get(source, names[0], at);
      };
      const entries = names.items.map((key, index) =>
        entryOf(key, () => read(key), machine, at, index),
      );
      return [heap.makeList(at, entries, names.isExact)];
    });
  };
}

/** Whether an object has a member of its own. */
function hasOwn(target: Value, key: Value): Value {
  const names = keysIn(key);
  if (names === "any") return [unseen];
  const answers = target.flatMap((object) =>
    names.flatMap((name): Value => {
      if (!(object instanceof AbstractObject)) return [unseen];
      const { holds } = object.properties.get(name) ?? object.others;
      const isOwn = holds.map((slot) => {
        if (typeof slot === "object") return true;
        return (slot === "absent" || slot === "skipped") && !object.origin.type ? false : unseen;
      });
      return object.oneOf ? [unseen] : isOwn;
    }),
  );
  return [...new Set(answers)];
}

const fromEntries: Operation = (machine, invocation) => {
  const { at } = invocation;
  const { heap, model } = machine;
  const object = heap.make(at, {});
  const entries = machine.protocols.toList(argument(invocation, 0, machine), at);
  const known = heap.visibleElements(entries);
  for (const entry of known ?? [heap.itemsIn(entries, at)]) {
    const [key, value] = [0, 1].map((index) => heap.elementAt(entry, index, at));
    const define = (name: string) => model.write(object, name, value, plain);
    eachKey(machine, known ? keysIn(key) : "any", define, () => model.setAny(object, value));
  }
  return [object];
};

const freeze: Operation = (machine, invocation) => {
  const target = argument(invocation, 0, machine);
  machine.model.each(target, (thing) => {
    if (thing instanceof AbstractObject) machine.model.freeze(thing);
  });
  return target;
};

/** Later writes of new members do nothing, or throw. */
const preventExtensions: Operation = (machine, invocation) => {
  const target = argument(invocation, 0, machine);
  for (const thing of target) if (thing instanceof AbstractObject) thing.mayRefuse = true;
  return target;
};

const callFunction: Operation = (machine, invocation) => {
  const { self, args, at } = invocation;
  const values = args.values.slice(1);
  return callEach(machine, self, argument(invocation, 0, machine), { ...args, values }, at);
};

const applyFunction: Operation = (machine, invocation) => {
  const elements = machine.heap.visibleElements(argument(invocation, 1, machine));
  const args = { values: elements ?? [], open: !elements };
  return callEach(machine, invocation.self, argument(invocation, 0, machine), args, invocation.at);
};

const bindFunction: Operation = (machine, invocation) => {
  const { self, args, at } = invocation;
  const { calls, heap, outside, region } = machine;
  const bound = argument(invocation, 0, machine);
  return self.map((target): Thing => {
    if (!(target instanceof AbstractObject)) return unseen;
    const invoke: Origin["invoke"] = (_self, given, site) => {
      const values = [...args.values.slice(1), ...given.values];
      return calls.call(target, bound, { ...given, values }, site);
    };
    const { member, binding, builtin, path } = target.origin;
    const boundTarget = {
      target: binding?.target ?? builtin ?? path,
      prepends: !!binding?.prepends || args.open || args.values.length > 1,
    };
    const made = heap.make(at, { type: noType, member, binding: boundTarget, invoke }, target);
    // Who gets the function gets it with the values that it is bound to.
    const closure = calls.closureOf(target);
    if (closure && region.isInvolved(closure.node))
      outside.admitCode(made, region.callerOf(closure.node), () => {
        calls.call(made, [unseen], anyArguments, at);
      });
    return made;
  });
};

/** Only a private literal or a frozen handler without a custom prototype has a known set of traps. */
function hasKnownTraps(handler: Thing, at: Node, index: SourceIndex): handler is AbstractObject {
  if (!(handler instanceof AbstractObject) || handler.prototype) return false;
  const { place, frozen } = handler;
  if (frozen?.holds.every(Boolean)) return true;
  if (at.type !== "NewExpression" || place?.type !== "ObjectExpression") return false;
  const input = at.arguments[1];
  if (input === place) return true;
  const alias = input?.type === "Identifier" ? index.variableOf(input) : undefined;
  const definition = alias?.defs[0];
  return (
    definition?.type === "Variable" &&
    definition.node.init === place &&
    !!alias?.references.every((ref) => ref.init || ref.identifier === input)
  );
}

/** A private literal or a frozen handler can keep Reflect.construct as its only trap. */
function forwardsConstruction({ index, region }: Machine, handler: Thing, at: Node): boolean {
  if (!hasKnownTraps(handler, at, index)) return false;
  // The region can omit a write to the global object or its static methods.
  if (
    index.hasChange("Reflect") ||
    index.sitesOf("Reflect").some((site) => region.isOpen(site, "construct"))
  )
    return false;
  const [slot, ...others] = handler.slot("construct").holds;
  return (
    !others.length &&
    typeof slot === "object" &&
    "value" in slot &&
    slot.value instanceof AbstractObject &&
    slot.value.origin.builtin === "Reflect.construct"
  );
}

/** What a handler has no trap for goes to the target. */
const createProxy: Operation = (machine, invocation) => {
  const { at } = invocation;
  const { calls, heap, identity, model, state } = machine;
  const [target, handler] = [0, 1].map((index) => argument(invocation, index, machine));
  const [holder] = handler;
  const names = holder instanceof AbstractObject ? model.namesOf(holder, "strings") : undefined;
  const type = () => machine.types.typeAt(at);
  if (handler.length !== 1 || !names?.isExact) {
    identity.lose(target);
    calls.disclose(handler, at);
    const proxy = heap.make(at, { type }, "proxy");
    model.fill(proxy, unseen);
    return [proxy];
  }
  const traps = new Set(names.items.flat());
  const known = hasKnownTraps(holder, at, machine.index);
  // A trap can assign another through `this`, or inherit one later from Object.prototype.
  const forwards = (name: string) =>
    known &&
    !traps.has(name) &&
    !machine.index.changesOf(name).some((site) => site.type !== "Property");
  if (!traps.size && ["set", "defineProperty", "getOwnPropertyDescriptor"].every(forwards))
    return target;
  const trap = (name: string, args: readonly Value[], site: Node): Value | undefined =>
    traps.has(name)
      ? callEach(
          machine,
          model.get(holder, name, site),
          handler,
          argumentsOf(target, ...args),
          site,
        )
      : undefined;
  const listOf = ({ open, rest = [unseen], values }: Arguments, site: Node): Value => [
    heap.makeList(site, open ? [...values, rest] : values, !open, "arguments"),
  ];
  const [first] = target;
  const isCall =
    traps.has("apply") ||
    (traps.has("construct") && !(traps.size === 1 && forwardsConstruction(machine, holder, at)));
  const origin: Origin = {
    type,
    trap,
    mayTrapSet: !forwards("set"),
    definitionTarget:
      forwards("getOwnPropertyDescriptor") && forwards("defineProperty") ? target : undefined,
    member: first instanceof AbstractObject && !isCall ? first.origin.member : undefined,
    binding: first instanceof AbstractObject && !isCall ? first.origin.binding : undefined,
    read: (key, receiver, site) => trap("get", [[machine.realm.keyValue(key)], receiver], site),
    ...((traps.has("apply") || target.some(isVisibleFunction)) && {
      invoke: (self: Value, args: Arguments, site: Node) =>
        trap("apply", [self, listOf(args, site)], site) ??
        callEach(machine, target, self, args, site),
    }),
    ...(traps.has("construct") && {
      construct: (args: Arguments, site: Node) => {
        const made = trap("construct", [listOf(args, site), target], site) ?? [];
        // The region does not follow an object back into the trap.
        calls.disclose(made, site);
        return made;
      },
    }),
  };
  const proxy = heap.make(at, origin, "proxy");
  proxy.oneOf ??= new Cell<Thing>([], proxy.exists);
  state.write(proxy.oneOf, target);
  identity.refer(proxy);
  // No operation runs this trap, which can do anything with the target.
  if (traps.has("defineProperty")) model.fill(proxy, unseen);
  return [proxy];
};

interface Reactions {
  readonly onFulfilled?: Value;
  readonly onRejected?: Value;
  /** Whether the new promise settles like the one before, whatever a callback returns. */
  readonly isTransparent?: boolean;
}

/** Queues the callbacks for the time when the promise settles. */
function reactWith(reactionsOf: (args: Arguments) => Reactions): Operation {
  return (machine, { self, args, at }) => {
    const { jobs, model, state } = machine;
    const { onFulfilled = [], onRejected = [], isTransparent } = reactionsOf(args);
    const { doubt, promise, reject, settle } = jobs.makePromise(at);
    jobs.afterwards(self, () => {
      const { result, isFulfilled, isRejected } = jobs.outcomeOf(self);
      const results: Value[] = [];
      const run = (callbacks: Value, given: Arguments) => {
        const call = () => {
          const returned = callEach(machine, callbacks, undefinedValue, given, at);
          results.push(isTransparent || !callbacks.length ? result : returned);
          return true;
        };
        state.attempt(call, reject, doubt);
      };
      if (isFulfilled !== false)
        run(onFulfilled, result.every((it) => it === unseen) ? anyArguments : argumentsOf(result));
      // Whether another promise rejects is not known.
      if (isRejected !== false && onRejected.length)
        model.each(isFulfilled === false ? [true] : [true, false], (isRun) => {
          if (isRun) run(onRejected, anyArguments);
        });
      if (isRejected !== false && (isTransparent || !onRejected.length))
        if (isRejected) reject();
        else doubt();
      if (!results.length || (isTransparent && isFulfilled === false)) return;
      // `finally` waits for what its callback returns.
      if (isTransparent) jobs.queue(2, () => settle(union(results)));
      else settle(union(results));
    });
    return [promise];
  };
}

/** Settles when every item of a list has, with a list of what they give, or like one that rejects. */
const waitForAll: Operation = (machine, invocation) => {
  const { at } = invocation;
  const { heap, jobs } = machine;
  const { doubt, promise, reject, settle } = jobs.makePromise(at);
  const given = machine.protocols.toList(argument(invocation, 0, machine), at);
  const known = heap.visibleElements(given);
  const items = known ?? [heap.itemsIn(given, at)];
  const results = new Map<number, Value>();
  const settleAll = () =>
    settle([
      heap.makeList(
        at,
        items.map((_item, index) => results.get(index) ?? []),
        !!known,
      ),
    ]);
  for (const [index, item] of items.entries())
    jobs.afterwards(item, () => {
      const { result, isFulfilled, isRejected } = jobs.outcomeOf(item);
      if (isRejected) reject();
      else if (isRejected === undefined) doubt();
      if (isFulfilled === false) return;
      results.set(index, result);
      if (results.size === items.length) settleAll();
    });
  if (!items.length) settleAll();
  return [promise];
};

const integers = ["Int8", "Uint8", "Uint8Clamped", "Int16", "Uint16", "Int32", "Uint32"];
const others = ["BigInt64", "BigUint64", "Float16", "Float32", "Float64"];
const arrays = ["", ...integers, ...others].map((name) => `${name}Array`);

/** Constructs an instance of the class that a static method is called on. */
const constructSelf: Operation = (machine, { self, args, at }) =>
  union(self.map((thing) => machine.classes.construct(thing, args, at)));

/** `of` makes a list of its arguments, or an instance of a class of the file. */
const listArguments: Operation = (machine, { self, args, at }) => {
  const isVisible = (it: Thing) => it instanceof AbstractObject && machine.classes.has(it);
  if (self.some(isVisible)) return constructSelf(machine, { self, args, at });
  return [machine.heap.makeList(at, [...args.values, args.rest ?? []], !args.open)];
};

/** `from` lists what an iteration gives, or what a function makes of it. */
const listItems: Operation = (machine, invocation) => {
  const { args, at } = invocation;
  const { heap, model, protocols } = machine;
  const [given, mapper, self] = [0, 1, 2].map((index) => argument(invocation, index, machine));
  const items = protocols.toList(given, at);
  if (mapper.every((thing) => thing === undefined))
    return constructSelf(machine, { ...invocation, args: { ...args, values: [items] } });
  const [length, ...others] = heap.isListed(items)
    ? []
    : model.collect(items, (it) =>
        it instanceof AbstractObject && !it.origin.type ? model.get(it, "length", at) : [],
      );
  const isLength = !others.length && typeof length === "number" && length <= maxElements;
  const known =
    heap.visibleElements(items) ??
    (isLength ? Array.from({ length }, () => undefinedValue) : undefined);
  const source = heap.makeList(at, known ?? [heap.itemsIn(items, at)], !!known, "source");
  const map = listMethods["Array.prototype.map"];
  const mapped = map(machine, { self: [source], args: argumentsOf(mapper, self), at });
  return constructSelf(machine, { ...invocation, args: argumentsOf(mapped) });
};

/**
 * The operations that write members, move them, or run a callback at a specified time. Each has the
 * name and the effect that ECMAScript, DOM or HTML specifies. A call to anything else is a call to
 * code that is not visible.
 */
export const builtins: ReadonlyMap<string, Operation> = new Map(
  Object.entries<Operation>({
    ...Object.fromEntries(
      arrays.flatMap((name) => [
        [`${name}.from`, listItems],
        [`${name}.of`, listArguments],
      ]),
    ),
    ...copies,
    ...listMethods,
    ...mapMethods,
    ...textMethods,
    "Object.assign": (machine, invocation) => {
      const { args, at } = invocation;
      const { model } = machine;
      const target = present(argument(invocation, 0, machine));
      model.each(target, (thing) => {
        if (!(thing instanceof AbstractObject)) return;
        for (const source of args.values.slice(1)) model.copy(thing, source, "set", at);
        if (!args.open) return;
        model.each([true, false], (isGiven) => {
          if (isGiven) model.copy(thing, args.rest ?? [unseen], "set", at);
        });
      });
      return target;
    },
    "Object.create": (machine, invocation) => {
      const object = machine.heap.make(invocation.at, {});
      machine.heap.setPrototype(object, argument(invocation, 0, machine));
      defineAll(machine, [object], argument(invocation, 1, machine), invocation.at);
      return [object];
    },
    "Object.defineProperty": defineProperty("throw"),
    "Reflect.defineProperty": defineProperty("ignore"),
    "Object.defineProperties": defineProperties,
    "get Object.prototype.__proto__": (machine, { self, at }) =>
      getPrototypeOf(machine, { self, args: argumentsOf(self), at }),
    "set Object.prototype.__proto__": (machine, { self, args, at }) =>
      setPrototypeOf(machine, { self, args: argumentsOf(self, args.values[0]), at }),
    "Object.getPrototypeOf": getPrototypeOf,
    "Reflect.getPrototypeOf": getPrototypeOf,
    "Object.setPrototypeOf": setPrototypeOf,
    "Reflect.setPrototypeOf": setPrototypeOf,
    "Object.getOwnPropertyDescriptor": getOwnPropertyDescriptor,
    "Reflect.getOwnPropertyDescriptor": getOwnPropertyDescriptor,
    "Object.getOwnPropertyDescriptors": getOwnPropertyDescriptors,
    "Object.getOwnPropertyNames": listProperties("strings"),
    "Object.getOwnPropertySymbols": listProperties("symbols"),
    "Object.keys": listProperties("enumerableStrings"),
    "Reflect.ownKeys": listProperties("all"),
    "Object.values": listProperties("enumerableStrings", (_key, value) => value()),
    "Object.entries": listProperties("enumerableStrings", (key, value, machine, at, index) => [
      machine.heap.makeEntry(at, [key, value()], index),
    ]),
    "Object.fromEntries": fromEntries,
    "Object.hasOwn": (machine, invocation) =>
      hasOwn(argument(invocation, 0, machine), argument(invocation, 1, machine)),
    "Object.prototype.hasOwnProperty": (machine, invocation) =>
      hasOwn(invocation.self, argument(invocation, 0, machine)),
    "Object.freeze": freeze,
    "Object.seal": preventExtensions,
    "Object.preventExtensions": preventExtensions,
    "Reflect.preventExtensions": preventExtensions,
    "Reflect.get": (machine, invocation) => {
      const { args, at } = invocation;
      const { heap, model } = machine;
      const keys = keysIn(argument(invocation, 1, machine));
      if (keys === "any") return [heap.typed(at)];
      return union(
        argument(invocation, 0, machine).flatMap((thing) =>
          keys.map((key) => model.get(thing, key, at, undefined, args.values[2])),
        ),
      );
    },
    "Reflect.set": (machine, invocation) => {
      const { model } = machine;
      const { args, at } = invocation;
      const [target, key, value] = [0, 1, 2].map((index) => argument(invocation, index, machine));
      // A spread may omit the receiver, which differs from passing undefined.
      const receiver =
        args.values[3] ??
        (args.open ? union([target, argument(invocation, 3, machine)]) : undefined);
      model.each(present(target), (thing) =>
        eachKey(
          machine,
          writtenKeys(machine, at, key),
          (name) => model.set(thing, name, value, at, "ignore", receiver),
          () => model.each(receiver ?? [thing], (object) => model.setAny(object, value)),
        ),
      );
      return [unseen];
    },
    "Reflect.deleteProperty": (machine, invocation) => {
      const { model } = machine;
      const [target, key] = [0, 1].map((index) => argument(invocation, index, machine));
      model.each(present(target), (thing) =>
        eachKey(
          machine,
          writtenKeys(machine, invocation.at, key),
          (name) => model.remove(thing, name, invocation.at),
          () => model.removeAny(thing),
        ),
      );
      return [unseen];
    },
    "Reflect.apply": (machine, invocation) => {
      const [callee = [], self = undefinedValue, list = []] = invocation.args.values;
      const elements = machine.heap.visibleElements(list);
      const args = { values: elements ?? [], open: !elements };
      return callEach(machine, callee, self, args, invocation.at);
    },
    "Reflect.construct": (machine, invocation) => {
      const elements = machine.heap.visibleElements(argument(invocation, 1, machine));
      const args = { values: elements ?? [], open: !elements };
      return union(
        argument(invocation, 0, machine).map((callee) =>
          machine.classes.construct(callee, args, invocation.at),
        ),
      );
    },
    "Function.prototype.call": callFunction,
    "Function.prototype.apply": applyFunction,
    "Function.prototype.bind": bindFunction,
    "Promise.resolve": (machine, invocation) => {
      const value = argument(invocation, 0, machine);
      if (value.every((thing) => machine.jobs.isPromise(thing))) return value;
      const { promise, settle } = machine.jobs.makePromise(invocation.at);
      settle(value);
      return [promise];
    },
    "Promise.all": waitForAll,
    "Promise.reject": (machine, { at }) => {
      const { promise, reject } = machine.jobs.makePromise(at);
      reject();
      return [promise];
    },
    "Promise.prototype.then": reactWith(({ values: [onFulfilled, onRejected] }) => ({
      onFulfilled,
      onRejected,
    })),
    "Promise.prototype.catch": reactWith(({ values: [onRejected] }) => ({ onRejected })),
    "Promise.prototype.finally": reactWith(({ values: [callback] }) => ({
      onFulfilled: callback,
      onRejected: callback,
      isTransparent: true,
    })),
    toJSON: (machine, { self, at }) =>
      self.map((thing) => {
        const { type } = thing instanceof AbstractObject ? thing.origin : {};
        return machine.heap.make(at, { type, isSnapshot: true }, thing);
      }),
    Promise: (machine, invocation) => {
      const { at } = invocation;
      const { doubt, makeSettlers, promise, reject } = machine.jobs.makePromise(at);
      const args = argumentsOf(...makeSettlers());
      const executor = argument(invocation, 0, machine);
      const run = () => {
        callEach(machine, executor, undefinedValue, args, at);
        return true;
      };
      machine.state.attempt(run, reject, doubt);
      return [promise];
    },
    Proxy: createProxy,
    Boolean: (machine, invocation) =>
      argument(invocation, 0, machine).map((thing) => truthOf(thing) ?? unseen),
    Symbol: ({ heap }, { at }) => [heap.makeSymbol(at)],
    String: (machine, invocation) =>
      union(
        argument(invocation, 0, machine).map((thing): Value => {
          if (typeof thing === "symbol") return [unseen];
          if (!(thing instanceof AbstractObject)) return [String(thing)];
          return machine.protocols.toPrimitive([thing], "string", invocation.at);
        }),
      ),
    queueMicrotask: (machine, invocation) => {
      machine.jobs.afterwards([], () => {
        callEach(
          machine,
          argument(invocation, 0, machine),
          undefinedValue,
          argumentsOf(),
          invocation.at,
        );
      });
      return undefinedValue;
    },
    ...webBuiltins,
  }),
);

/** The names that some interface gives to one of the operations. */
export const builtinMethods: ReadonlySet<string> = new Set(
  [...builtins.keys()].flatMap((name) => name.split(".prototype.")[1] ?? []),
);

/** The operations that change the member that an argument names, and the position of the argument. */
export const namedWrites: ReadonlyMap<string, number> = new Map([
  ["Object.defineProperty", 1],
  ["Reflect.defineProperty", 1],
  ["Reflect.set", 1],
  ["Reflect.deleteProperty", 1],
]);

/** The operations that leave the object that they get as it is. */
export const readings: ReadonlySet<string> = new Set([
  ...["Object.keys", "Object.values", "Object.entries", "Object.hasOwn", "Reflect.ownKeys"],
  ...["Object.getOwnPropertyNames", "Object.getOwnPropertySymbols"],
  ...["Object.getOwnPropertyDescriptor", "Object.getPrototypeOf"],
  ...["Reflect.get", "Reflect.getOwnPropertyDescriptor", "Reflect.getPrototypeOf"],
]);

/** The operations after which any member may differ from what the declared type says. */
export const openWrites: ReadonlySet<string> = new Set([
  ...["Object.create", "Object.defineProperties", "Object.getOwnPropertyDescriptors"],
  ...["Object.setPrototypeOf", "Reflect.setPrototypeOf", "Reflect.apply", "Reflect.construct"],
  ...["Proxy", "toJSON", "JSON.stringify", "structuredClone", "Object.fromEntries"],
]);
