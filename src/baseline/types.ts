// Shared types for Baseline feature data and descriptor DSL.

export type WebFeaturesBaseline = "high" | "low" | false;

export interface BaselineStatus {
  baseline?: WebFeaturesBaseline;
  baseline_low_date?: string;
  baseline_high_date?: string;
  support?: Record<string, string>;
}

export type CompatStatus = Pick<
  BaselineStatus,
  "baseline" | "baseline_low_date" | "baseline_high_date"
>;

export type CompatStatusOverrides = Readonly<
  Record<string, Readonly<Record<string, CompatStatus>>>
>;

export interface MinFeatureRecord {
  id: string;
  name?: string;
  group?: string;
  status?: BaselineStatus;
  discouraged?: unknown;
}

export type FeatureMap = Readonly<Record<string, MinFeatureRecord>>;

// Descriptor DSL — data-driven detection patterns
export type DescriptorKind =
  | "newIdent"
  | "newMember"
  | "callStatic"
  | "callGlobal"
  | "staticMember"
  | "member"
  | "instanceMember"
  | "awaitedMember"
  | "callMemberWithArgs"
  | "newWithOptions"
  | "event";

export interface BaseDescriptor {
  featureId: string; // web-features ID (e.g. 'abortsignal-any')
  kind: DescriptorKind;
  compatKey?: string;
}

export interface NewIdentDescriptor extends BaseDescriptor {
  kind: "newIdent";
  name: string; // e.g. 'PaymentRequest'
  withoutArguments?: true; // e.g. `new Uint8Array()`
  /** A non-registered symbol, directly or in the constructor's iterable. */
  weakSymbol?: "target" | "entries" | "values";
}

export interface NewMemberDescriptor extends BaseDescriptor {
  kind: "newMember";
  base: string; // e.g. 'Intl'
  prop: string; // e.g. 'Segmenter'
}

export interface CallStaticDescriptor extends BaseDescriptor, PropertyTraits {
  kind: "callStatic";
  base: string; // e.g. 'AbortSignal', or 'Intl.Segmenter' in a namespace
  prop: string; // e.g. 'any'
}

export interface CallGlobalDescriptor extends BaseDescriptor {
  kind: "callGlobal";
  name: string; // e.g. 'structuredClone', 'queueMicrotask'
  objectArg?: ObjectArg; // e.g. the RequestInit argument of fetch()
}

/**
 * What an assignment does to a member. The platform takes the value, a browser that has the
 * read-only member refuses it, or it gives the object a member of its own.
 */
export type WriteEffect = "sets" | "keeps" | "replaces";

/** What the specification lets a program do to a member. */
export interface PropertyTraits {
  /** The effects that leave the platform's member in place. Without one the program replaces it. */
  write?: Exclude<WriteEffect, "replaces">;
  /** No program can delete or redefine the member on the object that has it. */
  fixed?: true;
}

export interface StaticMemberDescriptor extends BaseDescriptor, PropertyTraits {
  kind: "staticMember";
  base: string; // e.g. 'Number'
  prop: string; // e.g. 'EPSILON'
}

/** What Web IDL says about a member of an interface. */
interface MemberTraits extends PropertyTraits {
  /** Objects have the member themselves instead of inheriting it. */
  ownProperty?: true;
}

export interface MemberDescriptor extends BaseDescriptor, MemberTraits {
  kind: "member";
  base: string; // e.g. 'navigator'
  prop: string; // e.g. 'userActivation'
}

export type Descriptor =
  | NewIdentDescriptor
  | NewMemberDescriptor
  | CallStaticDescriptor
  | CallGlobalDescriptor
  | StaticMemberDescriptor
  | MemberDescriptor
  | InstanceMemberDescriptor
  | AwaitedMemberDescriptor
  | CallMemberWithArgsDescriptor
  | NewWithOptionsDescriptor
  | EventDescriptor;

/** A use that counts only on an instance of one interface. */
export interface ReceiverDescriptor extends BaseDescriptor {
  iface: string; // interface of the receiver, e.g. 'Element', 'Response'
  /**
   * The globals that hold such an instance, without the global object in front, e.g. 'document.body'.
   * Every other receiver needs types. 'self' stands for the running scope, which can be a window or
   * any kind of worker. It is listed only when no other kind of scope has the same member or hears
   * the same event.
   */
  globals?: [string, ...string[]];
}

export interface InstanceMemberDescriptor extends ReceiverDescriptor, MemberTraits {
  kind: "instanceMember";
  prop: string; // property/method name, e.g. 'animate', 'arrayBuffer'
}

/** A member that objects of an interface have. A global object has the members of its interface. */
export type TypedDescriptor = InstanceMemberDescriptor | MemberDescriptor;

/** A property of the result of awaiting a method on one of the listed globals. */
export interface AwaitedMemberDescriptor extends ReceiverDescriptor {
  kind: "awaitedMember";
  globals: [string, ...string[]];
  method: string;
  prop: string;
  typedOnly: true;
}

export interface CallMemberWithArgsDescriptor extends ReceiverDescriptor {
  kind: "callMemberWithArgs";
  prop: string; // method name on the receiver, e.g. 'getContext', 'includes'
  /** Any of these arguments holds a non-registered symbol weakly. */
  weakSymbolArgs?: number[];
  stringArg?: { index: number; values: string[] };
  objectArg?: ObjectArg;
  /** Only a call that uses the result as a promise, such as scrollTo().then(done). */
  promiseResult?: true;
  /** Also prove the property that supplied the receiver, such as GPUAdapter.features. */
  viaMember?: { prop: string; ifaces: [string, ...string[]] };
  viaCall?: { prop: string }; // receiver is a call result like obj.getSupportedExtensions()
}

export interface NewWithOptionsDescriptor extends BaseDescriptor {
  kind: "newWithOptions";
  name: string; // e.g. 'Worker', or 'Intl.NumberFormat' in a namespace
  objectArg: ObjectArg;
  typedOnly?: true; // report only when types are on
}

/** A listener for one event. The `on<type>` attribute is an instance member. */
export interface EventDescriptor extends ReceiverDescriptor {
  kind: "event";
  type: string; // e.g. 'scrollend'
}

export interface ObjectArg {
  index: number;
  /** A literal member of a sequence, such as a report type in ReportingObserverOptions. */
  arrayIncludes?: { key: string; value: string };
  clipboardType?: "image/svg+xml" | "web"; // MIME type or custom format in a ClipboardItem record
  hasKeys?: string[]; // with any value but `undefined`
  knownDefinedKeys?: string[];
  nameKeys?: string[]; // keys whose value is a literal, non-empty string
  keyValues?: Array<{ key: string; values?: string[] }>; // without `values`, any value
}

/** A classifier pattern before its upstream owner and key are attached. */
export type DescriptorPattern<T = Descriptor> = T extends Descriptor
  ? Omit<T, "featureId" | "compatKey">
  : never;

/** Generated patterns must retain the exact compatibility key they detect. */
export type GeneratedDescriptor = Descriptor & { compatKey: string };
