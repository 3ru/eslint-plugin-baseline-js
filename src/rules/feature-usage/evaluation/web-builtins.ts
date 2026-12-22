import type { Node } from "estree";
import type { Machine } from "./machine";
import { AbstractObject, argumentsOf, type Thing, type Value } from "./objects";
import { argument, callEach, keysIn, type Operation, undefinedValue } from "./operation";
import { unseen } from "./state";

/** What the DOM remembers for later calls. */
export interface DocumentState {
  /** The classes that `customElements.define` registered, by element name. */
  readonly definitions: Map<string, Value>;
  /** The names that `document.createElement` got for elements that no visible class made. */
  readonly names: Map<Thing, readonly string[]>;
  readonly customElements: Set<AbstractObject>;
  readonly listeners: Map<Thing, { readonly types: Value; readonly callbacks: Value }[]>;
}

export function createDocumentState(): DocumentState {
  return {
    definitions: new Map(),
    names: new Map(),
    customElements: new Set(),
    listeners: new Map(),
  };
}

/** The internal slot that holds an attribute. Its value is null while the element lacks it. */
const attributeSlot = (name: string) => `[[${name.toLowerCase()}]]`;

function readAttribute({ model }: Machine, element: AbstractObject, name: string, at: Node): Value {
  const { holds } = element.slot(attributeSlot(name));
  return holds.includes("absent") ? [null] : model.get(element, attributeSlot(name), at);
}

/** Changes an attribute, then runs the reaction of a custom element that observes it. */
function changeAttribute(valueOf: (given: Value) => Value): Operation {
  return (machine, invocation) => {
    const { self, at } = invocation;
    const { model, document } = machine;
    const value = valueOf(argument(invocation, 1, machine));
    model.each(self, (element) => {
      if (!(element instanceof AbstractObject)) return;
      for (const given of keysIn(argument(invocation, 0, machine))) {
        const name = given.toLowerCase();
        const previous = readAttribute(machine, element, name, at);
        model.define(element, attributeSlot(name), { value, writable: true });
        if (!document.customElements.has(element)) continue;
        const observed = model
          .get(element, "constructor", at)
          .flatMap((constructor) => model.get(constructor, "observedAttributes", at));
        const names = machine.heap.visibleElements(observed);
        if (names && !names.some((entry) => entry.includes(name))) continue;
        const callbacks = model.get(element, "attributeChangedCallback", at);
        const args = argumentsOf([name], previous, value, [null]);
        model.each(names ? [true] : [true, false], (isObserved) => {
          if (isObserved) callEach(machine, callbacks, [element], args, at);
        });
      }
    });
    return undefinedValue;
  };
}

const hasAttribute: Operation = (machine, invocation) => {
  const [element] = invocation.self;
  const [name] = keysIn(argument(invocation, 0, machine));
  if (!(element instanceof AbstractObject) || name === undefined) return [unseen];
  const value = readAttribute(machine, element, name, invocation.at);
  return value.map((item) => (typeof item === "string" || item === null ? item !== null : unseen));
};

const createElement: Operation = (machine, invocation) => {
  const { at } = invocation;
  const { definitions, names, customElements } = machine.document;
  const is = argument(invocation, 1, machine).flatMap((option) =>
    option instanceof AbstractObject ? machine.model.get(option, "is", at) : [],
  );
  const isNamed = is.some((name) => name !== undefined);
  const given = keysIn(isNamed ? is : argument(invocation, 0, machine));
  const [constructor] = given.flatMap((name) => definitions.get(name) ?? []);
  if (constructor !== undefined) {
    const elements = machine.classes.construct(constructor, argumentsOf(), at);
    for (const element of elements)
      if (element instanceof AbstractObject) customElements.add(element);
    return elements;
  }
  const element = machine.heap.typed(at);
  names.set(element, given);
  return [element];
};

const defineElement: Operation = (machine, invocation) => {
  for (const name of keysIn(argument(invocation, 0, machine)))
    machine.document.definitions.set(name, argument(invocation, 1, machine));
  return undefinedValue;
};

const upgradeElement: Operation = (machine, invocation) => {
  const { definitions, names, customElements } = machine.document;
  machine.model.each(argument(invocation, 0, machine), (element) => {
    if (!(element instanceof AbstractObject)) return;
    const constructors = (names.get(element) ?? []).flatMap((name) => definitions.get(name) ?? []);
    for (const constructor of constructors) {
      machine.heap.setPrototype(
        element,
        machine.model.get(constructor, "prototype", invocation.at),
      );
      customElements.add(element);
    }
  });
  return undefinedValue;
};

const addEventListener: Operation = (machine, invocation) => {
  const { listeners } = machine.document;
  const types = argument(invocation, 0, machine);
  const callbacks = argument(invocation, 1, machine);
  for (const target of invocation.self)
    listeners.set(target, [...(listeners.get(target) ?? []), { types, callbacks }]);
  return machine.calls.callPlatform(invocation.args, invocation.at, false);
};

/** A listener that was removed may have been added again, so an event may still run it. */
const removeEventListener: Operation = ({ document: { listeners } }, { self }) => {
  for (const target of self)
    listeners.set(
      target,
      (listeners.get(target) ?? []).map((listener) => ({ ...listener, types: [unseen] })),
    );
  return undefinedValue;
};

/** Runs the listeners of the event type before it returns. */
const dispatchEvent: Operation = (machine, invocation) => {
  const [event] = argument(invocation, 0, machine);
  const [type = [unseen]] = machine.classes.argumentsOf(event)?.values ?? [];
  for (const target of invocation.self)
    for (const { types, callbacks } of machine.document.listeners.get(target) ?? []) {
      const names = [...type, ...types];
      const isKnown = names.length === 2 && !names.includes(unseen);
      if (isKnown && names[0] !== names[1]) continue;
      machine.model.each(isKnown ? [true] : [true, false], (isCalled) => {
        if (isCalled) callEach(machine, callbacks, [target], argumentsOf([event]), invocation.at);
      });
    }
  return [unseen];
};

/** The DOM and HTML operations that call back before they return, or that decide whether to. */
export const webBuiltins: Readonly<Record<string, Operation>> = {
  "CustomElementRegistry.prototype.define": defineElement,
  "CustomElementRegistry.prototype.upgrade": upgradeElement,
  "Document.prototype.createElement": createElement,
  "Element.prototype.setAttribute": changeAttribute((value) => value),
  "Element.prototype.removeAttribute": changeAttribute(() => [null]),
  "Element.prototype.toggleAttribute": changeAttribute(([force]) =>
    typeof force === "boolean" ? [force ? "" : null] : [unseen],
  ),
  "Element.prototype.hasAttribute": hasAttribute,
  "EventTarget.prototype.addEventListener": addEventListener,
  "EventTarget.prototype.removeEventListener": removeEventListener,
  "EventTarget.prototype.dispatchEvent": dispatchEvent,
};

export interface Callbacks {
  readonly self: Thing;
  readonly callbacks: Value;
}

/** The callbacks that any other DOM call may run before it returns. */
export function reactionsTo(
  { document, model, spend }: Machine,
  given: Value,
  at: Node,
): readonly Callbacks[] {
  spend(document.customElements.size);
  const reactions = [...document.customElements].flatMap((self) => {
    // Any call can move an element. Only a call on the element, or on an object that it gives, such
    // as `classList`, can change its attributes.
    const own = new Set<Thing>([self, ...[...self.described.values()].flat()]);
    const names = ["connectedCallback", "disconnectedCallback"];
    if (given.some((thing) => own.has(thing))) names.push("attributeChangedCallback");
    return names.map((name) => ({
      self,
      callbacks: model.get(self, name, at).filter(isVisibleFunction),
    }));
  });
  const listeners = given.flatMap((target): Callbacks[] =>
    (document.listeners.get(target) ?? []).map(({ callbacks }) => ({ self: target, callbacks })),
  );
  return [...reactions, ...listeners];
}

export function isVisibleFunction(callback: Thing): boolean {
  return callback instanceof AbstractObject && !!callback.origin.invoke;
}
