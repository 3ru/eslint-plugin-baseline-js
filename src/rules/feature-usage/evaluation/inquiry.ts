import type { Scope } from "eslint";
import type { Node, SpreadElement } from "estree";
import type ts from "typescript";
import { GLOBAL_OBJECT_NAMES, unwrap } from "../../../util/ast";
import { memoize, once } from "../memoize";
import type { PlatformTypes } from "../platform-types";
import { type Child, isTarget, type SourceIndex, wrapped } from "../source-index";
import { Aliases } from "./aliases";
import { Callers } from "./callers";
import { type Evaluation, evaluate, nothing } from "./evaluate";
import { Gaps } from "./gaps";
import { find, type Group } from "./groups";
import { maxAttempts, maxSources, maxStrangers } from "./limits";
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
  /** The interface whose argument positions the check requires. */
  readonly methodOwner?: string;
}

/** What the values at a place have under the name. */
export interface Answer {
  /** The types that describe the values which have the member of the platform. */
  readonly types: readonly ts.Type[];
  readonly hasPlatformMember: boolean;
  /** Whether some value has a member that the program gave it. */
  readonly hasProgramMember: boolean;
}

export interface ReplacementCheck {
  /** Check the receiver even when a write computes the method name. */
  readonly checkMethod?: boolean;
  /** A bound function may already have the argument of interest. */
  readonly checkArguments?: boolean;
  /** Other built-ins whose calls use the same feature at the same argument position. */
  readonly equivalentGlobals?: ReadonlySet<string>;
}

/** Decides what a place reads. It runs the part of the file that can change the declared answer. */
export interface Inquiry {
  /** Whether some statement can give an object another member under the name, also by a copy. */
  mayChange(name: string): boolean;
  answer(question: Question): Answer;
  /**
   * Whether the last of some reads finds what the program supplied. Each read has the object of the
   * next one, and an object of the program can have the platform's member too.
   */
  isReplaced(path: readonly Question[], check?: ReplacementCheck): boolean;
  /** How many values a spread gives, if every run agrees. */
  spreadLength(spread: SpreadElement): number | undefined;
}

interface Answers {
  readonly region: Region;
  readonly tracked: ReadonlySet<string>;
  readonly evaluation: Evaluation;
}

export function createInquiry(
  index: SourceIndex,
  types: PlatformTypes,
  /** The names of the members that a platform interface has. */
  members: ReadonlySet<string>,
): Inquiry {
  const aliases = new Aliases(index, types);
  const callers = new Callers(aliases, index, types);
  const gaps = new Gaps(callers);
  /** The last evaluation for each group of a region. */
  const answered = new Map<Group, Answers>();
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

  /** A declared key can name a write even though its only literal is erased. */
  function hasWrite(name: string): boolean {
    return index.hasChange(name) || index.hasTypeName(name);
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

  /** The expression that has the member. None for the global object, whatever its name. */
  function receiverOf({ object }: Question): Node | undefined {
    const node = object && unwrap(object);
    const isGlobalName = node?.type === "Identifier" && GLOBAL_OBJECT_NAMES.has(node.name);
    return isGlobalName && !index.variableOf(node) ? undefined : object;
  }

  function groupsOf(question: Question): Group[] {
    const { name, types: declared } = question;
    const object = receiverOf(question);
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
    // A computed write can take a symbol, which has no string spelling in the group of the key.
    if (group.keys.size && name.startsWith("@@")) return true;
    const mayName = (keys: Group) => {
      const { changed, isComputed, strings, supplied } = find(keys);
      return isComputed || strings.has(name) || supplied.has(name) || changed.has(name);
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
    const { hasSetter, name } = question;
    const object = receiverOf(question);
    // An assignment that runs a setter matters only for an object that the file makes.
    if (object && hasSetter && isOnlyAssigned(name) && isForeign(object)) return [];
    const groups = groupsOf(question);
    const [group] = groups;
    if (groups.some((it) => it.isCrowded)) return [];
    const isDirect =
      // A strong collection can satisfy a WeakMap or WeakSet type without any write.
      question.methodOwner !== undefined ||
      isChanged(group, name, hasSetter) ||
      isMade(group, question) ||
      (!object && index.changesOf(name).some(({ type }) => type === "Identifier"));
    if (!object || !hasPrototypes()) return isDirect ? groups : [];
    // A read of the member on any object can find what the prototype has.
    const prototypes = aliases.prototypes();
    const patched = (isDirect ? [name, ...namesOn(group)] : [name]).filter((used) =>
      isChanged(prototypes, used),
    );
    // A freeze changes no value, but can stop an assignment on an instance from taking effect.
    const mayRefuse =
      isDirect &&
      [...prototypes.handed].some(
        (site) => site.type === "CallExpression" && aliases.operationOf(site) === "Object.freeze",
      );
    if (patched.length || mayRefuse)
      groups.push(prototypes, ...patched.map((used) => aliases.at(used)));
    return isDirect || patched.length ? groups : [];
  }

  /** Where the file changes the member on an object that may be the one in question. */
  function strangersOf(group: Group, { name, types: declared }: Question): readonly Node[] {
    const others = aliases.changedAt(name).filter((object) => {
      if (aliases.valueAt(object) === find(group) || !aliases.isForeign(aliases.valueAt(object)))
        return false;
      const type = types.typeAt(object);
      return !declared.length || declared.some((branch) => types.mayOverlap(type, () => branch));
    });
    return others.length && aliases.isShared(group) ? others : [];
  }

  // Evaluations

  function evaluationFor(
    groups: readonly Group[],
    question?: Question,
    ...others: readonly string[]
  ): Evaluation {
    const [first] = groups;
    if (!first || groups.some((group) => find(group).isCrowded)) return nothing;
    const strangers = question?.object ? strangersOf(first, question) : [];
    if (strangers.length > maxStrangers) return nothing;
    const name = question?.name;
    const names = [...(name === undefined ? [] : [name]), ...others];
    const known = answered.get(find(first));
    const isKnown =
      groups.every((group) => known?.region.covers(group, name)) &&
      strangers.every((node) => known?.region.has(node));
    if (known && isKnown && names.every((it) => known.tracked.has(it))) return known.evaluation;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const builder = new RegionBuilder(aliases, index, callers, gaps, members, question);
      const region = builder.build(groups, strangers);
      if (!region) break;
      const tracked = new Set([...[...region.names].filter((it) => members.has(it)), ...names]);
      const evaluation = evaluate(index, types, region, tracked, members);
      // The run can ask about an object that turns out to be one of the region's.
      if (!groups.every((group) => region.covers(group))) continue;
      for (const group of builder.groups.keys())
        if (region.covers(group)) answered.set(find(group), { region, tracked, evaluation });
      return evaluation;
    }
    for (const group of groups) aliases.crowd(group);
    return nothing;
  }

  /**
   * Answers a question, unless the code nests too deeply for the analysis. That must not end the
   * lint run.
   */
  function guarded<Result>(ask: () => Result, otherwise: Result): Result {
    try {
      return ask();
    } catch (error) {
      if (error instanceof RangeError) return otherwise;
      throw error;
    }
  }

  function answer(question: Question): Answer | undefined {
    const { name, site, types: declared } = question;
    const reads = evaluationFor(decidingGroups(question), question).readsAt(site);
    if (!reads) return;
    const { described, kept, members: found, program } = reads;
    const owner = question.methodOwner;
    const differentMethod =
      owner &&
      (reads.prependsArguments ||
        [...(reads.methods ?? [])].some(
          (method) =>
            method.endsWith(`.prototype.${name}`) && method !== `${owner}.prototype.${name}`,
        ));
    const open = described ? declared.filter((branch) => !isSupplied(branch, reads, name)) : [];
    return {
      types: [
        ...[...found].flatMap(({ type }) => types.branches(type)),
        ...[...kept].flatMap(types.branches),
        ...open,
      ],
      hasPlatformMember: described || found.size > 0 || kept.size > 0,
      hasProgramMember: program || !!differentMethod,
    };
  }

  function isReplaced(path: readonly Question[], check?: ReplacementCheck): boolean {
    const last = path[path.length - 1];
    for (const question of path) {
      // A computed write can build the method name out of several strings.
      if (!(check?.checkMethod && question === last) && !hasWrite(question.name)) continue;
      const evaluation = evaluationFor(decidingGroups(question), question, last.name);
      const isPlatform = ({ platform }: Reads) =>
        platform.has(true) || path.some(({ name }) => platform.has(name));
      const found = evaluation.readsAt(last.site);
      if (check?.equivalentGlobals && found?.assignedGlobals) {
        for (const name of found.assignedGlobals)
          if (check.equivalentGlobals.has(name)) return false;
      }
      if (check?.checkArguments && found?.prependsArguments) return true;
      if (found && isPlatform(found)) return false;
      // What an unknown object has depends on whose object it is.
      const isUnknown = !found || found.unknown || found.platform.size > 0;
      const decisive = isUnknown ? evaluation.readsAt(question.site) : found;
      if (decisive && !isPlatform(decisive) && !decisive.unknown) return true;
    }
    return false;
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
    mayChange(name) {
      if (hasWrite(name)) return true;
      copied ??= namesInCopies();
      return copied === "any" || copied.has(name);
    },
    answer: (question) =>
      guarded(() => answer(question), undefined) ?? {
        ...{ types: question.types, hasPlatformMember: true, hasProgramMember: false },
      },
    isReplaced: (path, check) => guarded(() => isReplaced(path, check), false),
    spreadLength: (spread) =>
      guarded(() => {
        const group = aliases.groupAt(spread.argument);
        if (!group.parts.has("element")) return types.tupleLength(types.typeAt(spread.argument));
        return evaluationFor([group]).spreadLength(spread);
      }, undefined),
  };
}
