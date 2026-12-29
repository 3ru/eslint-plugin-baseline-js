import type { MemberExpression, Node } from "estree";
import type ts from "typescript";
import { GLOBAL_OBJECT_NAMES } from "../../../util/ast";
import { entryOf } from "../memoize";
import { isHandler } from "./listeners";
import type { Machine } from "./machine";
import { AbstractObject, type Found, type PlatformMember, type Thing, type Value } from "./objects";
import { type Keys, keysIn, present, typedKeys } from "./operation";
import { union, unseen } from "./state";

/** Every member that running the file reads at one place. */
export interface Reads {
  /** Some read has no visible write behind it, so the declared type answers for it. */
  described: boolean;
  /** Some read finds a value that the program supplied, or a copy without the member. */
  program: boolean;
  /**
   * Some read reaches an object or a value of the platform. A global variable has its name here,
   * because only data tells which of them are the platform's.
   */
  readonly platform: Set<string | true>;
  /** Built-in globals that a visible write installed under another global name. */
  assignedGlobals?: Set<string>;
  /** Native methods reached at this site. A borrowed method can have a different signature. */
  methods?: Set<string>;
  /** Every visible version of the member has arguments bound in advance. */
  prependsArguments?: boolean;
  /** Some read reaches an object that nothing identifies. */
  unknown: boolean;
  readonly members: Set<PlatformMember>;
  /** The types of objects whose own member stayed in place when a copy or a write named it. */
  readonly kept: Set<ts.Type>;
  /** The types of the copied sources that supplied a value. */
  readonly suppliedBy: Set<ts.Type>;
}

/** Owns the record of what each place read. */
export class Members {
  private readonly reads = new Map<Node, Reads>();
  /** Code that did not run. The declared types answer for what it reads. */
  private readonly skipped = new Set<Node>();

  constructor(private readonly machine: Machine) {}

  /** What a place read, if it ran on an object. */
  readsAt(node: Node): Reads | undefined {
    if (this.isSkipped(node))
      Object.assign(this.recordAt(node), { described: true, unknown: true });
    const reads = this.reads.get(node);
    if (!reads) return;
    const { described, program, members, kept } = reads;
    return described || program || members.size || kept.size ? reads : undefined;
  }

  skip(code: Node): void {
    this.skipped.add(code);
  }

  private isSkipped(node: Node): boolean {
    for (let code: Node | undefined = node; code; code = (code as { parent?: Node }).parent)
      if (this.skipped.has(code)) return true;
    return false;
  }

  private recordAt(node: Node): Reads {
    return entryOf(this.reads, node, () => ({
      ...{ described: false, program: false, unknown: false },
      platform: new Set<string | true>(),
      ...{ members: new Set<PlatformMember>(), kept: new Set<ts.Type>() },
      suppliedBy: new Set<ts.Type>(),
    }));
  }

  /** Reads a member and records at `site` where each value comes from. */
  read(target: Value, key: string, site: Node, at = site, receiver?: Value): Value {
    const { heap, model } = this.machine;
    const record = this.recordAt(site);
    return model.collect(target, (thing) => {
      if (thing === unseen) {
        record.described = true;
        return [heap.typed(at)];
      }
      const onRead = (found: Found, value: Value) => this.noteRead(record, key, found, value);
      return model.get(thing, key, at, onRead, receiver);
    });
  }

  /** Reads a member whose name is not visible. The declared type describes one that no code shows. */
  readAny(target: Value, at: Node): Value {
    const { heap, model } = this.machine;
    const value = model.collect(target, (thing) => {
      const isVisible = thing instanceof AbstractObject && (!thing.origin.type || isListed(thing));
      return union([model.getAny(thing, at), isVisible ? [] : [heap.typed(at)]]);
    });
    return this.machine.identity.pick(value, at);
  }

  assign(target: Value, key: string, value: Value, site: Node): void {
    const { calls, identity, listeners, model, protocols, realm, sourceCode, tracked } =
      this.machine;
    const onFailure = sourceCode.getScope(site).isStrict ? "throw" : "ignore";
    model.each(present(target), (thing) => {
      const runsPlatform = model.set(thing, key, value, site, onFailure);
      // A setter of the platform can convert the value, or keep it as the handler of an event.
      if (thing instanceof AbstractObject && thing.origin.type && !isListed(thing)) {
        calls.mayRun(protocols.runsOf(value, site));
        if (isHandler(key)) listeners.setHandler(thing, key, value);
      }
      const record = this.recordAt(site);
      if (runsPlatform) {
        record.described = true;
        this.noteHolder(record, thing);
      } else record.program = true;
      // The key can name a setter that no question is about, such as `outerHTML`.
      const isPlatform = thing instanceof AbstractObject && realm.isPlatformObject(thing);
      if (runsPlatform || (isPlatform && !tracked.has(key))) identity.platformRuns++;
    });
  }

  /** The keys that a member, a property or a class member names. */
  keysOf(node: { computed?: boolean; key?: Node; property?: Node }): Keys {
    const key = node.key ?? node.property;
    if (!key) return [];
    if (key.type === "PrivateIdentifier") return [`#${key.name}`];
    if (!node.computed && key.type === "Identifier") return [key.name];
    const { expressions, protocols } = this.machine;
    const value = expressions.evaluate(key);
    const keys = keysIn(value);
    if (keys !== "any") return keys;
    const converted = keysIn(protocols.toPrimitive(value, "string", key));
    if (converted !== "any") return converted;
    return typedKeys(this.machine.index, this.machine.types, key, value);
  }

  /** Reads a member expression. `self` is what a call of the member gets as `this`. */
  evaluate(node: MemberExpression): { readonly self: Value; readonly value: Value } {
    const { expressions, frames, outside, realm, state } = this.machine;
    const { current } = frames;
    const isSuper = node.object.type === "Super";
    const self = isSuper
      ? current.self
      : expressions.passLink(node, expressions.evaluate(node.object));
    const parents: Value = current.home ? realm.prototypesOf(current.home) : [unseen];
    const keys = this.keysOf(node);
    if (!self.every(realm.isPresent)) state.noteRisk();
    if (keys === "any") {
      // The member can have an accessor that no name shows.
      outside.run();
      return { self, value: this.readAny(self, node) };
    }
    const values = keys.map((key) => this.read(isSuper ? parents : self, key, node, node, self));
    return { self, value: union(values) };
  }

  // What a read finds

  private noteRead(record: Reads, key: string, found: Found, value: Value): void {
    for (const item of value) {
      if (!(item instanceof AbstractObject)) continue;
      const { member, builtin, path, binding } = item.origin;
      if (member?.prop === key)
        record.prependsArguments = (record.prependsArguments ?? true) && !!binding?.prepends;
      const method = binding?.target ?? builtin ?? path;
      if (method?.endsWith(`.prototype.${key}`)) {
        record.methods ??= new Set();
        record.methods.add(method);
      }
    }
    if (found === "skipped") record.program = true;
    else if (found === "absent") record.described = true;
    else if ("property" in found) {
      for (const item of value) this.noteValue(record, key, item, found.holder);
    } else {
      const { describedBy, isKept } = found;
      const type = isKept && describedBy.origin.type?.();
      if (type) record.kept.add(type);
      else record.described = true;
      this.noteHolder(record, describedBy);
      // A proxy can forward a read. The trap must return the target's original member
      // at this key, even if it also reads other keys or objects.
      const [result] = value;
      if (describedBy.origin.trap && value.length === 1 && result instanceof AbstractObject) {
        for (const target of describedBy.oneOf?.holds ?? []) {
          if (target instanceof AbstractObject && target.described.get(key)?.member === result)
            this.noteHolder(record, target);
        }
      }
    }
  }

  /** Notes whose object it is that has the member of a declared type. */
  private noteHolder(record: Reads, holder: Thing): void {
    const isObject = holder instanceof AbstractObject;
    if (isObject && this.machine.realm.isPlatformObject(holder)) {
      const { member } = holder.origin;
      record.platform.add(member?.isGlobal ? member.prop : true);
    } else record.unknown ||= !(isObject && holder.knownBy === "place");
  }

  /** A value is the platform's member if the platform has it under the same name, wherever it was. */
  private noteValue(record: Reads, key: string, value: Thing, holder: AbstractObject): void {
    const { identity, realm } = this.machine;
    const { member, suppliedBy } = value instanceof AbstractObject ? value.origin : {};
    // A restored Symbol.match counts only for a read through Symbol.
    if (
      value instanceof AbstractObject &&
      value.knownBy !== "place" &&
      value.origin.key === `@@${key}`
    )
      record.platform.add("Symbol");
    // A global variable can share its name with a member of another object.
    const isMember =
      value === realm.globalObject
        ? GLOBAL_OBJECT_NAMES.has(key)
        : member?.prop === key && (!member.isGlobal || holder === realm.globalObject);
    if (isMember && member?.type) record.members.add(member);
    else if (isMember || identity.mayBeMember(value, key)) record.described = true;
    if (record.described || record.members.size) record.platform.add(true);
    if (isMember) return;
    // An equivalent built-in can keep its signature through a receiver-only bind.
    if (
      holder === realm.globalObject &&
      member?.isGlobal &&
      value instanceof AbstractObject &&
      (value.origin.builtin === member.prop ||
        (!value.origin.binding?.prepends && value.origin.binding?.target === member.prop))
    ) {
      record.assignedGlobals ??= new Set();
      record.assignedGlobals.add(member.prop);
    }
    record.program = true;
    if (suppliedBy) record.suppliedBy.add(suppliedBy);
  }
}

/** Whether visible code put every item into a collection. */
function isListed({ elements }: AbstractObject): boolean {
  return !elements.holds.includes(unseen);
}
