import type { SourceCode } from "eslint";
import type { MemberExpression, Node, SpreadElement } from "estree";
import type ts from "typescript";
import type { TypedDescriptor } from "../../baseline/types";
import {
  getInferredInitializer,
  getStaticMemberName,
  getStaticPropertyName,
  isAssignmentTarget,
  unwrap,
} from "../../util/ast";
import type { TypedParserServices } from "../../util/typed-parser-services";
import type { DescriptorIndex } from "./builder";
import { type Evaluation, evaluate } from "./evaluation/evaluate";
import type { Reads } from "./evaluation/members";
import { createPlatformTypes, noTypes } from "./platform-types";
import type { MemberKey } from "./program-types";
import { effectOnType } from "./write-effects";
import { createWriteIndex, type WriteIndex } from "./write-index";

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

/**
 * Decides whether a place runs the platform's own member or the program's code. The declared type of
 * the receiver answers, unless the file visibly writes the member on the values that reach the place.
 */
export interface MemberResolver {
  /** The platform members that some value at the place has. */
  selectDescriptors(site: MemberSite): readonly TypedDescriptor[];
  /** Whether every value at the place has the platform member of the interface. */
  provesOwner(member: MemberExpression, iface: string): boolean;
  /**
   * The interfaces of each type on which the place can read the platform's member, nearest first. A
   * type that the program declares gives none, because its objects can behave differently from the
   * interface that they extend.
   */
  interfacesOf(member: MemberExpression): readonly (readonly string[])[];
  /** Whether the program replaced what one of the places reads. */
  isReplaced(reads: readonly Node[]): boolean;
  spreadLength(spread: SpreadElement): number | undefined;
}

export function createMemberResolver(
  sourceCode: SourceCode,
  services: TypedParserServices | undefined,
  { typed, receiverNames }: DescriptorIndex,
): MemberResolver {
  const types = services ? createPlatformTypes(services, sourceCode.ast) : noTypes;
  let writes: WriteIndex | undefined;
  let evaluation: Evaluation | undefined;
  /** The members that some value in a copy has. */
  let copied: ReadonlySet<string> | "any" | undefined;

  function indexWrites(): WriteIndex {
    writes ??= createWriteIndex(sourceCode);
    return writes;
  }

  function evaluated(): Evaluation {
    if (!evaluation) {
      const tracked = [...indexWrites().names].filter((name) => receiverNames.has(name));
      evaluation = evaluate(sourceCode, types, new Set(tracked));
    }
    return evaluation;
  }

  function keysOf({ key, computed }: MemberSite): readonly MemberKey[] {
    const prop = getStaticPropertyName(key, computed, sourceCode);
    if (prop !== null) return prop.startsWith("@@") ? [] : [{ prop }];
    const symbol = types.symbolKey(key);
    return symbol ? [symbol] : types.literalKeys(key).map((name) => ({ prop: name }));
  }

  /** Whether some statement in the file can replace the member, or copy an object without it. */
  function mayChange(key: MemberKey, branches: readonly ts.Type[]): boolean {
    if (key.escapedName !== undefined) return false;
    const { defined, assigned, copies, isOpen } = indexWrites();
    if (isOpen || defined.has(key.prop)) return true;
    // An assignment to an attribute runs its setter.
    const isReplaced = () => branches.some((type) => types.kindOf(type, key.prop) !== "writable");
    if (assigned.has(key.prop) && isReplaced()) return true;
    copied ??= namesInCopies(copies);
    return copied === "any" || copied.has(key.prop);
  }

  function namesInCopies(copies: readonly Node[]): ReadonlySet<string> | "any" {
    const names = new Set<string>();
    for (const source of copies) {
      const held = types.namesIn(types.typeAt(source));
      if (!held) return "any";
      for (const name of held) names.add(name);
    }
    return names;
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

  /** The types that hold the member at a place that has a visible write. */
  function writtenTypes({ members: found, kept }: Reads): readonly ts.Type[] {
    return [...found].map(({ type }) => type).concat([...kept].flatMap(types.branches));
  }

  /** Whether narrowing left only a copied type that always supplies the member. */
  function isSupplied(branch: ts.Type, { suppliedBy }: Reads, prop: string): boolean {
    const parts = branch.isIntersection() ? branch.types : [branch];
    return [...suppliedBy].some((source) =>
      types
        .branches(source)
        .some((part) => parts.includes(part) && types.placementOf(part, prop) === "own"),
    );
  }

  function membersOf(branches: readonly ts.Type[], key: MemberKey): readonly TypedDescriptor[] {
    return branches.flatMap((branch) => types.membersOf(branch, key)).filter(isReportable);
  }

  function isReportable(descriptor: TypedDescriptor): boolean {
    return typed.has(descriptor);
  }

  /** Whether an assignment runs no setter of the platform on any of the types. */
  function isReplacement(branches: readonly ts.Type[], key: MemberKey): boolean {
    return branches.every((branch) => {
      const effect = effectOnType(types, branch, key);
      return effect === undefined || effect === "replaces";
    });
  }

  function selectForKey({ node, receiver }: MemberSite, key: MemberKey) {
    let branches = receiverBranches(receiver);
    let described = membersOf(branches, key);
    const isCast = unwrap(receiver) !== receiver;
    if (isCast && !described.length && !branches.some((type) => types.isImplemented(type, key))) {
      // A cast does not change the value. Only a cast to a type with code of its own says more
      // about the value than the expression behind it.
      branches = receiverBranches(unwrap(receiver));
      described = membersOf(branches, key);
    }
    if (isAssignmentTarget(node) && isReplacement(branches, key)) return [];
    // Values matter only if the receiver's type leads to a member that the target can report.
    const isRelated = () =>
      described.length > 0 ||
      branches.some((branch) => types.namesOf(branch, key).some(isReportable));
    return isRelated() ? membersOf(holdersAt(node, branches, key), key) : described;
  }

  /** The types whose platform member the place can read, after every visible write. */
  function holdersAt(node: Node, branches: readonly ts.Type[], key: MemberKey): readonly ts.Type[] {
    const reads = mayChange(key, branches) ? evaluated().readsAt(node) : undefined;
    if (!reads) return branches;
    const written = writtenTypes(reads);
    if (!reads.described) return written;
    return [...written, ...branches.filter((branch) => !isSupplied(branch, reads, key.prop))];
  }

  function nameOfRead(node: Node): string | null {
    if (node.type === "Identifier") return node.name;
    if (node.type === "Property") return getStaticPropertyName(node.key, node.computed, sourceCode);
    return getStaticMemberName(node, sourceCode);
  }

  return {
    selectDescriptors(site) {
      const selections = keysOf(site).map((key) => new Set(selectForKey(site, key)));
      const [first = new Set<TypedDescriptor>(), ...others] = selections;
      // A place with several possible keys counts as one use when they all name one feature.
      const shared = [...first].filter(({ featureId }) =>
        others.every((other) => [...other].some((entry) => entry.featureId === featureId)),
      );
      // The order of a union depends on which file TypeScript checked first.
      return shared.length < 2 ? shared : shared.sort(byCompatKey);
    },
    provesOwner(member, iface) {
      const prop = getStaticMemberName(member, sourceCode);
      if (prop === null) return false;
      const branches = receiverBranches(member.object);
      const isProven = branches.every((branch) => types.provesOwner(branch, { prop }, iface));
      if (!branches.length || !isProven) return false;
      return !mayChange({ prop }, branches) || !evaluated().readsAt(member)?.program;
    },
    interfacesOf(member) {
      const prop = getStaticMemberName(member, sourceCode);
      if (prop === null) return [];
      return holdersAt(member, receiverBranches(member.object), { prop }).map(types.interfacesOf);
    },
    isReplaced: (nodes) =>
      nodes.some((node) => {
        const { defined, assigned } = indexWrites();
        const name = nameOfRead(node);
        if (name === null || !(defined.has(name) || assigned.has(name))) return false;
        const reads = evaluated().readsAt(node);
        return !!reads?.program && !reads.described && !reads.members.size && !reads.kept.size;
      }),
    spreadLength: (spread) => evaluated().spreadLength(spread),
  };
}

function byCompatKey(a: TypedDescriptor, b: TypedDescriptor): number {
  const [left = "", right = ""] = [a.compatKey, b.compatKey];
  return left < right ? -1 : left > right ? 1 : 0;
}
