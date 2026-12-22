import type { Rule } from "eslint";
import type { CallExpression, Class, MemberExpression, NewExpression, Node } from "estree";
import { needsTypes } from "../../baseline/loader";
import type {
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
} from "../../baseline/types";
import { getCalleeName, getStaticMemberName } from "../../util/ast";
import { getTypedParserServices } from "../../util/typed-parser-services";
import { startsAtTemporal } from "../no-temporal";
import { matchEventListener } from "./detectors/events";
import { matchConstructorOptions, matchMethodCall } from "./detectors/safe-args";
import {
  type DescriptorMatch,
  type Match,
  matchGlobalMember,
  matchGlobalReference,
} from "./detectors/safe-core";
import { createPlatformReceivers } from "./platform-receivers";
import { canBeSymbol } from "./symbol-keys";
import { createTypedMemberResolver } from "./typed-members";

type CallDescriptor = CallGlobalDescriptor | CallStaticDescriptor | CallMemberWithArgsDescriptor;
type ConstructionDescriptor = NewIdentDescriptor | NewMemberDescriptor | NewWithOptionsDescriptor;
type GlobalMemberDescriptor = MemberDescriptor | StaticMemberDescriptor | InstanceMemberDescriptor;

export interface DescriptorIndex {
  readonly calls: ReadonlyMap<string, readonly CallDescriptor[]>;
  readonly constructions: ReadonlyMap<string, readonly ConstructionDescriptor[]>;
  readonly members: ReadonlyMap<string, readonly GlobalMemberDescriptor[]>;
  readonly events: ReadonlyMap<string, readonly EventDescriptor[]>;
  readonly instances: ReadonlySet<InstanceMemberDescriptor>;
  readonly properties: ReadonlySet<string>;
  readonly hasSymbolMembers: boolean;
}

function add<T>(buckets: Map<string, T[]>, name: string, descriptor: T) {
  const bucket = buckets.get(name);
  if (bucket) bucket.push(descriptor);
  else buckets.set(name, [descriptor]);
}

export function indexDescriptors(descriptors: readonly Descriptor[]): DescriptorIndex {
  const calls = new Map<string, CallDescriptor[]>();
  const constructions = new Map<string, ConstructionDescriptor[]>();
  const members = new Map<string, GlobalMemberDescriptor[]>();
  const events = new Map<string, EventDescriptor[]>();
  const instances = new Set<InstanceMemberDescriptor>();
  const properties = new Set<string>();
  for (const descriptor of descriptors) {
    switch (descriptor.kind) {
      case "callGlobal":
        add(calls, descriptor.name, descriptor);
        break;
      case "callStatic":
      case "callMemberWithArgs":
        add(calls, descriptor.prop, descriptor);
        break;
      case "newIdent":
      case "newWithOptions":
        add(constructions, descriptor.name.slice(descriptor.name.lastIndexOf(".") + 1), descriptor);
        break;
      case "newMember":
        add(constructions, descriptor.prop, descriptor);
        break;
      case "member":
      case "staticMember":
        add(members, descriptor.prop, descriptor);
        break;
      case "event":
        add(events, descriptor.type, descriptor);
        break;
      case "instanceMember":
        instances.add(descriptor);
        properties.add(descriptor.prop);
        if (descriptor.globals) add(members, descriptor.prop, descriptor);
        break;
      default:
        throw new Error(`Unsupported descriptor: ${JSON.stringify(descriptor satisfies never)}`);
    }
  }
  const hasSymbolMembers = Array.from(properties).some((name) => name.startsWith("@@"));
  return { calls, constructions, members, events, instances, properties, hasSymbolMembers };
}

export interface BuildOptions {
  descriptors: DescriptorIndex;
  onMatch: (match: DescriptorMatch) => void;
  typed?: { readonly webApis: boolean };
}

export function buildListeners(context: Rule.RuleContext, opt: BuildOptions): Rule.RuleListener {
  const { calls, constructions, members, events, instances, properties, hasSymbolMembers } =
    opt.descriptors;
  const services = opt.typed ? getTypedParserServices(context) : undefined;
  const typedMembers = services ? createTypedMemberResolver(services, context) : undefined;
  const typedWebMembers = opt.typed?.webApis ? typedMembers : undefined;
  const receivers = createPlatformReceivers(
    context,
    services && typedWebMembers && { services, members: typedWebMembers },
  );

  function mayNameInstanceMember(node: MemberExpression, name: string | null) {
    if (name !== null) return properties.has(name);
    const { computed, property } = node;
    if (!computed || property.type === "PrivateIdentifier") return false;
    return hasSymbolMembers && canBeSymbol(property, context.sourceCode);
  }

  function matchCall(node: CallExpression, descriptor: CallDescriptor) {
    switch (descriptor.kind) {
      case "callGlobal":
        return matchGlobalReference(context, node.callee, descriptor.name);
      case "callStatic":
        return matchGlobalMember(context, node.callee, descriptor.base);
      case "callMemberWithArgs":
        return matchMethodCall(
          context,
          receivers,
          needsTypes(descriptor) ? typedMembers : typedWebMembers,
          node,
          descriptor,
        );
    }
  }

  function matchConstruction(node: NewExpression, descriptor: ConstructionDescriptor) {
    switch (descriptor.kind) {
      case "newIdent":
        if (descriptor.withoutArguments && node.arguments.length > 0) return;
        return matchGlobalReference(context, node.callee, descriptor.name);
      case "newMember":
        return matchGlobalMember(context, node.callee, descriptor.base);
      case "newWithOptions":
        return matchConstructorOptions(context, node, descriptor);
    }
  }

  /** `super()` runs the constructor of the superclass. */
  function matchSuperclass(superClass: Node, descriptor: ConstructionDescriptor) {
    if (descriptor.kind === "newIdent" && !descriptor.withoutArguments)
      return matchGlobalReference(context, superClass, descriptor.name);
    if (descriptor.kind === "newMember" && !startsAtTemporal(context, superClass))
      return matchGlobalMember(context, superClass, descriptor.base);
  }

  function matchMember(node: MemberExpression, descriptor: GlobalMemberDescriptor) {
    if (descriptor.kind !== "instanceMember")
      return matchGlobalMember(context, node, descriptor.base);
    if (receivers.isListedGlobal(node, descriptor)) return { node: node.property, reference: node };
  }

  function reportMatches<N extends Node, D extends Descriptor>(
    node: N,
    candidates: readonly D[] | undefined,
    match: (node: N, descriptor: D) => Match | undefined,
  ) {
    if (!candidates) return;
    for (const descriptor of candidates) {
      const found = match(node, descriptor);
      if (found) opt.onMatch({ ...found, descriptor });
    }
  }

  const listeners: Rule.RuleListener = {};
  if (calls.size > 0 || events.size > 0) {
    listeners.CallExpression = (node) => {
      const name = getCalleeName(node.callee, context.sourceCode);
      if (name === null) return;
      if (name === "addEventListener") {
        for (const match of matchEventListener(context, receivers, node, events)) {
          opt.onMatch(match);
        }
      }
      reportMatches(node, calls.get(name), matchCall);
    };
  }
  if (constructions.size > 0) {
    listeners.NewExpression = (node) => {
      const name = getCalleeName(node.callee, context.sourceCode);
      if (name !== null) reportMatches(node, constructions.get(name), matchConstruction);
    };
    const checkSuperclass = ({ superClass }: Class) => {
      if (!superClass) return;
      const name = getCalleeName(superClass, context.sourceCode);
      if (name !== null) reportMatches(superClass, constructions.get(name), matchSuperclass);
    };
    listeners.ClassDeclaration = checkSuperclass;
    listeners.ClassExpression = checkSuperclass;
  }
  if (members.size > 0 || typedMembers) {
    listeners.MemberExpression = (node) => {
      const name = getStaticMemberName(node, context.sourceCode);
      if (name !== null) reportMatches(node, members.get(name), matchMember);
      if (!typedMembers || !mayNameInstanceMember(node, name)) return;
      for (const descriptor of typedMembers.selectInstanceDescriptors(node)) {
        if (!instances.has(descriptor) || !receivers.trustsType(node, descriptor)) continue;
        if (descriptor.featureId === "temporal" && startsAtTemporal(context, node)) continue;
        opt.onMatch({ node: node.property, reference: node, descriptor });
      }
    };
  }
  return listeners;
}
