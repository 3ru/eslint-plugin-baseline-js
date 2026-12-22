import type { Scope, SourceCode } from "eslint";
import type { Node, SpreadElement } from "estree";
import type ts from "typescript";
import { unwrap } from "../../../util/ast";
import { memoize, once } from "../memoize";
import type { PlatformTypes } from "../platform-types";
import { type Child, createSourceIndex, isTarget, wrapped } from "../source-index";
import { Aliases } from "./aliases";
import { type Evaluation, evaluate, nothing } from "./evaluate";
import { find, type Group } from "./groups";
import { maxRegionSize, maxSources, repeatsPerToken } from "./limits";
import type { Reads } from "./members";
import { type Region, RegionBuilder } from "./region";

/** A place that reads a member of an object, or a global name. */
export interface Question {
  /** The member expression, the property of a pattern, or the global name. */
  readonly site: Node;
  /** The expression that has the member. Without one, the global object has it. */
  readonly object?: Node;
  readonly name: string;
  /** The declared types of the object. */
  readonly types: readonly ts.Type[];
  /** Whether an assignment runs a setter of the platform and leaves the member in place. */
  readonly hasSetter?: boolean;
}

/** What the values at a place have under the name. */
export interface Answer {
  /** The types that describe the values which have the member of the platform. */
  readonly types: readonly ts.Type[];
  readonly hasPlatformMember: boolean;
  /** Whether some value has a member that the program gave it. */
  readonly hasProgramMember: boolean;
}

/** Decides what a place reads. It runs the part of the file that can change the declared answer. */
export interface Inquiry {
  /** Whether some statement of the file spells the name to change or to supply a member. */
  isNamed(name: string): boolean;
  /** Whether some statement can give an object another member under the name, also by a copy. */
  mayChange(name: string): boolean;
  answer(question: Question): Answer;
  /** How many values a spread gives, if every run agrees. */
  spreadLength(spread: SpreadElement): number | undefined;
}

interface Answers {
  readonly region: Region;
  readonly tracked: ReadonlySet<string>;
  readonly evaluation: Evaluation;
}

export function createInquiry(
  sourceCode: SourceCode,
  types: PlatformTypes,
  /** The names of the members that a platform interface has. */
  members: ReadonlySet<string>,
): Inquiry {
  const index = createSourceIndex(sourceCode);
  const aliases = new Aliases(index);
  /** The last evaluation for each group of a region. */
  const answered = new Map<Group, Answers>();
  /** The nodes of the regions so far. */
  const nodes = new Set<Node>();
  let repeats = maxRegionSize + sourceCode.ast.tokens.length * repeatsPerToken;
  /** Expressions whose every value comes from outside. */
  const foreign = new Set<Node>();
  /** The members that some value in a copy has. */
  let copied: ReadonlySet<string> | "any" | undefined;

  // Names

  /** The names of the members that the sources of spreads, rests and `Object.assign` calls have. */
  function namesInCopies(): ReadonlySet<string> | "any" {
    const names = new Set<string>();
    for (const source of index.copies()) {
      const held = source && types.namesIn(types.typeAt(source));
      if (!held) return "any";
      for (const name of held) names.add(name);
    }
    return names;
  }

  /** Whether every place that spells the name to change a member is an assignment. */
  const isOnlyAssigned = memoize((name: string) =>
    index.changesOf(name).every(({ type }) => type === "MemberExpression"),
  );

  // Origins

  /**
   * Whether every value of an expression comes from the platform, or from code that only a type
   * describes. Follows a value back to where it comes from, not where else it goes.
   */
  function isForeign(expression: Node): boolean {
    const seen = new Set([unwrap(expression)]);
    for (const node of seen) {
      if (foreign.has(node)) continue;
      const sources = seen.size > maxSources ? undefined : sourcesOf(node as Child);
      if (!sources) return false;
      for (const source of sources) seen.add(unwrap(source));
    }
    for (const node of seen) foreign.add(node);
    return true;
  }

  /** The expressions that give an expression its value. None if the file makes the value. */
  function sourcesOf(node: Child): readonly Node[] | undefined {
    switch (node.type) {
      case "ArrayExpression":
      case "Literal":
      case "TemplateLiteral":
        return [];
      case "AwaitExpression":
        return [node.argument];
      case "LogicalExpression":
        return [node.left, node.right];
      case "ConditionalExpression":
        return [node.consequent, node.alternate];
      case "CallExpression":
      case "NewExpression":
        return aliases.isFollowed(node) ? undefined : [];
      case "MemberExpression": {
        const key = index.keyOf(node);
        return key === null ? undefined : givenAt(index.changesOf(key));
      }
      case "Identifier": {
        const variable = index.variableOf(node);
        return variable ? givenTo(variable) : givenAt(index.changesOf(node.name));
      }
    }
  }

  function givenTo({ defs: [definition], references }: Scope.Variable): Node[] | undefined {
    const { type, node, name } = definition;
    const targets = references.flatMap(({ init, identifier }) =>
      !init && isTarget(identifier as Child) ? [identifier as Child] : [],
    );
    const given = givenAt(targets);
    if (type === "ImportBinding") return given;
    if (type === "Parameter")
      return node.params.includes(name) && aliases.isEntry(node) ? given : undefined;
    const value = type === "Variable" && node.id === name && node.init;
    return value ? given?.concat(value) : undefined;
  }

  /** The values that assignments and fields give. None if another place names the member. */
  function givenAt(sites: readonly Child[]): Node[] | undefined {
    const given: Node[] = [];
    for (const site of sites) {
      const { parent } = wrapped(site);
      if (site.type === "PropertyDefinition") given.push(...(site.value ? [site.value] : []));
      else if (parent.type !== "AssignmentExpression") return;
      else if (parent.operator === "=") given.push(parent.right);
    }
    return given;
  }

  // Groups

  const classAt = once(
    () => new Map(index.classes().map((node) => [types.declarationOf(node), node])),
  );

  function groupsOf({ object, name, types: declared }: Question): Group[] {
    if (object) {
      const group = aliases.groupAt(object);
      for (const type of declared)
        for (const declaration of types.classesOf(type)) {
          const node = classAt().get(declaration);
          if (node) aliases.merge(group, aliases.at(node.body));
        }
      return [aliases.settle(group)];
    }
    return [aliases.globalObject(), aliases.at(name)];
  }

  /** Whether a statement of the file can change the member on an object of the group. */
  function isChanged(group: Group, name: string, hasSetter = false): boolean {
    const mayName = (keys: Group) => {
      const { changed, strings, supplied } = find(keys);
      return strings.has(name) || supplied.has(name) || changed.has(name);
    };
    return group.isOpen || [...group.keys].some(mayName) || (group.changed.has(name) && !hasSetter);
  }

  /** Whether an object that the file makes can reach the place in another shape than its type. */
  function isMade(group: Group, { name, object }: Question): boolean {
    const mayHave = group.isDerived || group.supplied.has(name) || group.changed.has(name);
    return group.isMade && mayHave && !(object && isForeign(object));
  }

  function hasPrototypes(): boolean {
    const words = ["prototype", "__proto__", "getPrototypeOf"];
    return words.some((word) => index.sitesOf(word).length > 0);
  }

  /** The members that the file uses on the objects of a group. */
  function namesOn(group: Group): readonly string[] {
    return [...group.uses].flatMap(({ parent }) =>
      parent.type === "MemberExpression" ? (index.keyOf(parent) ?? []) : [],
    );
  }

  /** The groups whose statements decide the answer. None if the declared types do. */
  function decidingGroups(question: Question): readonly Group[] {
    const { hasSetter, name, object } = question;
    // An assignment that runs a setter matters only for an object that the file makes.
    if (object && hasSetter && isOnlyAssigned(name) && isForeign(object)) return [];
    const groups = groupsOf(question);
    const [group] = groups;
    if (groups.some((it) => it.isCrowded)) return [];
    const isDirect =
      isChanged(group, name, hasSetter) ||
      isMade(group, question) ||
      (!object && index.changesOf(name).some(isAssigned));
    if (!object || !hasPrototypes()) return isDirect ? groups : [];
    // A read of the member on any object can find what the prototype has.
    const prototypes = aliases.prototypes();
    const patched = (isDirect ? [name, ...namesOn(group)] : [name]).filter((used) =>
      isChanged(prototypes, used),
    );
    if (patched.length) groups.push(prototypes, ...patched.map((used) => aliases.at(used)));
    return isDirect || patched.length ? groups : [];
  }

  // Evaluations

  function evaluationFor(groups: readonly Group[], name?: string): Evaluation {
    const [first] = groups;
    if (!first || groups.some((group) => find(group).isCrowded)) return nothing;
    const known = answered.get(find(first));
    const isKnown = groups.every((group) => known?.region.covers(group));
    if (known && isKnown && (name === undefined || known.tracked.has(name)))
      return known.evaluation;
    const builder = new RegionBuilder(aliases, index, nodes, repeats);
    const region = builder.build(groups);
    repeats = builder.repeats;
    if (!region) {
      for (const group of groups) aliases.crowd(group);
      return nothing;
    }
    const tracked = new Set([...region.names].filter((it) => members.has(it)));
    if (name !== undefined) tracked.add(name);
    const evaluation = evaluate(index, types, region, tracked);
    for (const group of builder.groups.keys()) answered.set(group, { region, tracked, evaluation });
    return evaluation;
  }

  /** Whether narrowing left only a copied type that always supplies the member. */
  function isSupplied(branch: ts.Type, { suppliedBy }: Reads, name: string): boolean {
    const parts = branch.isIntersection() ? branch.types : [branch];
    return [...suppliedBy].some((source) =>
      types
        .branches(source)
        .some((part) => parts.includes(part) && types.placementOf(part, name) === "own"),
    );
  }

  return {
    isNamed: (name) => index.hasChange(name),
    mayChange(name) {
      if (index.hasChange(name)) return true;
      copied ??= namesInCopies();
      return copied === "any" || copied.has(name);
    },
    answer(question) {
      const { name, site, types: declared } = question;
      const reads = evaluationFor(decidingGroups(question), name).readsAt(site);
      if (!reads) return { types: declared, hasPlatformMember: true, hasProgramMember: false };
      const { described, kept, members: found, program } = reads;
      const open = described ? declared.filter((branch) => !isSupplied(branch, reads, name)) : [];
      return {
        types: [
          ...[...found].map(({ type }) => type),
          ...[...kept].flatMap(types.branches),
          ...open,
        ],
        hasPlatformMember: described || found.size > 0 || kept.size > 0,
        hasProgramMember: program,
      };
    },
    spreadLength(spread) {
      const group = aliases.groupAt(spread.argument);
      if (!group.parts.has("element")) return types.tupleLength(types.typeAt(spread.argument));
      return evaluationFor([group]).spreadLength(spread);
    },
  };
}

/** Whether a statement assigns to the name of a global. */
function isAssigned(site: Child): boolean {
  return site.type === "Identifier" && isTarget(site);
}
