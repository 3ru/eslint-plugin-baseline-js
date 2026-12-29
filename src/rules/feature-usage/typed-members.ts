import type { SourceCode } from "eslint";
import type { MemberExpression, Node } from "estree";
import type ts from "typescript";
import type { Descriptor, TypedDescriptor } from "../../baseline/types";
import {
  getGlobalPath,
  getInferredInitializer,
  getReadName,
  getStaticMemberName,
  getStaticPropertyName,
  getValueSource,
  innerExpression,
  isMemberUse,
  type SpreadLength,
} from "../../util/ast";
import type { TypedParserServices } from "../../util/typed-parser-services";
import type { DescriptorIndex } from "./builder";
import { getPatternSource } from "./detectors/safe-core";
import { createInquiry, type Question, type ReplacementCheck } from "./evaluation/inquiry";
import { once } from "./memoize";
import { createPlatformTypes, noTypes, type PlatformTypes } from "./platform-types";
import type { MemberKey } from "./program-types";
import { createSourceIndex, type SourceIndex } from "./source-index";
import { effectOnType } from "./write-effects";

/** A place that reads a member: `object.key`, or `key` in a pattern. */
export interface MemberSite {
  /** The node that the evaluation knows the read by. */
  readonly node: Node;
  readonly key: Node;
  readonly computed: boolean;
  /** The expression that has the member, or the pattern that takes it apart. */
  readonly receiver: Node;
}

export function siteOf(node: MemberExpression): MemberSite {
  return { node, key: node.property, computed: node.computed, receiver: node.object };
}

/** The platform members that some value at a place has, in an order that only the data decides. */
export interface SelectedMembers {
  readonly descriptors: readonly TypedDescriptor[];
  /**
   * Whether the type of the key allows several names, so that the place can read any of the members.
   * It counts as one use of each feature that all of the names belong to.
   */
  readonly isOneOfSeveral: boolean;
}

/**
 * Decides whether a place runs the platform's own member or the program's code. The declared type of
 * the receiver answers, unless the file visibly writes the member on the values that reach the place.
 */
export interface MemberResolver {
  /** Prototype delegates consult the same declared types and visible writes as descriptors. */
  readonly types: PlatformTypes;
  holdersAt(
    site: Node,
    object: Node,
    branches: readonly ts.Type[],
    key: MemberKey,
  ): readonly ts.Type[];
  selectMembers(site: MemberSite): SelectedMembers;
  /** Whether the program supplied the member on any object that reaches this read. */
  hasProgramMember(site: Node, object: Node, name: string, methodOwner?: string): boolean;
  /** Whether every value at the place has the platform member of one of the interfaces. */
  provesOwner(member: MemberExpression, ...ifaces: [string, ...string[]]): boolean;
  /**
   * The interfaces of each type on which the place can read the platform's member, nearest first. A
   * type with the member that the program declares gives none, because its objects can behave
   * differently from the interface that they extend.
   */
  interfacesOf(member: MemberExpression): readonly (readonly string[])[];
  /** Whether the type of an expression allows a member. Without a type, any object can have it. */
  mayHave(expression: Node, prop: string): boolean;
  /** Whether the type of an expression names a member. Without a type, none does. */
  declares(expression: Node, prop: string): boolean;
  /** The nearest interface of the library for each type of an expression, and of a list's items. */
  nearestInterfaces(expression: Node): readonly string[];
  /** Whether a write replaced the platform value that the check needs. */
  isReplaced(reads: readonly Node[], check?: ReplacementCheck): boolean;
  spreadLengthFor(descriptor: Descriptor): SpreadLength;
  /** The names in the file, for other questions about it. */
  readonly index: SourceIndex;
}

export function createMemberResolver(
  sourceCode: SourceCode,
  services: TypedParserServices | undefined,
  { typed, typedNames, receiverNames }: DescriptorIndex,
): MemberResolver {
  const types = services ? createPlatformTypes(services, sourceCode.ast) : noTypes;
  const index = createSourceIndex(sourceCode);
  const inquiry = createInquiry(index, types, receiverNames);
  // Evaluation can infer tuple lengths inside local arrays as well as on the spread itself.
  const untyped = once(() => createInquiry(index, noTypes, receiverNames));
  const untypedLength: SpreadLength = (spread) => untyped().spreadLength(spread);

  function keysOf({ key, computed }: MemberSite): readonly MemberKey[] {
    const prop = getStaticPropertyName(key, computed, sourceCode);
    if (prop !== null) return prop.startsWith("@@") ? [] : [{ prop }];
    const symbol = types.symbolKey(key);
    if (symbol) return keysOfSymbol(key, symbol);
    const names = types.literalKeys(key);
    // A union can only report a feature shared by all of its names.
    if (names.some((name) => name.startsWith("@@") || !typedNames.has(name))) return [];
    return names.map((prop) => ({ prop }));
  }

  /**
   * The types that the receiver may have. TypeScript can answer `any` for a `const` in a cycle of
   * inferences, depending on what it checked first. The initializer has the same value.
   */
  function receiverBranches(receiver: Node): readonly ts.Type[] {
    const type = types.typeAt(receiver);
    if (!types.isAny(type)) return types.branches(type);
    const initializer = getInferredInitializer(receiver, sourceCode);
    const original = initializer && types.typeAt(initializer);
    return types.isAny(original) ? [] : types.branches(original);
  }

  function membersOf(branches: readonly ts.Type[], key: MemberKey): readonly TypedDescriptor[] {
    return branches.flatMap((branch) => types.membersOf(branch, key)).filter(isReportable);
  }

  function isReportable(descriptor: TypedDescriptor): boolean {
    return typed.has(descriptor);
  }

  /** Whether an assignment runs a setter of the platform on one of the types. */
  function runsSetter(branches: readonly ts.Type[], key: MemberKey): boolean {
    return branches.some((branch) => effectOnType(types, branch, key) === "sets");
  }

  /**
   * Whether a cast tells that a value of several types has one without the platform's member: it
   * names such a type, or it fits none of the types that have the member.
   */
  function isSelection(cast: readonly ts.Type[], behind: readonly ts.Type[], key: MemberKey) {
    const platform = behind.filter((type) => types.membersOf(type, key).length > 0);
    const others = behind.filter((type) => !platform.includes(type));
    if (!platform.length || !others.length) return false;
    if (!cast.some((type) => types.hasMember(type, key))) return false;
    return (
      cast.some((type) => others.some((other) => types.extendsProgramType(type, other))) ||
      !platform.some((type) => cast.some((target) => types.isAssignable(type, target)))
    );
  }

  /**
   * The types that say which member a place reads. A cast does not change the value, so the
   * expression behind it answers, unless the cast names the platform's member or code that supplies
   * its own, or selects another type.
   */
  function branchesFor(receiver: Node, key: MemberKey): readonly ts.Type[] {
    const branches = receiverBranches(receiver);
    const inner = innerExpression(receiver);
    if (!inner) return branches;
    const isDecided = branches.some(
      (type) => types.membersOf(type, key).length > 0 || types.isImplemented(type, key),
    );
    if (isDecided) return branches;
    const behind = branchesFor(inner, key);
    return isSelection(branches, behind, key) ? branches : behind;
  }

  function selectForKey({ node, receiver }: MemberSite, key: MemberKey) {
    const branches = branchesFor(receiver, key);
    const described = membersOf(branches, key);
    if (!isMemberUse(node, () => runsSetter(branches, key))) return [];
    // Values matter only if the receiver's type leads to a member that the target can report. An
    // intersection can hide the member of one part behind that of another.
    const isRelated =
      described.length > 0 ||
      branches.some(
        (branch) =>
          types.namesOf(branch, key).some(isReportable) ||
          (branch.isIntersection() && membersOf(branch.types, key).length > 0),
      );
    if (!isRelated) return described;
    const holders = holdersAt(node, receiver, branches, key);
    return holders === branches ? described : membersOf(holders, key);
  }

  /** The types whose platform member the place can read, after every visible write. */
  function holdersAt(
    site: Node,
    object: Node,
    branches: readonly ts.Type[],
    key: MemberKey,
  ): readonly ts.Type[] {
    // A key that only the type names can reach a write without any token spelling it.
    const fromType = "computed" in site && site.computed && index.keyOf(site) === null;
    if (!fromType && key.escapedName === undefined && !inquiry.mayChange(key.prop)) return branches;
    const effects = branches.map((branch) => effectOnType(types, branch, key));
    const hasSetter = effects.length > 0 && effects.every((effect) => effect === "sets");
    return inquiry.answer({ site, object, name: key.prop, types: branches, hasSetter }).types;
  }

  function hasProgramMember(
    site: Node,
    object: Node,
    name: string,
    methodOwner?: string,
    types = receiverBranches(object),
  ) {
    return inquiry.answer({ site, object, name, types, methodOwner }).hasProgramMember;
  }

  function questionsFor(reads: readonly Node[]): Question[] {
    return reads.flatMap((site) => {
      const name = getReadName(site, sourceCode);
      return name === null ? [] : [{ site, object: objectOf(site), name, types: [] }];
    });
  }

  /** A cast can obscure the symbol, and a definition can change it without changing its type. */
  function keysOfSymbol(key: Node, declared: MemberKey): readonly MemberKey[] {
    const site = getValueSource(key, sourceCode);
    const symbol = site === key ? declared : (types.symbolKey(site) ?? declared);
    if (!typedNames.has(symbol.prop)) return [];
    if (site.type === "CallExpression") {
      const factory = getGlobalPath(site.callee, sourceCode);
      if (
        factory &&
        (factory.names.join(".") === "Symbol" || factory.names.join(".") === "Symbol.for") &&
        !inquiry.isReplaced(questionsFor(factory.reads))
      )
        return [];
    }
    if (site.type !== "MemberExpression") {
      const alias = getGlobalPath(site, sourceCode);
      if (
        alias?.names[0] === "Symbol" &&
        alias.names.length === 2 &&
        inquiry.isReplaced(questionsFor(alias.reads))
      )
        return [];
      return [symbol];
    }
    const path = getGlobalPath(site.object, sourceCode);
    if (path?.names[0] !== "Symbol" || path.names.length !== 1) return [symbol];
    // A computed property such as Symbol[name] can get its name from a declaration alone.
    const name = getReadName(site, sourceCode) ?? symbol.prop.slice(2);
    const replaced = inquiry.isReplaced([
      ...questionsFor(path.reads),
      { site, object: site.object, name, types: [] },
    ]);
    return replaced ? [] : [symbol];
  }

  return {
    types,
    holdersAt,
    hasProgramMember,
    selectMembers(site) {
      const selections = keysOf(site).map((key) => selectForKey(site, key));
      if (!selections.length) return { descriptors: [], isOneOfSeveral: false };
      if (selections.length === 1 && selections[0].length <= 1)
        return { descriptors: selections[0], isOneOfSeveral: false };
      const features = selections.map((found) => new Set(found.map(({ featureId }) => featureId)));
      const descriptors = new Set(selections.flat());
      return {
        descriptors: [...descriptors]
          .filter(({ featureId }) => features.every((named) => named.has(featureId)))
          // The order of a union depends on which file TypeScript checked first.
          .sort(byCompatKey),
        isOneOfSeveral: selections.length > 1,
      };
    },
    provesOwner(member, ...ifaces) {
      const prop = getStaticMemberName(member, sourceCode);
      if (prop === null) return false;
      const branches = receiverBranches(member.object);
      const isProven = branches.every((branch) =>
        ifaces.some((iface) => types.provesOwner(branch, { prop }, iface)),
      );
      if (!branches.length || !isProven) return false;
      if (!inquiry.mayChange(prop)) return true;
      return !hasProgramMember(member, member.object, prop, undefined, branches);
    },
    interfacesOf(member) {
      const prop = getStaticMemberName(member, sourceCode);
      if (prop === null) return [];
      const branches = receiverBranches(member.object);
      const holders = holdersAt(member, member.object, branches, { prop });
      return holders.map((branch) => types.interfacesOf(branch, prop));
    },
    mayHave: (expression, prop) => types.mayHave(types.typeAt(expression), prop),
    declares: (expression, prop) => types.declares(types.typeAt(expression), prop),
    nearestInterfaces: (expression) =>
      receiverBranches(expression)
        .flatMap((type) => [type, ...types.branches(type.getNumberIndexType())])
        .flatMap((type) => types.interfacesOf(type).slice(0, 1)),
    isReplaced: (reads, check) => inquiry.isReplaced(questionsFor(reads), check),
    spreadLengthFor: (descriptor) =>
      !services || typed.has(descriptor) ? inquiry.spreadLength : untypedLength,
    index,
  };
}

function byCompatKey(a: TypedDescriptor, b: TypedDescriptor): number {
  const [left, right] = [a, b].map(({ compatKey, featureId }) => `${compatKey} ${featureId}`);
  return left < right ? -1 : left > right ? 1 : 0;
}

/** The expression that has the member which a node reads. A global name has none. */
function objectOf(node: Node): Node | undefined {
  if (node.type === "Identifier") return;
  if (node.type === "MemberExpression") return node.object;
  const { parent } = node as Node & { parent: Node };
  return parent.type === "ObjectPattern"
    ? (getPatternSource(parent as never) ?? parent)
    : undefined;
}
