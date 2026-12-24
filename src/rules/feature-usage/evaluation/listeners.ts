import type { Node } from "estree";
import { entryOf } from "../memoize";
import { isOne, isSame } from "./identity";
import type { Machine } from "./machine";
import { AbstractObject, argumentsOf, type Thing, type Value } from "./objects";
import { argument, type Operation, present, undefinedValue } from "./operation";
import { applyBinary, applyUnary, truthOf, unanimous } from "./operators";
import { Cell, union, unseen } from "./state";
import { type Callback, callbacksIn, isVisibleFunction } from "./web-builtins";

interface Options {
  readonly capture: Value;
  readonly signal: Value;
  /** Unknown if only a type describes the options. */
  readonly isOnce: boolean | undefined;
}

/** An event listener as the DOM keeps it. https://dom.spec.whatwg.org/#concept-event-listener */
interface Listener extends Options {
  readonly type: Value;
  readonly callback: Value;
  /** Whether the object has it for certain. Code that is not visible can abort a signal. */
  readonly isCertain: boolean;
  /** Whether a property such as `onclick` holds it, so that another value replaces it. */
  readonly isHandler: boolean;
}

type List = readonly Listener[];

/** An event, and the call that sends it. */
interface Dispatch {
  readonly event: Value;
  readonly type: Value;
  readonly at: Node;
}

/** Owns the listeners of each object, in the order in which an event runs them. */
export class Listeners {
  private readonly lists = new Map<Thing, Cell<List | typeof unseen>>();
  /** Every listener that a statement added, for the calls that may run any of them. */
  private readonly added = new Map<Thing, Listener[]>();
  /** The list that a listener makes of a shorter one, so that equal lists are one list. */
  private readonly longer = new Map<List, Map<Listener, List>>();
  private readonly empty: List = [];

  constructor(private readonly machine: Machine) {}

  /** Whether an event can run something. */
  get isWaiting(): boolean {
    return this.added.size > 0;
  }

  /** The objects that have a listener. Each event gives its listener the one that it reaches. */
  get targets(): Iterable<Thing> {
    return this.added.keys();
  }

  /**
   * What an event may run that a call fires, as `click` and `abort` do. An object that only the
   * file has gets no event from a call of the platform that does not get the object.
   */
  heard(at: Node, given?: Value): readonly Callback[] {
    return [...this.added].flatMap(([target, listeners]) =>
      given && !given.includes(target) && this.isOwn(target)
        ? []
        : listeners.flatMap((listener) =>
            this.isGone(target, listener) ? [] : this.callbacksOf(target, listener, at),
          ),
    );
  }

  /** Whether the file made an object and gave it to nobody, so that nothing is around it. */
  private isOwn(target: Thing): boolean {
    return (
      target instanceof AbstractObject && isOne(target) && !this.machine.identity.isLost(target)
    );
  }

  /** The functions that an event runs for a listener, which can be an object with a method. */
  private callbacksOf(target: Thing, { callback }: Listener, at: Node): readonly Callback[] {
    const { model } = this.machine;
    return present(callback).flatMap((it) => {
      const isObject = it instanceof AbstractObject && !isVisibleFunction(it);
      const methods = isObject ? callbacksIn(it, model.get(it, "handleEvent", at)) : [];
      return methods.length ? methods : [{ self: target, callback: it }];
    });
  }

  setHandler(target: Thing, name: string, callback: Value): void {
    const type = [name.slice("on".length)];
    this.remove(target, (other) => other.isHandler && other.type[0] === type[0]);
    const options = { capture: [false], signal: undefinedValue, isOnce: false };
    if (present(callback).length)
      this.add(target, { type, callback, ...options, isCertain: true, isHandler: true });
  }

  add(target: Thing, given: Listener): void {
    this.machine.outside.renew();
    const known = entryOf(this.added, target, (): Listener[] => []);
    const listener = known.find((other) => isSameListener(other, given)) ?? given;
    if (listener === given) known.push(given);
    this.change(target, (list) => (list.includes(listener) ? list : this.append(list, listener)));
  }

  /** Removes the listeners of an object that match, wherever it may be known by another value. */
  removeFrom(target: Thing, matches: (listener: Listener) => boolean | undefined): void {
    for (const other of [...this.lists.keys()]) {
      if (other === target) this.remove(other, matches);
      else if (isSame([other], [target]) !== false)
        this.remove(other, (listener) => (matches(listener) === false ? false : undefined));
    }
  }

  /** Removes the listeners that match. One that may match may be gone after that. */
  private remove(target: Thing, matches: (listener: Listener) => boolean | undefined): void {
    this.change(target, (list) =>
      list
        .flatMap((listener) => {
          const isRemoved = matches(listener);
          if (isRemoved === false) return [listener];
          return isRemoved ? [] : [this.doubt(target, listener)];
        })
        .reduce(this.append, this.empty),
    );
  }

  removeFromAll(matches: (listener: Listener) => boolean | undefined): void {
    for (const target of this.lists.keys()) this.remove(target, matches);
  }

  /**
   * Runs each listener of an event before it returns. The event also goes to the objects around its
   * target, first and last, so that every listener of the type may run.
   */
  dispatch(target: Thing, dispatch: Dispatch): void {
    const { model } = this.machine;
    const isAround = ([other]: [Thing, unknown]) => other !== target && !this.isOwn(other);
    const others = this.isOwn(target) ? [] : [...this.added].filter(isAround);
    const passOthers = () => {
      for (const [other, listeners] of others)
        for (const listener of listeners) this.hear(other, listener, dispatch, false);
    };
    passOthers();
    model.each(this.listsOf(target), (list) => {
      const listeners = list === unseen ? (this.added.get(target) ?? []) : list;
      for (const listener of listeners) this.hear(target, listener, dispatch, list !== unseen);
    });
    passOthers();
  }

  /** Runs a listener if it is one for the event. An exception ends the listener alone. */
  private hear(
    target: Thing,
    listener: Listener,
    { at, event, type }: Dispatch,
    isTarget: boolean,
  ): void {
    const { calls, model, state } = this.machine;
    const isMatch = isEqual(listener.type, type);
    if (isMatch === false || this.isGone(target, listener)) return;
    const isCalled = isTarget && isMatch && listener.isCertain;
    model.each(isCalled ? [true] : [true, false], (isRun) => {
      if (!isRun) return;
      if (listener.isOnce !== false)
        this.remove(target, (other) => other === listener && listener.isOnce);
      const call = () => {
        model.each(this.callbacksOf(target, listener, at), ({ self, callback }) => {
          calls.call(callback, [self], argumentsOf(event), at);
        });
        return true;
      };
      state.attempt(call, () => true);
    });
  }

  /** Whether an earlier listener of the event removed this one. */
  private isGone(target: Thing, listener: Listener): boolean {
    return this.listsOf(target).every((list) => list !== unseen && !list.includes(listener));
  }

  private listsOf(target: Thing): readonly (List | typeof unseen)[] {
    return entryOf(this.lists, target, () => new Cell<List | typeof unseen>([this.empty])).holds;
  }

  private change(target: Thing, action: (list: List) => List): void {
    const lists = this.listsOf(target).map((list) => (list === unseen ? list : action(list)));
    const cell = this.lists.get(target);
    if (cell) this.machine.state.write(cell, [...new Set(lists)]);
  }

  private readonly append = (list: List, listener: Listener): List =>
    entryOf(
      entryOf(this.longer, list, () => new Map<Listener, List>()),
      listener,
      () => [...list, listener],
    );

  private doubt(target: Thing, listener: Listener): Listener {
    if (!listener.isCertain) return listener;
    const known = entryOf(this.added, target, (): Listener[] => []);
    const doubted = { ...listener, isCertain: false };
    const same = known.find((other) => isSameListener(other, doubted));
    if (!same) known.push(doubted);
    return same ?? doubted;
  }
}

/** Whether a member holds the handler of an event. */
export function isHandler(name: string): boolean {
  return /^on[a-z]/.test(name);
}

function isSameListener(a: Listener, b: Listener): boolean {
  return (
    a.isOnce === b.isOnce &&
    a.isCertain === b.isCertain &&
    a.isHandler === b.isHandler &&
    (["type", "callback", "capture", "signal"] as const).every(
      (field) =>
        a[field].length === b[field].length &&
        a[field].every((thing, index) => thing === b[field][index]),
    )
  );
}

/** Whether two values are one constant or one object. */
function isEqual(a: Value, b: Value): boolean | undefined {
  const [first] = a;
  const isSeveral = first === unseen || (first instanceof AbstractObject && first.isSeveral);
  if (a.length === 1 && b.length === 1 && first === b[0] && !isSeveral) return true;
  return unanimous(applyBinary("===", a, b), truthOf);
}

/** Reads the third argument of a call, which is an object or the `capture` flag alone. */
function readOptions({ model }: Machine, options: Value, at: Node): Options {
  const [given] = options;
  const flagOf = (value: Value) => applyUnary("!", applyUnary("!", value));
  if (options.length === 1 && given instanceof AbstractObject)
    return {
      capture: flagOf(model.get(given, "capture", at)),
      signal: model.get(given, "signal", at),
      isOnce: unanimous(model.get(given, "once", at), truthOf),
    };
  return options.includes(unseen)
    ? { capture: [unseen], signal: [unseen], isOnce: undefined }
    : { capture: flagOf(options), signal: undefinedValue, isOnce: false };
}

/** A call without an object, such as `addEventListener("load", run)`, is one on the global object. */
function receivers({ realm }: Machine, self: Value): Value {
  return self.map((thing) => thing ?? realm.globalObject);
}

const addEventListener: Operation = (machine, invocation) => {
  const { args, at, self } = invocation;
  const [type, callback, options] = [0, 1, 2].map((index) => argument(invocation, index, machine));
  const given = readOptions(machine, options, at);
  const isCertain = given.signal.every((thing) => thing === undefined);
  machine.model.each(receivers(machine, self), (target) =>
    machine.listeners.add(target, { type, callback, ...given, isCertain, isHandler: false }),
  );
  machine.state.noteRisk();
  machine.calls.handOver(args.values.flat(), at);
  return undefinedValue;
};

const removeEventListener: Operation = (machine, invocation) => {
  const [type, callback, options] = [0, 1, 2].map((index) => argument(invocation, index, machine));
  const { capture } = readOptions(machine, options, invocation.at);
  machine.model.each(receivers(machine, invocation.self), (target) =>
    machine.listeners.removeFrom(target, (listener) => {
      if (listener.isHandler) return false;
      const answers = [
        isEqual(listener.type, type),
        isEqual(listener.callback, callback),
        isEqual(listener.capture, capture),
      ];
      return answers.includes(false) ? false : answers.every((it) => it) || undefined;
    }),
  );
  return undefinedValue;
};

const dispatchEvent: Operation = (machine, invocation) => {
  const event = argument(invocation, 0, machine);
  const type = union(
    event.map((thing): Value => machine.classes.argumentsOf(thing)?.values[0] ?? [unseen]),
  );
  machine.model.each(receivers(machine, invocation.self), (target) =>
    machine.listeners.dispatch(target, { event, type, at: invocation.at }),
  );
  return [unseen];
};

const click: Operation = (machine, { at, self }) => {
  const dispatch = { event: [machine.heap.typed(at)], type: ["click"], at };
  machine.model.each(receivers(machine, self), (target) =>
    machine.listeners.dispatch(target, dispatch),
  );
  return undefinedValue;
};

/** Removes every listener that was added with the signal of the controller. */
const abort: Operation = (machine, { args, at, self }) => {
  const signal = machine.model.collect(self, (it) => machine.model.get(it, "signal", at));
  machine.listeners.removeFromAll((listener) =>
    listener.signal[0] === undefined ? false : isEqual(listener.signal, signal),
  );
  const values = [self, signal, ...args.values];
  return machine.calls.callPlatform({ ...args, values }, at, "web");
};

export const listenerBuiltins: Readonly<Record<string, Operation>> = {
  "AbortController.prototype.abort": abort,
  "EventTarget.prototype.addEventListener": addEventListener,
  "EventTarget.prototype.removeEventListener": removeEventListener,
  "EventTarget.prototype.dispatchEvent": dispatchEvent,
  "HTMLElement.prototype.click": click,
};
