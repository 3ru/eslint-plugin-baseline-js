import type { Node } from "estree";
import { entryOf } from "../memoize";
import { isOne } from "./identity";
import { listenerBuiltins } from "./listeners";
import type { Machine } from "./machine";
import { AbstractObject, argumentsOf, type Thing, type Value } from "./objects";
import {
  argument,
  callEach,
  eachKey,
  keysIn,
  type Operation,
  present,
  undefinedValue,
} from "./operation";
import { Cell, union, unseen } from "./state";

/** What the DOM remembers for later calls. What a path can change lives in cells. */
export interface DocumentState {
  /** What `customElements.define` registered, by element name. */
  readonly definitions: Map<string, Cell<Definition | undefined>>;
  /** The definition of each class that it can have registered, also if the name is unknown. */
  readonly defined: Map<Thing, Definition>;
  /** The names that `document.createElement` can have got for an element. They only grow. */
  readonly names: Map<Thing, ReadonlySet<string>>;
  /** The definition of each custom element. */
  readonly customElements: Map<AbstractObject, Cell<Definition>>;
}

interface Definition {
  readonly maker: Thing;
  /** The attributes that the class observes. The registration reads them once. */
  readonly observed: readonly Value[] | undefined;
}

export function createDocumentState(): DocumentState {
  return {
    definitions: new Map(),
    defined: new Map(),
    names: new Map(),
    customElements: new Map(),
  };
}

// Attributes

/** The internal slot that holds an attribute. Its value is null while the element lacks it. */
const attributeSlot = (name: string) => `[[${name.toLowerCase()}]]`;

/** What an attribute can be. Only an element that the file made is known to lack one. */
function readAttribute(machine: Machine, element: AbstractObject, name: string, at: Node): Value {
  const isKnown = isOne(element) && !mayReflect(machine, element);
  return union(
    element.slot(attributeSlot(name)).holds.map((slot): Value => {
      if (typeof slot === "object") return machine.model.get(element, attributeSlot(name), at);
      return [slot === "absent" && isKnown ? null : unseen];
    }),
  );
}

/** Whether the file wrote a member whose setter can set an attribute, as `id` and `className` do. */
function mayReflect({ realm }: Machine, { properties }: AbstractObject): boolean {
  return [...properties].some(([key, { holds }]) => {
    if (key.startsWith("[[")) return false;
    return holds.some(
      (slot) => slot === "skipped" || (slot !== "absent" && !realm.tracked.has(key)),
    );
  });
}

/** Changes an attribute, then runs the reaction of a custom element that observes it. */
function changeAttribute(valueOf: (given: Value) => Value): Operation {
  return (machine, invocation) => {
    const { self, at } = invocation;
    const { model } = machine;
    const value = valueOf(argument(invocation, 1, machine));
    const keys = keysIn(argument(invocation, 0, machine));
    model.each(present(self), (element) => {
      if (!(element instanceof AbstractObject)) return;
      eachKey(
        machine,
        keys,
        (given) => {
          const name = given.toLowerCase();
          const previous = readAttribute(machine, element, name, at);
          model.define(element, attributeSlot(name), { value, writable: true });
          react(machine, element, [name], [[name], previous, value, [null]], at);
        },
        () => {
          model.setAny(element, [unseen]);
          react(machine, element, [], [[unseen], [unseen], value, [null]], at);
        },
      );
    });
    return undefinedValue;
  };
}

/** Tells a custom element that an attribute changed, if its class observes the attribute. */
function react(
  machine: Machine,
  element: AbstractObject,
  names: readonly string[],
  args: readonly Value[],
  at: Node,
): void {
  const { document, model } = machine;
  model.each(document.customElements.get(element)?.holds ?? [], ({ observed }) => {
    const isKnown = observed && names.length > 0;
    if (isKnown && !observed.some((entry) => names.some((name) => entry.includes(name)))) return;
    model.each(isKnown ? [true] : [true, false], (isObserved) => {
      if (isObserved) runReaction(machine, element, "attributeChangedCallback", args, at);
    });
  });
}

/** Calls a reaction of a custom element. The interfaces of the platform have none. */
function runReaction(
  machine: Machine,
  element: AbstractObject,
  name: string,
  args: readonly Value[],
  at: Node,
): void {
  const callbacks = machine.model
    .get(element, name, at)
    .filter((thing) => !(thing instanceof AbstractObject && thing.origin.member));
  callEach(machine, callbacks, [element], argumentsOf(...args), at);
}

const hasAttribute: Operation = (machine, invocation) => {
  const names = keysIn(argument(invocation, 0, machine));
  const answers = present(invocation.self).flatMap((element): Value => {
    if (!(element instanceof AbstractObject) || names === "any") return [unseen];
    return names
      .flatMap((name) => readAttribute(machine, element, name, invocation.at))
      .map((it) => (typeof it === "string" || it === null ? it !== null : unseen));
  });
  return [...new Set(answers)];
};

// Custom elements

const createElement: Operation = (machine, invocation) => {
  const { at } = invocation;
  const { heap, model } = machine;
  const { definitions, names } = machine.document;
  const is = argument(invocation, 1, machine).flatMap((option) =>
    option instanceof AbstractObject ? model.get(option, "is", at) : [],
  );
  const given = keysIn(
    is.some((name) => name !== undefined) ? is : argument(invocation, 0, machine),
  );
  const found = (given === "any" ? [...definitions.keys()] : given).flatMap(
    (name): readonly (Definition | undefined)[] => definitions.get(name)?.holds ?? [undefined],
  );
  const makers = new Set(given === "any" ? [...found, undefined] : found);
  return model.collect([...makers], (definition) => {
    if (definition) return machine.classes.construct(definition.maker, argumentsOf(), at);
    const element = heap.instance(at);
    names.set(element, new Set([...(names.get(element) ?? []), ...(given === "any" ? [] : given)]));
    return [element];
  });
};

export function setDefinition(
  { document, state }: Machine,
  element: AbstractObject,
  definition: Definition,
): void {
  const cell = entryOf(
    document.customElements,
    element,
    () => new Cell<Definition>([], element.exists),
  );
  state.write(cell, [definition]);
}

const noAttributes: readonly Value[] = [];

/** An equal definition is the same one, so that a repeated registration leaves the state as it was. */
function definitionOf({ document, heap, model }: Machine, maker: Thing, at: Node): Definition {
  const attributes = model.get(maker, "observedAttributes", at);
  const isNone = attributes.every((it) => it === undefined);
  const observed = isNone ? noAttributes : heap.visibleElements(attributes);
  const known = document.defined.get(maker);
  if (known && known.observed === observed) return known;
  const definition: Definition = { maker, observed };
  document.defined.set(maker, definition);
  return definition;
}

const defineElement: Operation = (machine, invocation) => {
  const { document, model, state } = machine;
  const makers = argument(invocation, 1, machine);
  const definitions = makers.map((maker) => definitionOf(machine, maker, invocation.at));
  machine.outside.renew();
  const register = (name: string) => {
    const cell = entryOf(
      document.definitions,
      name,
      () => new Cell<Definition | undefined>([undefined]),
    );
    state.write(cell, definitions);
  };
  eachKey(machine, keysIn(argument(invocation, 0, machine)), register, () => {
    for (const name of document.definitions.keys())
      model.each([true, false], (isNamed) => {
        if (isNamed) register(name);
      });
  });
  return undefinedValue;
};

const upgradeElement: Operation = (machine, invocation) => {
  const { document, heap, model } = machine;
  model.each(argument(invocation, 0, machine), (element) => {
    if (!(element instanceof AbstractObject)) return;
    const found = [...(document.names.get(element) ?? [])].flatMap(
      (name): readonly (Definition | undefined)[] =>
        document.definitions.get(name)?.holds ?? [undefined],
    );
    model.each([...new Set(found)], (definition) => {
      if (!definition) return;
      heap.setPrototype(element, model.get(definition.maker, "prototype", invocation.at));
      setDefinition(machine, element, definition);
    });
  });
  return undefinedValue;
};

/** The internal slot that says whether an element is in the document. */
const connectedSlot = "[[connected]]";
const roots = ["documentElement", "head", "body"];

function isConnected({ realm }: Machine, node: Thing): boolean {
  const { described } = realm.builtin("document");
  if (roots.some((name) => described.get(name)?.member === node)) return true;
  const holds = node instanceof AbstractObject ? node.slot(connectedSlot).holds : [];
  return holds.length === 1 && typeof holds[0] === "object";
}

/** Puts the first arguments into the document, which runs the reaction of a custom element. */
function insertNodes(count = Number.POSITIVE_INFINITY): Operation {
  return (machine, { args, at, self }) => {
    const { calls, document, model, state } = machine;
    const isKnown = state.certain && self.every((parent) => isConnected(machine, parent));
    for (const [node, ...others] of isKnown ? args.values.slice(0, count) : []) {
      if (others.length || !(node instanceof AbstractObject) || isConnected(machine, node))
        continue;
      model.define(node, connectedSlot, { value: [true], writable: true });
      if (document.customElements.has(node))
        runReaction(machine, node, "connectedCallback", [], at);
    }
    return calls.callPlatform({ ...args, values: [self, ...args.values] }, at, "web");
  };
}

/** The DOM and HTML operations that call back before they return, or that decide whether to. */
export const webBuiltins: Readonly<Record<string, Operation>> = {
  "CustomElementRegistry.prototype.define": defineElement,
  "CustomElementRegistry.prototype.upgrade": upgradeElement,
  "Document.prototype.createElement": createElement,
  // Without types, only the names of these objects show what they are.
  "customElements.define": defineElement,
  "customElements.upgrade": upgradeElement,
  "document.createElement": createElement,
  "Element.prototype.append": insertNodes(),
  "Element.prototype.prepend": insertNodes(),
  "Element.prototype.replaceChildren": insertNodes(),
  "Node.prototype.appendChild": insertNodes(),
  "Node.prototype.insertBefore": insertNodes(1),
  "Element.prototype.setAttribute": changeAttribute((value) => value),
  "Element.prototype.removeAttribute": changeAttribute(() => [null]),
  "Element.prototype.toggleAttribute": changeAttribute((forced) =>
    forced.map((force) => (typeof force === "boolean" ? (force ? "" : null) : unseen)),
  ),
  "Element.prototype.hasAttribute": hasAttribute,
  ...listenerBuiltins,
};

/** A function, and the object that it is called on. */
export interface Callback {
  readonly self: Thing;
  readonly callback: Thing;
}

/** The callbacks that a call may run before it returns, if DOM code or unseen code runs there. */
export function reactionsTo(
  { document, listeners, model, spend }: Machine,
  given: Value,
  at: Node,
  owner: "web" | "unseen",
): readonly Callback[] {
  spend(document.customElements.size);
  const reactions = [...document.customElements.keys()].flatMap((self) => {
    // Any call can move an element. Only a call on the element, or on an object that it gives, such
    // as `classList`, can change its attributes.
    const own = new Set<Thing>([self, ...[...self.described.values()].map(({ member }) => member)]);
    const names = ["connectedCallback", "disconnectedCallback"];
    if (given.some((thing) => own.has(thing))) names.push("attributeChangedCallback");
    return names.flatMap((name) => callbacksIn(self, model.get(self, name, at)));
  });
  const heard = listeners.heard(at, owner === "web" ? given : undefined);
  spend(heard.length);
  return [...reactions, ...heard];
}

export function callbacksIn(self: Thing, value: Value): readonly Callback[] {
  return value.filter(isVisibleFunction).map((callback) => ({ self, callback }));
}

export function isVisibleFunction(callback: Thing): boolean {
  return callback instanceof AbstractObject && !!callback.origin.invoke;
}
