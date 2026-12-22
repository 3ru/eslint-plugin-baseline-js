import type { Node } from "estree";
import { languageObjects } from "../platform-types";
import {
  AbstractObject,
  type Arguments,
  argumentsOf,
  type Descriptor,
  type ObjectModel,
  type Origin,
  type Slot,
  type Thing,
  type Value,
} from "./objects";
import { union, unseen } from "./state";
import { type DocumentState, webBuiltins } from "./web-builtins";

/** What the specified operations need from the evaluation. */
export interface Machine {
  readonly model: ObjectModel;
  call(callee: Thing, self: Value, args: Arguments, at: Node): Value;
  /** A call of platform code that only the types describe. */
  callPlatform(args: Arguments, at: Node, isLanguage: boolean): Value;
  construct(callee: Thing, args: Arguments, at: Node): Value;
  make(site: Node, origin: Origin, role?: unknown): AbstractObject;
  makeArray(site: Node, elements: readonly Value[], role?: unknown): AbstractObject;
  makePromise(site: Node): { readonly promise: AbstractObject; settle(result: Value): void };
  /** Whether the current statement runs exactly once at this point. */
  isCertain(): boolean;
  isPromise(thing: Thing): boolean;
  typed(site: Node): AbstractObject;
  prototypesOf(object: AbstractObject): Value;
  setPrototype(object: Thing, prototype: Value): void;
  visibleElements(value: Value): readonly Value[] | undefined;
  setElements(array: AbstractObject, elements: readonly Value[] | undefined): void;
  /** Queues a job for the time when the promises among the values have settled. */
  afterwards(value: Value, job: (settled: Value) => void): void;
  /** The arguments that made an object of a platform class. */
  argumentsOf(instance: Thing): Arguments | undefined;
  readonly document: DocumentState;
}

interface Invocation {
  readonly self: Value;
  readonly args: Arguments;
  readonly at: Node;
}

export type Operation = (machine: Machine, invocation: Invocation) => Value;

export const undefinedValue: Value = [undefined];

/** What code outside the file passes. */
export const anyArguments: Arguments = { values: [], open: true };

export function argument({ args, at }: Invocation, index: number, machine: Machine): Value {
  return args.values[index] ?? (args.open ? [machine.typed(at)] : undefinedValue);
}

export function keysIn(value: Value): readonly string[] {
  return value.every((item) => typeof item === "string" || typeof item === "number")
    ? value.map(String)
    : [];
}

function readDescriptor({ model }: Machine, value: Value, at: Node): Descriptor | undefined {
  const [source] = value;
  if (value.length !== 1 || !(source instanceof AbstractObject)) return;
  const fields: Record<string, unknown> = {};
  for (const field of ["value", "get", "set", "enumerable", "writable", "configurable"]) {
    const found = model.find(source, field);
    if (found.length === 1 && found[0] === "absent") continue;
    if (found.some((end) => typeof end === "object" && "describedBy" in end)) return;
    const held = model.get(source, field, at);
    const isFlag = field !== "value" && field !== "get" && field !== "set";
    fields[field] = isFlag ? held.some((item) => item !== false && item !== undefined) : held;
  }
  return fields;
}

function writeDescriptor(machine: Machine, slot: Slot, at: Node, role: string): Value {
  if (typeof slot !== "object") return slot === unseen ? [machine.typed(at)] : undefinedValue;
  const descriptor = machine.make(at, {}, role);
  for (const [field, value] of Object.entries(slot))
    machine.model.define(descriptor, field, { value: [value], enumerable: true, writable: true });
  return [descriptor];
}

function defineProperty(onFailure: "throw" | "ignore"): Operation {
  return (machine, invocation) => {
    const target = argument(invocation, 0, machine);
    const descriptor = readDescriptor(machine, argument(invocation, 2, machine), invocation.at);
    const keys = keysIn(argument(invocation, 1, machine));
    if (!keys.length) machine.callPlatform(invocation.args, invocation.at, true);
    for (const key of keys)
      machine.model.each(target, (thing) => {
        machine.model.define(thing, key, descriptor, onFailure);
      });
    return onFailure === "throw" ? target : [unseen];
  };
}

function defineAll(machine: Machine, target: Value, descriptors: Value, at: Node): void {
  machine.model.each(descriptors, (source) => {
    if (!(source instanceof AbstractObject)) return;
    for (const key of [...source.properties.keys()]) {
      const descriptor = readDescriptor(machine, machine.model.get(source, key, at), at);
      machine.model.each(target, (thing) => machine.model.define(thing, key, descriptor));
    }
  });
}

const defineProperties: Operation = (machine, invocation) => {
  const target = argument(invocation, 0, machine);
  defineAll(machine, target, argument(invocation, 1, machine), invocation.at);
  return target;
};

const getPrototypeOf: Operation = (machine, invocation) =>
  union(
    argument(invocation, 0, machine).map((thing) =>
      thing instanceof AbstractObject ? machine.prototypesOf(thing) : [unseen],
    ),
  );

const setPrototypeOf: Operation = (machine, invocation) => {
  const target = argument(invocation, 0, machine);
  const prototype = argument(invocation, 1, machine);
  machine.model.each(target, (thing) => machine.setPrototype(thing, prototype));
  return target;
};

const getOwnPropertyDescriptor: Operation = (machine, invocation) => {
  const [source] = argument(invocation, 0, machine);
  const [key] = keysIn(argument(invocation, 1, machine));
  if (!(source instanceof AbstractObject) || key === undefined)
    return [machine.typed(invocation.at)];
  return union(
    source
      .slot(key)
      .holds.map((slot, index) =>
        slot === "absent" && source.origin.type
          ? [machine.typed(invocation.at)]
          : writeDescriptor(machine, slot, invocation.at, `descriptor ${index}`),
      ),
  );
};

const getOwnPropertyDescriptors: Operation = (machine, invocation) => {
  const [source] = argument(invocation, 0, machine);
  const result = machine.make(invocation.at, {});
  if (!(source instanceof AbstractObject)) return [machine.typed(invocation.at)];
  for (const [key, { holds }] of source.properties) {
    if (holds.length === 1 && typeof holds[0] === "object")
      machine.model.define(result, key, {
        value: writeDescriptor(machine, holds[0], invocation.at, key),
        enumerable: true,
      });
  }
  return [result];
};

/** Lists the properties of an object whose every property is visible, as an array. */
function listProperties(
  entryOf: (key: string, value: () => Value, machine: Machine, at: Node) => Value,
): Operation {
  return (machine, invocation) => {
    const { at } = invocation;
    const [source] = argument(invocation, 0, machine);
    if (!(source instanceof AbstractObject) || source.origin.type) return [machine.typed(at)];
    const keys = [...source.properties].filter(([, { holds }]) => !holds.includes("absent"));
    const entries = keys.map(([key]) =>
      entryOf(key, () => machine.model.get(source, key, at), machine, at),
    );
    return [machine.makeArray(at, entries)];
  };
}

const listKeys = listProperties((key) => [key]);

const freeze: Operation = (machine, invocation) => {
  const target = argument(invocation, 0, machine);
  machine.model.each(target, (thing) => {
    if (thing instanceof AbstractObject) machine.model.freeze(thing);
  });
  return target;
};

const callFunction: Operation = (machine, invocation) => {
  const { self, args, at } = invocation;
  const values = args.values.slice(1);
  return callEach(machine, self, argument(invocation, 0, machine), { ...args, values }, at);
};

const applyFunction: Operation = (machine, invocation) => {
  const elements = machine.visibleElements(argument(invocation, 1, machine));
  const args = { values: elements ?? [], open: !elements };
  return callEach(machine, invocation.self, argument(invocation, 0, machine), args, invocation.at);
};

export function callEach(
  machine: Machine,
  callees: Value,
  self: Value,
  args: Arguments,
  at: Node,
): Value {
  const results: Value[] = [];
  machine.model.each(callees, (callee) => {
    if (callee !== undefined) results.push(machine.call(callee, self, args, at));
  });
  return union(results);
}

const bindFunction: Operation = (machine, invocation) => {
  const { self, args, at } = invocation;
  const bound = argument(invocation, 0, machine);
  return self.map((target): Thing => {
    if (!(target instanceof AbstractObject)) return unseen;
    const { member } = target.origin;
    return machine.make(
      at,
      {
        type: () => undefined,
        member,
        invoke: member
          ? undefined
          : (_self, given, site) => {
              const values = [...args.values.slice(1), ...given.values];
              return machine.call(target, bound, { values, open: given.open }, site);
            },
      },
      target,
    );
  });
};

/** Queues the callbacks for the time when the promise settles. `catch` may never run its callback. */
function reactWith(callbacksOf: (args: Arguments) => { always?: Value; maybe?: Value }): Operation {
  return (machine, { self, args, at }) => {
    const { always = [], maybe = [] } = callbacksOf(args);
    const { promise, settle } = machine.makePromise(at);
    machine.afterwards(self, (settled) => {
      const given = settled.includes(unseen) ? anyArguments : argumentsOf(settled);
      const results = [callEach(machine, always, undefinedValue, given, at)];
      machine.model.each([true, false], (isRejected) => {
        if (isRejected) results.push(callEach(machine, maybe, undefinedValue, anyArguments, at));
      });
      settle(union(results));
    });
    return [promise];
  };
}

/** Calls the first argument with each element, in the specified order. */
const visitElements =
  (isDescending: boolean): Operation =>
  (machine, invocation) => {
    const { self, args, at } = invocation;
    const elements = machine.visibleElements(self);
    if (!elements)
      return machine.callPlatform({ ...args, values: [self, ...args.values] }, at, true);
    const callbacks = argument(invocation, 0, machine);
    const visits = [...elements.entries()];
    for (const [index, element] of isDescending ? visits.reverse() : visits)
      callEach(machine, callbacks, undefinedValue, argumentsOf(element, [index], self), at);
    return [machine.typed(at)];
  };

const arrays = [...languageObjects].filter((name) => name.endsWith("Array"));

/** `from` and `of` construct an instance of the class that they are called on. */
const constructSelf: Operation = (machine, { self, args, at }) =>
  union(self.map((thing) => machine.construct(thing, args, at)));

/** `push` stores its arguments and calls none of them. A list that may grow again is unknown. */
const push: Operation = (machine, { self, args }) => {
  const elements = machine.visibleElements(self);
  const [array] = self;
  const isKnown = machine.isCertain() && !args.open;
  if (elements && array instanceof AbstractObject)
    machine.setElements(array, isKnown ? [...elements, ...args.values] : undefined);
  return [unseen];
};

const visitors = [
  ...["every", "filter", "find", "findIndex", "findLast", "findLastIndex"],
  ...["flatMap", "forEach", "map", "some"],
];

/**
 * The operations that write members, move them, or run a callback at a specified time. Each has the
 * name and the effect that ECMAScript, DOM or HTML specifies. A call to anything else is a call to
 * code that is not visible.
 */
export const builtins: ReadonlyMap<string, Operation> = new Map(
  Object.entries<Operation>({
    ...Object.fromEntries(
      arrays.flatMap((name) => [`${name}.from`, `${name}.of`]).map((name) => [name, constructSelf]),
    ),
    ...Object.fromEntries(
      visitors.map((name) => [`Array.prototype.${name}`, visitElements(name.includes("Last"))]),
    ),
    "Array.prototype.push": push,
    "Object.assign": (machine, invocation) => {
      const target = argument(invocation, 0, machine);
      machine.model.each(target, (thing) => {
        if (!(thing instanceof AbstractObject)) return;
        for (const source of invocation.args.values.slice(1))
          machine.model.copy(thing, source, "set", invocation.at);
      });
      return target;
    },
    "Object.create": (machine, invocation) => {
      const object = machine.make(invocation.at, {});
      machine.setPrototype(object, argument(invocation, 0, machine));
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
    "Object.getOwnPropertyNames": listKeys,
    "Object.keys": listKeys,
    "Reflect.ownKeys": listKeys,
    "Object.values": listProperties((_key, value) => value()),
    "Object.entries": listProperties((key, value, machine, at) => [
      machine.makeArray(at, [[key], value()], key),
    ]),
    "Object.freeze": freeze,
    "Reflect.get": (machine, invocation) => {
      const { args, at } = invocation;
      const keys = keysIn(argument(invocation, 1, machine));
      if (!keys.length) return [machine.typed(at)];
      const target = argument(invocation, 0, machine);
      return union(
        target.flatMap((thing) =>
          keys.map((key) => machine.model.get(thing, key, at, undefined, args.values[2])),
        ),
      );
    },
    "Reflect.set": (machine, invocation) => {
      for (const key of keysIn(argument(invocation, 1, machine)))
        machine.model.each(argument(invocation, 0, machine), (thing) => {
          machine.model.set(thing, key, argument(invocation, 2, machine), invocation.at);
        });
      return [unseen];
    },
    "Reflect.deleteProperty": (machine, invocation) => {
      for (const key of keysIn(argument(invocation, 1, machine)))
        machine.model.each(argument(invocation, 0, machine), (thing) => {
          machine.model.remove(thing, key);
        });
      return [unseen];
    },
    "Reflect.apply": (machine, invocation) => {
      const [callee = [], self = undefinedValue, list = []] = invocation.args.values;
      const elements = machine.visibleElements(list);
      const args = { values: elements ?? [], open: !elements };
      return callEach(machine, callee, self, args, invocation.at);
    },
    "Reflect.construct": (machine, invocation) => {
      const elements = machine.visibleElements(argument(invocation, 1, machine));
      const args = { values: elements ?? [], open: !elements };
      return union(
        argument(invocation, 0, machine).map((callee) =>
          machine.construct(callee, args, invocation.at),
        ),
      );
    },
    "Function.prototype.call": callFunction,
    "Function.prototype.apply": applyFunction,
    "Function.prototype.bind": bindFunction,
    "Promise.resolve": (machine, invocation) => {
      const value = argument(invocation, 0, machine);
      if (value.every(machine.isPromise)) return value;
      const { promise, settle } = machine.makePromise(invocation.at);
      settle(value);
      return [promise];
    },
    "Promise.prototype.then": reactWith(({ values: [always, maybe] }) => ({ always, maybe })),
    "Promise.prototype.catch": reactWith(({ values: [maybe] }) => ({ maybe })),
    "Promise.prototype.finally": reactWith(({ values: [always] }) => ({ always })),
    toJSON: (machine, { self, at }) =>
      self.map((thing) => {
        const { type } = thing instanceof AbstractObject ? thing.origin : {};
        return machine.make(at, { type, isSnapshot: true }, thing);
      }),
    Promise: (machine, invocation) => {
      const { promise, settle } = machine.makePromise(invocation.at);
      const invoke: Origin["invoke"] = (_self, { values: [result = undefinedValue] }) => {
        settle(result);
        return undefinedValue;
      };
      const settler = [machine.make(invocation.at, { type: () => undefined, invoke }, "settler")];
      const executor = argument(invocation, 0, machine);
      callEach(machine, executor, undefinedValue, argumentsOf(settler, settler), invocation.at);
      return [promise];
    },
    Proxy: (machine, invocation) => {
      const [target, handler] = [0, 1].map((index) => argument(invocation, index, machine));
      const { at } = invocation;
      const traps = handler.flatMap((thing) => machine.model.get(thing, "get", at));
      const isVisible = traps.length > 0 && traps.every((trap) => trap instanceof AbstractObject);
      const read: Origin["read"] = (key, receiver, site) =>
        callEach(machine, traps, handler, argumentsOf(target, [key], receiver), site);
      const proxy = machine.make(
        at,
        { type: machine.typed(at).origin.type, read: isVisible ? read : undefined },
        "proxy",
      );
      machine.model.fill(proxy, unseen);
      return [proxy];
    },
    String: (machine, invocation) =>
      union(
        argument(invocation, 0, machine).map((thing): Value => {
          if (typeof thing === "symbol") return [unseen];
          if (!(thing instanceof AbstractObject)) return [String(thing)];
          const convert = machine.model.get(thing, "toString", invocation.at);
          return callEach(machine, convert, [thing], argumentsOf(), invocation.at);
        }),
      ),
    queueMicrotask: (machine, invocation) => {
      machine.afterwards([], () => {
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
