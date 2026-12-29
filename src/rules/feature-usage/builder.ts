import type { Rule } from "eslint";
import type {
  CallExpression,
  Class,
  Expression,
  MemberExpression,
  NewExpression,
  Node,
  Property,
} from "estree";
import { getKeyStatus } from "../../baseline/resolve";
import type {
  AwaitedMemberDescriptor,
  CallGlobalDescriptor,
  CallMemberWithArgsDescriptor,
  CallStaticDescriptor,
  Descriptor,
  EventDescriptor,
  InstanceMemberDescriptor,
  MemberDescriptor,
  NewIdentDescriptor,
  NewMemberDescriptor,
  NewWithOptionsDescriptor,
  StaticMemberDescriptor,
  TypedDescriptor,
} from "../../baseline/types";
import {
  getGlobalPath,
  getStaticMemberName,
  getStaticPropertyName,
  getValueSource,
  isGlobalBaseNotShadowed,
  isMemberUse,
  isSpelledOut,
  mayReadGlobal,
  unwrap,
} from "../../util/ast";
import type { TypedParserServices } from "../../util/typed-parser-services";
import { isOwnHandler, matchEventListener } from "./detectors/events";
import { createOwnEvents } from "./detectors/own-events";
import { createOwnMembers } from "./detectors/own-members";
import { createOwnNames } from "./detectors/own-names";
import {
  matchConstructorOptions,
  matchesCallOptions,
  matchMethodCall,
} from "./detectors/safe-args";
import {
  type DescriptorMatch,
  ERROR_CAUSE_CONSTRUCTORS,
  errorsWithSameOptions,
  getPatternSource,
  type Match,
  matchGlobalReference,
  matchPatternProperty,
  nameOf,
  receiverOf,
  superclassOf,
} from "./detectors/safe-core";
import { hasWeakSymbol, matchWeakMethod } from "./detectors/weak-symbols";
import { canNameMember } from "./member-keys";
import { once } from "./memoize";
import { createPlatformReceivers } from "./platform-receivers";
import { type Child, wrapped } from "./source-index";
import {
  createMemberResolver,
  type MemberResolver,
  type MemberSite,
  siteOf,
} from "./typed-members";

type CallDescriptor =
  | CallGlobalDescriptor
  | CallStaticDescriptor
  | CallMemberWithArgsDescriptor
  | ConstructionDescriptor;
type ConstructionDescriptor = NewIdentDescriptor | NewMemberDescriptor | NewWithOptionsDescriptor;
type GlobalMemberDescriptor =
  | MemberDescriptor
  | AwaitedMemberDescriptor
  | StaticMemberDescriptor
  | CallStaticDescriptor
  | InstanceMemberDescriptor;

/**
 * The objects of ECMAScript that are the only ones of their kind. No descriptor names an instance.
 * https://tc39.es/ecma262/#sec-other-properties-of-the-global-object
 * https://tc39.es/ecma402/#intl-object
 */
const NAMESPACES: ReadonlySet<string> = new Set(["Atomics", "Intl", "JSON", "Math", "Reflect"]);

/** Constructor checks that also apply to ordinary calls. */
const CALLABLE_CONSTRUCTORS: ReadonlySet<string> = new Set([
  // https://tc39.es/ecma262/#sec-error-objects
  ...ERROR_CAUSE_CONSTRUCTORS,
  "SuppressedError",
  // https://tc39.es/ecma402/#sec-api-conventions
  "Intl.Collator",
  "Intl.DateTimeFormat",
  "Intl.NumberFormat",
]);

export interface DescriptorIndex {
  readonly calls: ReadonlyMap<string, readonly CallDescriptor[]>;
  readonly constructions: ReadonlyMap<string, readonly ConstructionDescriptor[]>;
  readonly members: ReadonlyMap<string, readonly GlobalMemberDescriptor[]>;
  readonly events: ReadonlyMap<string, readonly EventDescriptor[]>;
  /** Descriptors whose detector allows type information, including for argument positions. */
  readonly typed: ReadonlySet<Descriptor>;
  /** The members to look up by the type of their receiver. */
  readonly typedNames: ReadonlySet<string>;
  /** The names of all members whose receiver decides, with those that need an argument too. */
  readonly receiverNames: ReadonlySet<string>;
}

function add<T>(buckets: Map<string, T[]>, name: string, descriptor: T) {
  const bucket = buckets.get(name);
  if (bucket) bucket.push(descriptor);
  else buckets.set(name, [descriptor]);
}

export function indexDescriptors(
  descriptors: readonly Descriptor[],
  usesTypes: (descriptor: Descriptor) => boolean,
  prototypeNames?: Iterable<string>,
): DescriptorIndex {
  const calls = new Map<string, CallDescriptor[]>();
  const constructions = new Map<string, ConstructionDescriptor[]>();
  const members = new Map<string, GlobalMemberDescriptor[]>();
  const events = new Map<string, EventDescriptor[]>();
  const typed = new Set<Descriptor>();
  const typedNames = new Set<string>();
  const receiverNames = new Set(prototypeNames);

  function addTyped(descriptor: TypedDescriptor) {
    receiverNames.add(descriptor.prop);
    if (typed.has(descriptor)) typedNames.add(descriptor.prop);
  }

  for (const descriptor of descriptors) {
    if (usesTypes(descriptor)) typed.add(descriptor);
    switch (descriptor.kind) {
      case "callGlobal":
        add(calls, descriptor.name, descriptor);
        break;
      case "callMemberWithArgs":
        add(calls, descriptor.prop, descriptor);
        receiverNames.add(descriptor.viaCall?.prop ?? descriptor.prop);
        if (descriptor.viaMember) receiverNames.add(descriptor.viaMember.prop);
        break;
      case "newIdent":
      case "newWithOptions": {
        const name = descriptor.name.slice(descriptor.name.lastIndexOf(".") + 1);
        // The argument can have a newer date than the constructor at the same place.
        if (descriptor.kind === "newIdent" && descriptor.weakSymbol)
          constructions.set(name, [descriptor, ...(constructions.get(name) ?? [])]);
        else add(constructions, name, descriptor);
        if (CALLABLE_CONSTRUCTORS.has(descriptor.name)) add(calls, name, descriptor);
        break;
      }
      case "newMember":
        add(constructions, descriptor.prop, descriptor);
        if (CALLABLE_CONSTRUCTORS.has(nameOf(descriptor))) add(calls, descriptor.prop, descriptor);
        break;
      case "callStatic":
        add(members, descriptor.prop, descriptor);
        add(calls, descriptor.prop, descriptor);
        break;
      case "staticMember":
        add(members, descriptor.prop, descriptor);
        break;
      case "awaitedMember":
        add(members, descriptor.prop, descriptor);
        receiverNames.add(descriptor.method);
        receiverNames.add(descriptor.prop);
        break;
      case "member":
        add(members, descriptor.prop, descriptor);
        addTyped(descriptor);
        break;
      case "event":
        add(events, descriptor.type, descriptor);
        receiverNames.add("addEventListener");
        break;
      case "instanceMember":
        addTyped(descriptor);
        if (descriptor.globals) add(members, descriptor.prop, descriptor);
        break;
      default:
        throw new Error(`Unsupported descriptor: ${JSON.stringify(descriptor satisfies never)}`);
    }
  }
  return { calls, constructions, members, events, typed, typedNames, receiverNames };
}

export interface BuildOptions {
  descriptors: DescriptorIndex;
  onMatch: (match: {
    readonly node: Node;
    readonly reference: Node;
    readonly descriptor: Descriptor;
    /** Whether the key can also name other members than the one of the descriptor. */
    readonly isOneOfSeveral?: boolean;
    /** Whether the use reaches the global through a `const`. */
    readonly isAlias: boolean;
    /** Whether an ordinary call supplied the constructor options. */
    readonly calledWithoutNew: boolean;
  }) => void;
  typed?: {
    readonly webApis: boolean;
    readonly jsBuiltins: boolean;
    readonly services: TypedParserServices;
    readonly resolver: MemberResolver;
  };
}

export function buildListeners(context: Rule.RuleContext, opt: BuildOptions): Rule.RuleListener {
  const { sourceCode } = context;
  const { calls, constructions, members, events, typedNames } = opt.descriptors;
  if (!calls.size && !constructions.size && !members.size && !events.size && !typedNames.size)
    return {};
  const resolver =
    opt.typed?.resolver ?? createMemberResolver(sourceCode, undefined, opt.descriptors);
  const webServices = opt.typed?.webApis ? opt.typed.services : undefined;
  const receivers = createPlatformReceivers(sourceCode, resolver, webServices);
  const names = createOwnNames(resolver.index);
  const ownEvents = createOwnEvents(resolver.index, names, resolver);
  const ownMembers = createOwnMembers(resolver.index, names, resolver);
  // Only a path to the global Symbol can prove the argument is not registered.
  const mayReadSymbol = once(() => mayReadGlobal(sourceCode, "Symbol"));

  /** The last name of the member or the global that a callee stands for, also through a `const`. */
  function calleeName(callee: Node): string | null {
    const node = unwrap(callee);
    if (node.type !== "Identifier") return getStaticMemberName(node, sourceCode);
    const names = getGlobalPath(node, sourceCode)?.names;
    return names ? names[names.length - 1] : null;
  }

  function matchCall(node: CallExpression, descriptor: CallDescriptor) {
    switch (descriptor.kind) {
      case "callGlobal":
        if (!matchesCallOptions(sourceCode, node, descriptor.objectArg)) return;
        return matchGlobalReference(sourceCode, node.callee, descriptor.name);
      case "callStatic":
        // `URL.parse()` reads the member. `parse()` needs it through a `const`.
        if (unwrap(node.callee).type !== "Identifier") return;
        return matchGlobalReference(sourceCode, node.callee, nameOf(descriptor));
      case "callMemberWithArgs": {
        if (descriptor.weakSymbolArgs) {
          if (!mayReadSymbol()) return;
          return matchWeakMethod(sourceCode, resolver, !!opt.typed?.jsBuiltins, node, descriptor);
        }
        if (descriptor.promiseResult && !usesPromiseResult(node)) return;
        const isUntyped = descriptor.globals && !webServices;
        const typedMembers = isUntyped ? undefined : resolver;
        return matchMethodCall(sourceCode, receivers, typedMembers, node, descriptor);
      }
      case "newIdent":
      case "newMember":
      case "newWithOptions":
        return matchConstruction(node, descriptor);
    }
  }

  function matchConstruction(
    node: CallExpression | NewExpression,
    descriptor: ConstructionDescriptor,
  ) {
    switch (descriptor.kind) {
      case "newIdent":
        if (
          descriptor.weakSymbol &&
          (!mayReadSymbol() || !hasWeakSymbol(sourceCode, resolver, node, descriptor))
        )
          return;
        if (descriptor.withoutArguments && node.arguments.length > 0) return;
        return matchGlobalReference(sourceCode, node.callee, descriptor.name);
      case "newMember":
        return matchGlobalReference(sourceCode, node.callee, nameOf(descriptor));
      case "newWithOptions":
        return matchConstructorOptions(
          sourceCode,
          node,
          descriptor,
          resolver.spreadLengthFor(descriptor),
        );
    }
  }

  /** The standalone rule covers reads that share the status of the Temporal namespace. */
  function startsAtTemporal(path: Node): boolean {
    return getGlobalPath(path, sourceCode)?.names[0] === "Temporal";
  }

  /** `super()` runs the constructor of the superclass. */
  function matchSuperclass(superClass: Node, descriptor: ConstructionDescriptor) {
    if (descriptor.kind === "newIdent" && !descriptor.withoutArguments && !descriptor.weakSymbol)
      return matchGlobalReference(sourceCode, superClass, descriptor.name);
    if (descriptor.kind === "newMember" && !startsAtTemporal(superClass))
      return matchGlobalReference(sourceCode, superClass, nameOf(descriptor));
  }

  /** Check each super() separately, including one that calls an aliased error constructor. */
  function checkErrorSuper(node: CallExpression) {
    const base = superclassOf(sourceCode, node.callee);
    if (!base) return;
    const name = calleeName(base);
    if (!name) return;
    for (const descriptor of constructions.get(name) ?? []) {
      if (descriptor.kind !== "newWithOptions" || descriptor.featureId !== "error-cause") continue;
      const match = matchConstructorOptions(
        sourceCode,
        node,
        descriptor,
        resolver.spreadLengthFor(descriptor),
        base,
      );
      if (match) report({ node, reference: node.callee, path: match.path, descriptor });
    }
  }

  /** The result type alone cannot distinguish get() from getAll() or a user-defined method. */
  function matchAwaitedMember(
    node: MemberExpression | Property,
    descriptor: AwaitedMemberDescriptor,
  ): Match | undefined {
    const source = receiverOf(node);
    if (!source) return;
    const result = getValueSource(source, sourceCode);
    if (result.type !== "AwaitExpression") return;
    const call = getValueSource(result.argument, sourceCode);
    if (call.type !== "CallExpression") return;
    const method = unwrap(call.callee);
    if (
      method.type !== "MemberExpression" ||
      getStaticMemberName(method, sourceCode) !== descriptor.method ||
      !receivers.isListedGlobal(method, descriptor) ||
      !resolver.provesOwner(method, descriptor.iface) ||
      resolver.hasProgramMember(node, source, descriptor.prop)
    )
      return;
    return { node: node.type === "Property" ? node.key : node.property, reference: node };
  }

  function matchMember(node: MemberExpression, descriptor: GlobalMemberDescriptor) {
    if (descriptor.kind === "awaitedMember")
      return isMemberUse(node, () => false) ? matchAwaitedMember(node, descriptor) : undefined;
    if (!isMemberUse(node, () => descriptor.write === "sets")) return;
    if (descriptor.kind !== "instanceMember")
      return matchGlobalReference(sourceCode, node, nameOf(descriptor));
    if (receivers.isListedGlobal(node, descriptor)) return { node: node.property, reference: node };
  }

  function matchPattern(
    node: Property & Rule.NodeParentExtension,
    descriptor: GlobalMemberDescriptor,
  ) {
    if (descriptor.kind === "awaitedMember") return matchAwaitedMember(node, descriptor);
    if (descriptor.kind !== "instanceMember")
      return matchPatternProperty(sourceCode, node, nameOf(descriptor));
    if (receivers.isListedGlobal(node, descriptor)) return { node: node.key, reference: node };
  }

  function isCalled(node: Node): boolean {
    const callee = wrapped(node as Child);
    return callee.parent.type === "CallExpression" && callee.parent.callee === callee;
  }

  /** Await also accepts the old undefined result. Calling a promise method needs the new one. */
  function usesPromiseResult(call: CallExpression): boolean {
    const result = wrapped(call as Child);
    const member = result.parent;
    if (member.type !== "MemberExpression" || member.object !== result || !isCalled(member))
      return false;
    const name = getStaticMemberName(member, sourceCode);
    return name === "then" || name === "catch" || name === "finally";
  }

  /** Whether a call through the `const` that keeps a static method has the report of the read. */
  function isCalledLater({ reference, descriptor }: DescriptorMatch): boolean {
    if (descriptor.kind !== "callStatic" || isCalled(reference)) return false;
    const holders = [declaratorOf(reference as Child)];
    for (const holder of holders)
      for (const { references } of holder ? sourceCode.getDeclaredVariables(holder) : [])
        for (const { identifier, init } of references) {
          const use = identifier as Child;
          if (init || !matchGlobalReference(sourceCode, use, nameOf(descriptor))) continue;
          if (isCalled(use)) return true;
          holders.push(declaratorOf(use));
        }
    return false;
  }

  /** The declaration that keeps a value under a name. */
  function declaratorOf(read: Child): Node | undefined {
    const { parent } = read.type === "Property" ? read.parent : wrapped(read);
    return parent.type === "VariableDeclarator" ? parent : undefined;
  }

  function report({ path, ...match }: DescriptorMatch) {
    if (path) {
      const { descriptor } = match;
      const weak = descriptor.kind === "newIdent" && !!descriptor.weakSymbol;
      const checkMethod = descriptor.kind === "callMemberWithArgs" || weak;
      const checkArguments =
        weak ||
        descriptor.kind === "newWithOptions" ||
        (descriptor.kind === "callGlobal" && !!descriptor.objectArg) ||
        (descriptor.kind === "callMemberWithArgs" &&
          !!(descriptor.objectArg || descriptor.stringArg));
      const equivalentGlobals =
        match.descriptor.featureId === "error-cause" ? errorsWithSameOptions(path) : undefined;
      if (resolver.isReplaced(path.reads, { checkMethod, equivalentGlobals, checkArguments }))
        return;
    }
    // The rule for `Temporal` reports where the code reads it, if nothing can replace it.
    if (path?.names[0] === "Temporal" && !isSpelledOut(path)) return;
    if (isCalledLater(match)) return;
    if (isOwnHandler(match, ownEvents, ownMembers)) return;
    const calledWithoutNew =
      match.descriptor.kind === "newWithOptions" && isCalled(match.reference);
    opt.onMatch({ ...match, isAlias: !!path?.isAlias, calledWithoutNew });
  }

  function reportMatches<N extends Node, D extends Descriptor>(
    node: N,
    candidates: readonly D[] | undefined,
    match: (node: N, descriptor: D) => Match | undefined,
  ) {
    if (!candidates) return;
    for (const descriptor of candidates) {
      const found = match(node, descriptor);
      if (found) report({ ...found, descriptor });
    }
  }

  function isNamespace(receiver: Node): boolean {
    const node = unwrap(receiver);
    if (node.type !== "Identifier" || !NAMESPACES.has(node.name)) return false;
    return isGlobalBaseNotShadowed(context, node, node.name);
  }

  /** Whether the types can lead to a listed member. A key without a name may be a symbol. */
  function mayBeTyped(name: string | null, key: Node, computed: boolean): boolean {
    if (name !== null) return typedNames.has(name);
    return typedNames.size > 0 && computed && canNameMember(key as Expression, sourceCode);
  }

  function reportTypedMembers(site: MemberSite) {
    const { node, key, receiver } = site;
    if (isNamespace(receiver)) return;
    const { descriptors, isOneOfSeveral } = resolver.selectMembers(site);
    for (const descriptor of descriptors) {
      if (!receivers.trustsType(node, descriptor)) continue;
      if (
        descriptor.featureId === "temporal" &&
        !getKeyStatus(descriptor.featureId, descriptor.compatKey) &&
        startsAtTemporal(node)
      )
        continue;
      report({ node: key, reference: node, descriptor, isOneOfSeveral });
    }
  }

  const listeners: Rule.RuleListener = {};
  if (calls.size > 0 || events.size > 0) {
    listeners.CallExpression = (node) => {
      if (node.callee.type === "Super") return checkErrorSuper(node);
      const name = calleeName(node.callee);
      if (name === null) return;
      if (name === "addEventListener") {
        const found = matchEventListener(
          sourceCode,
          receivers,
          ownEvents,
          ownMembers,
          node,
          events,
        );
        for (const match of found) report(match);
      }
      reportMatches(node, calls.get(name), matchCall);
    };
  }
  if (constructions.size > 0) {
    listeners.NewExpression = (node) => {
      const name = calleeName(node.callee);
      if (name !== null) reportMatches(node, constructions.get(name), matchConstruction);
    };
    const checkSuperclass = ({ superClass }: Class) => {
      if (!superClass) return;
      const name = calleeName(superClass);
      if (name !== null) reportMatches(superClass, constructions.get(name), matchSuperclass);
    };
    listeners.ClassDeclaration = checkSuperclass;
    listeners.ClassExpression = checkSuperclass;
  }
  if (members.size > 0 || typedNames.size > 0) {
    listeners.MemberExpression = (node) => {
      const { property, computed } = node;
      const name = getStaticPropertyName(property, computed, sourceCode);
      if (name !== null) reportMatches(node, members.get(name), matchMember);
      if (mayBeTyped(name, property, computed)) reportTypedMembers(siteOf(node));
    };
    listeners.Property = (node: Property & Rule.NodeParentExtension) => {
      const { key, computed, parent } = node;
      if (parent.type !== "ObjectPattern") return;
      const name = getStaticPropertyName(key, computed, sourceCode);
      if (name !== null) reportMatches(node, members.get(name), matchPattern);
      if (!mayBeTyped(name, key, computed)) return;
      const receiver = getPatternSource(parent) ?? parent;
      reportTypedMembers({ node, key, computed, receiver });
    };
  }
  return listeners;
}
