import type { Node } from "estree";
import type ts from "typescript";
import type { InstanceMemberDescriptor } from "../../../baseline/types";
import type { Cell, State, unseen } from "./state";

type Primitive = string | number | bigint | boolean | null | undefined;

/** One thing an expression can evaluate to. `unseen` is a value that no visible code made. */
export type Thing = AbstractObject | Primitive | typeof unseen;
export type Value = readonly Thing[];

export interface Property {
  readonly value?: Thing;
  readonly get?: Thing;
  readonly set?: Thing;
  readonly enumerable: boolean;
  readonly writable: boolean;
  readonly configurable: boolean;
}

/** `absent`: no own property. `leftBehind`: a copy skipped the member because its source inherits it. */
export type Slot = Property | "absent" | "leftBehind" | typeof unseen;

/** A platform member as a value, so that `bind`, copies and accessors can carry it. */
export interface PlatformMember {
  readonly key: string;
  readonly descriptors: readonly InstanceMemberDescriptor[];
}

/** An object named by where the program makes it, or by the declared type when that is not visible. */
export interface AbstractObject {
  readonly exists: Cell<true>;
  readonly properties: Map<string, Cell<Slot>>;
  /** Present once visible code decides it. Otherwise the declared type names the prototypes. */
  prototype?: Cell<Thing>;
  readonly type?: () => ts.Type | undefined;
  readonly member?: PlatformMember;
}

/** What reading a key found, with `declared` when no visible write decides it. */
export type Found =
  | { readonly holder: AbstractObject; readonly property: Property }
  | "absent"
  | "leftBehind"
  | "declared";

/** The ordinary object operations of ECMAScript, applied to every thing a location may hold. */
export interface ObjectModel {
  find(object: AbstractObject, key: string): readonly Found[];
  get(target: Value, key: string, at: Node): Value;
  set(target: Value, key: string, value: Value, at: Node): void;
  define(target: Value, key: string, descriptor: Value): void;
  remove(target: Value, key: string): void;
  /** `Object.assign` writes through setters. Object spread creates own properties. */
  copy(target: AbstractObject, source: Value, how: "assign" | "spread"): void;
}

export function createObjectModel(
  _state: State,
  _host: {
    call(callee: Thing, self: Value, args: readonly Value[], at: Node): Value;
    /** The member that the declared type of an object gives. */
    declared(object: AbstractObject, key: string, at: Node): Value;
    prototypeOf(object: AbstractObject): Value;
  },
): ObjectModel {
  throw new Error("not implemented");
}
