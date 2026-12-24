import type { Node } from "estree";
import type { Machine } from "./machine";
import {
  AbstractObject,
  type Identities,
  type List,
  type Origin,
  type Thing,
  type Value,
} from "./objects";
import { Cell, union, unseen } from "./state";

/** Owns what is known about which object a value is. */
export class Identity implements Identities {
  /** The objects that went where no visible code can follow them. This only grows. */
  private readonly lost = new Set<AbstractObject>();
  /** The names of the platform's members among them. */
  private readonly lostMembers = new Set<string>();

  /** How often code of the platform ran, which can give an attribute another object. */
  platformRuns = 0;

  constructor(private readonly machine: Machine) {}

  /** Notes that a value went where no visible code can follow it, with everything in it. */
  lose(value: Value): void {
    const pending = value.flatMap(alternativesOf);
    for (let object = pending.pop(); object; object = pending.pop()) {
      if (this.lost.has(object)) continue;
      this.lost.add(object);
      if (object.origin.member) this.lostMembers.add(object.origin.member.prop);
      const cells = [object.elements, ...object.properties.values()];
      for (const { holds } of cells) pending.push(...holds.flatMap(objectsIn));
      pending.push(...this.machine.jobs.resultOf(object).flatMap(alternativesOf));
    }
  }

  isLost(thing: Thing): boolean {
    return thing instanceof AbstractObject && this.lost.has(thing);
  }

  /** Whether a value that nothing identifies can be the platform's member of the name. */
  mayBeMember(value: Thing, name: string): boolean {
    this.collectLost();
    if (!(value instanceof AbstractObject)) return value === unseen;
    return value.knownBy === "nothing" || (!isIdentified(value) && this.lostMembers.has(name));
  }

  private collectLost(): void {
    const { lost } = this.machine.state;
    for (const held of lost) this.lose(objectsIn(held));
    lost.clear();
  }

  /** The things that a value can be, with the objects of a reference instead of the reference. */
  choices(value: Value): Value {
    return union(
      value.map((it) =>
        it instanceof AbstractObject && it.oneOf ? this.choices(it.oneOf.holds) : [it],
      ),
    );
  }

  /**
   * The other objects that can be the same one as a value and have what a write changes. A reference
   * is one of its objects. A value that nothing identifies is one of those that went out of view, or
   * that an event reaches.
   */
  mayBe(target: Thing, has: (object: AbstractObject) => boolean): readonly AbstractObject[] {
    const { heap, listeners } = this.machine;
    if (target instanceof AbstractObject && target.knownBy === "nothing") heap.forget("now");
    this.collectLost();
    const isKnown = target instanceof AbstractObject && isIdentified(target);
    const reached = [...listeners.targets].filter((it) => it instanceof AbstractObject);
    const candidates = new Set(
      isKnown ? alternativesOf(target) : [...this.lost, ...reached].filter(has),
    );
    if (!isKnown || [...candidates].some((object) => this.lost.has(object)))
      for (const object of heap.unidentified()) if (has(object)) candidates.add(object);
    for (const { references } of [...candidates])
      for (const reference of references) if (has(reference)) candidates.add(reference);
    candidates.delete(target as AbstractObject);
    return [...candidates].filter(({ exists }) => exists.holds.length > 0);
  }

  /**
   * A reference to one of the objects that a place gives. What the program writes through it changes
   * that object for certain, and each of the others only possibly.
   */
  pick(value: Value, at: Node): Value {
    const objects = value.filter(isChoice);
    if (objects.length < 2 && !objects.some(({ isSeveral }) => isSeveral)) return value;
    const { heap, state, types } = this.machine;
    const reference = heap.make(at, { type: () => types.typeAt(at) }, "reference");
    reference.oneOf ??= new Cell<Thing>([], reference.exists);
    state.write(reference.oneOf, objects);
    this.refer(reference);
    return [...value.filter((thing) => !isChoice(thing)), reference];
  }

  /**
   * What stands for objects of a place that runs again. Each run can give the object of an earlier
   * one or a new one, so only the type tells what they are.
   */
  obscure(value: Value, at: Node, type: Origin["type"]): Value {
    const objects = value.filter(isChoice);
    if (!objects.length) return value;
    this.lose(objects);
    const others = value.filter((thing) => !isChoice(thing));
    return [...others, this.machine.heap.make(at, { type }, "obscure", "type")];
  }

  /** Lets the objects that a reference can be know of it. */
  refer(reference: AbstractObject): void {
    for (const object of alternativesOf(reference))
      if (object !== reference) object.references.add(reference);
  }
}

/** Whether two values are the same one, if that is known. */
export function isSame(left: Value, right: Value): boolean | undefined {
  const [[a], [b]] = [left, right];
  if (left.length !== 1 || right.length !== 1 || typeof a === "symbol" || typeof b === "symbol")
    return;
  const objects = [a, b].filter((it) => it instanceof AbstractObject);
  return objects.every(isOne) ? a === b : undefined;
}

/** Whether an object is one that the file made. */
export function isOne({ knownBy, isSeveral, oneOf }: AbstractObject): boolean {
  return knownBy === "place" && !isSeveral && !oneOf;
}

/** Whether visible code shows which object it is, although it may be one of several. */
export function isIdentified({ knownBy }: AbstractObject): boolean {
  return knownBy === "place" || knownBy === "name";
}

/** Whether it matters which one of several values it is. A call runs each of several functions. */
function isChoice(thing: Thing): thing is AbstractObject {
  return thing instanceof AbstractObject && !thing.origin.invoke && !thing.origin.isMethod;
}

/** An object, or a reference with all that it can be. */
function alternativesOf(thing: Thing): readonly AbstractObject[] {
  if (!(thing instanceof AbstractObject)) return [];
  return [thing, ...(thing.oneOf?.holds.flatMap(alternativesOf) ?? [])];
}

/** The objects in something that a location held. */
function objectsIn(held: unknown): readonly AbstractObject[] {
  if (held instanceof AbstractObject) return [held];
  if (typeof held !== "object" || held === null) return [];
  const parts = "items" in held ? (held as List).items.flat() : Object.values(held);
  return parts.flatMap(objectsIn);
}
