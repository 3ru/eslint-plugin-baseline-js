import type { MemberExpression, Node } from "estree";
import type ts from "typescript";
import { entryOf } from "../memoize";
import type { Machine } from "./machine";
import {
  AbstractObject,
  type Found,
  type Origin,
  type PlatformMember,
  type Thing,
  type Value,
} from "./objects";
import { keysIn } from "./operation";
import { union, unseen } from "./state";

/** Every member that running the file reads at one place. */
export interface Reads {
  /** Some read has no visible write behind it, so the declared type answers for it. */
  described: boolean;
  /** Some read finds a value that the program supplied, or a copy without the member. */
  program: boolean;
  readonly members: Set<PlatformMember>;
  /** The types of objects whose own member stayed in place when a copy or a write named it. */
  readonly kept: Set<ts.Type>;
  /** The types of the copied sources that supplied a value. */
  readonly suppliedBy: Set<ts.Type>;
}

/** What a stretch of code read. */
export interface Trace {
  readonly reads: Map<Node, Reads>;
  /** Code that did not run. The declared types answer for what it reads. */
  readonly skipped: Set<Node>;
}

/** Owns the record of what each place read. */
export class Members {
  private trace: Trace = { reads: new Map(), skipped: new Set() };

  constructor(private readonly machine: Machine) {}

  /** What a place read, if it ran on an object. */
  readsAt(node: Node): Reads | undefined {
    if (this.isSkipped(node)) this.recordAt(node).described = true;
    const reads = this.trace.reads.get(node);
    if (!reads) return;
    const { described, program, members, kept } = reads;
    return described || program || members.size || kept.size ? reads : undefined;
  }

  skip(code: Node): void {
    this.trace.skipped.add(code);
  }

  private isSkipped(node: Node): boolean {
    for (let code: Node | undefined = node; code; code = (code as { parent?: Node }).parent)
      if (this.trace.skipped.has(code)) return true;
    return false;
  }

  /** Runs code and keeps what it reads out of the record. */
  apart(action: () => void): Trace {
    const { trace } = this;
    this.trace = { reads: new Map(), skipped: new Set() };
    action();
    const found = this.trace;
    this.trace = trace;
    return found;
  }

  include({ reads, skipped }: Trace): void {
    for (const code of skipped) this.skip(code);
    for (const [node, read] of reads) {
      const record = this.recordAt(node);
      record.described ||= read.described;
      record.program ||= read.program;
      for (const member of read.members) record.members.add(member);
      for (const type of read.kept) record.kept.add(type);
      for (const type of read.suppliedBy) record.suppliedBy.add(type);
    }
  }

  private recordAt(node: Node): Reads {
    return entryOf(this.trace.reads, node, () => ({
      ...{ described: false, program: false },
      ...{ members: new Set<PlatformMember>(), kept: new Set<ts.Type>() },
      suppliedBy: new Set<ts.Type>(),
    }));
  }

  /** Reads a member and records at `site` where each value comes from. */
  read(target: Value, key: string, site: Node, at = site, receiver?: Value): Value {
    const { heap, model, region } = this.machine;
    const record = this.recordAt(site);
    const value = model.collect(target, (thing) => {
      if (thing === unseen) {
        record.described = true;
        return [heap.typed(at)];
      }
      const onRead = (found: Found, value: Value) => noteRead(record, key, found, value);
      return model.get(thing, key, at, onRead, receiver);
    });
    return region.isOpen(key) ? union([value, [unseen]]) : value;
  }

  assign(target: Value, key: string, value: Value, site: Node): void {
    const { heap, model } = this.machine;
    model.each(target, (thing) => {
      if (key === "length" && thing instanceof AbstractObject)
        heap.setElements(thing, value.length === 1 && value[0] === 0 ? [] : undefined);
      const runsPlatform = model.set(thing, key, value, site);
      this.recordAt(site)[runsPlatform ? "described" : "program"] = true;
    });
  }

  /** The keys that a member, a property or a class member names. None if they are not visible. */
  keysOf(node: { computed?: boolean; key?: Node; property?: Node }): readonly string[] {
    const key = node.key ?? node.property;
    if (!key) return [];
    if (key.type === "PrivateIdentifier") return [`#${key.name}`];
    if (!node.computed && key.type === "Identifier") return [key.name];
    return keysIn(this.machine.expressions.evaluate(key));
  }

  /** Reads a member expression. `self` is what a call of the member gets as `this`. */
  evaluate(node: MemberExpression): { readonly self: Value; readonly value: Value } {
    const { expressions, frames, heap, realm } = this.machine;
    const { current } = frames;
    const isSuper = node.object.type === "Super";
    const self = isSuper ? current.self : expressions.evaluate(node.object);
    const parents: Value = current.home ? realm.prototypesOf(current.home) : [unseen];
    const keys = this.keysOf(node);
    const values = keys.map((key) => this.read(isSuper ? parents : self, key, node, node, self));
    return { self, value: keys.length ? union(values) : [heap.typed(node)] };
  }
}

function noteRead(record: Reads, key: string, found: Found, value: Value): void {
  if (found === "skipped") record.program = true;
  else if (found === "absent") record.described = true;
  else if ("property" in found) {
    for (const item of value)
      if (isAtHome(item, found.holder, key)) record.described = true;
      else noteValue(record, key, item);
  } else {
    const type = found.isKept && found.describedBy.origin.type?.();
    if (type) record.kept.add(type);
    else record.described = true;
  }
}

function noteValue(record: Reads, key: string, value: Thing): void {
  const { member, suppliedBy } = value instanceof AbstractObject ? value.origin : ({} as Origin);
  if (member?.prop === key) record.members.add(member);
  else record.program = true;
  if (suppliedBy) record.suppliedBy.add(suppliedBy);
}

/** Whether a built-in object holds the value that it has from the start. */
function isAtHome(value: Thing, holder: AbstractObject, key: string): boolean {
  if (!(value instanceof AbstractObject)) return false;
  const { home } = value.origin;
  return home?.holder === holder && home.key === key;
}
