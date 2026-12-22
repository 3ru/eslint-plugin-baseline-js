import type { Rule } from "eslint";
import type { CallExpression, MemberExpression, NewExpression, Node } from "estree";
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
import { getStaticMemberName, stripChain } from "../../util/ast";
import { getTypedParserServices } from "../../util/typed-parser-services";
import { matchEventHandler, matchEventListener } from "./detectors/events";
import { matchConstructorOptions, matchMethodCall } from "./detectors/safe-args";
import {
  type DescriptorMatch,
  type Match,
  matchGlobalCallee,
  matchGlobalMember,
  matchMemberCallee,
} from "./detectors/safe-core";
import { createPlatformReceivers } from "./platform-receivers";
import { canBeSymbol } from "./symbol-keys";
import { createTypedMemberResolver } from "./typed-members";

type CallDescriptor = CallGlobalDescriptor | CallStaticDescriptor | CallMemberWithArgsDescriptor;
type ConstructionDescriptor = NewIdentDescriptor | NewMemberDescriptor | NewWithOptionsDescriptor;
type GlobalMemberDescriptor = MemberDescriptor | StaticMemberDescriptor | EventDescriptor;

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
        add(constructions, descriptor.name, descriptor);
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
        if (descriptor.handler) add(members, `on${descriptor.type}`, descriptor);
        break;
      case "instanceMember":
        instances.add(descriptor);
        properties.add(descriptor.prop);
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
  const receivers =
    services && typedWebMembers && createPlatformReceivers(services, typedWebMembers);

  function mayNameInstanceMember(node: MemberExpression, name: string | null) {
    if (name !== null) return properties.has(name);
    const { computed, property } = node;
    if (!computed || property.type === "PrivateIdentifier") return false;
    return hasSymbolMembers && canBeSymbol(property, context.sourceCode);
  }

  function calleeName(callee: Node): string | null {
    const node = stripChain(callee);
    return node.type === "Identifier" ? node.name : getStaticMemberName(node, context.sourceCode);
  }

  function matchCall(node: CallExpression, descriptor: CallDescriptor) {
    switch (descriptor.kind) {
      case "callGlobal":
        return matchGlobalCallee(context, node, descriptor.name);
      case "callStatic":
        return matchMemberCallee(context, node, descriptor.base);
      case "callMemberWithArgs":
        return typedWebMembers && matchMethodCall(context, typedWebMembers, node, descriptor);
    }
  }

  function matchConstruction(node: NewExpression, descriptor: ConstructionDescriptor) {
    switch (descriptor.kind) {
      case "newIdent":
        return matchGlobalCallee(context, node, descriptor.name);
      case "newMember":
        return matchMemberCallee(context, node, descriptor.base);
      case "newWithOptions":
        return matchConstructorOptions(context, node, descriptor);
    }
  }

  function matchMember(node: MemberExpression, descriptor: GlobalMemberDescriptor) {
    return descriptor.kind === "event"
      ? matchEventHandler(context, node, descriptor)
      : matchGlobalMember(context, node, descriptor.base);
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
      const name = calleeName(node.callee);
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
      const name = calleeName(node.callee);
      if (name !== null) reportMatches(node, constructions.get(name), matchConstruction);
    };
  }
  if (members.size > 0 || typedMembers) {
    listeners.MemberExpression = (node) => {
      const name = getStaticMemberName(node, context.sourceCode);
      if (name !== null) reportMatches(node, members.get(name), matchMember);
      if (!typedMembers || !mayNameInstanceMember(node, name)) return;
      for (const descriptor of typedMembers.selectInstanceDescriptors(node)) {
        if (instances.has(descriptor)) {
          opt.onMatch({ node: node.property, reference: node, descriptor });
        }
      }
    };
  }
  return listeners;
}
