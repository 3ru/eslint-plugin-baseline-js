import type { Node } from "estree";
import { getGlobalPath, getStaticMemberName, getValueSource } from "../../../util/ast";
import { memoize, once } from "../memoize";
import { type Child, type SourceIndex, wrapped } from "../source-index";
import type { MemberResolver } from "../typed-members";
import { callAt, type OwnNames } from "./own-names";

/**
 * The events and the elements of the program. It can send an event from any place to any object, so
 * each answer is about the whole file. A type that the file does not show is not taken for the
 * event's.
 */
export interface OwnEvents {
  /** Whether the file shows that it can send an event of a type. */
  canSend(type: string): boolean;
  /** Whether an object can be a custom element that the file asks for by its name. */
  mayBeCustomElement(expression: Node): boolean;
}

/** The methods that take a tag name or a selector, by the position of that argument. */
const elementRequests: readonly (readonly [string, number])[] = [
  ["createElement", 0],
  ["createElementNS", 1],
  ["getElementsByTagName", 0],
  ["getElementsByTagNameNS", 1],
  ["querySelector", 0],
  ["querySelectorAll", 0],
  ["closest", 0],
];

// https://html.spec.whatwg.org/multipage/custom-elements.html#valid-custom-element-name
const customElementName = /(?:^|[\s>+~,(])[a-z][^\s>+~,.#:()]*-/i;

function namesCustomElement(selector: string): boolean {
  return customElementName.test(selector.replace(/\[[^\]]*\]/g, ""));
}

export function createOwnEvents(
  index: SourceIndex,
  { fixedString, shows, spellingsOf, usesOf }: OwnNames,
  members: Pick<MemberResolver, "mayHave" | "nearestInterfaces">,
): OwnEvents {
  const { sourceCode } = index;

  /** Whether a place only registers a listener for the type that it gets. */
  function isHeard(use: Child): boolean {
    const { parent } = use;
    if (parent.type !== "CallExpression" || parent.arguments[0] !== use) return false;
    const path = getGlobalPath(parent.callee, sourceCode)?.names.slice(-1)[0];
    const name = path ?? getStaticMemberName(parent.callee, sourceCode) ?? "";
    return /^(?:add|remove)EventListener$/.test(name);
  }

  function isKey(string: Child): boolean {
    const { parent } = string;
    if (parent.type === "MemberExpression") return parent.property === string;
    return "key" in parent && parent.key === string;
  }

  /** Whether the file uses a type for anything but listeners. It can send an event with it. */
  function isGiven(type: string): boolean {
    return spellingsOf(type).some((it) => !isKey(it) && !usesOf(it).every(isHeard));
  }

  /** Whether the member or the global at a site can be an event constructor. */
  function mayConstructEvent(site: Child): boolean {
    if (site.type !== "MemberExpression")
      return site.type === "Identifier" || site.type === "Property";
    return index.keyOf(site) !== "constructor" || members.mayHave(site.object, "preventDefault");
  }

  const words = once(() => {
    const found = new Set<string>();
    for (const { value } of sourceCode.ast.tokens) {
      // A tagged template with an invalid escape can have no cooked value.
      if (typeof value === "string") found.add(value.replace(/["'`]/g, ""));
    }
    return found;
  });

  /** The uses of the members and globals whose name fits a pattern. */
  function usesLike(pattern: RegExp, counts: (site: Child) => boolean = () => true) {
    return [...words()]
      .filter((word) => pattern.test(word))
      .flatMap(index.sitesOf)
      .filter(counts)
      .flatMap(usesOf);
  }

  /** Whether the file makes an event whose type spells the name, or one end of it. */
  const makesLike = memoize((type: string) => {
    const isLike = (given: Node | undefined) => !!given && shows(given, type);
    return (
      usesLike(/^init\w*Event$/).some((use) => isLike(callAt(use)?.arguments[0])) ||
      usesLike(/^(?:constructor|(?:[A-Z]\w*)?Event)$/, mayConstructEvent).some(
        ({ parent }) => parent.type === "NewExpression" && isLike(parent.arguments[0]),
      )
    );
  });

  /** The interfaces of a custom element: the general ones, and those that a request by name gives. */
  const customInterfaces = once((): ReadonlySet<string> => {
    const requests = elementRequests.flatMap(([method, position]) =>
      index.sitesOf(method).flatMap((site) => {
        const call = callAt(wrapped(site));
        const name = fixedString(call?.arguments[position]);
        return call && (name === null || namesCustomElement(name)) ? { call, name } : [];
      }),
    );
    if (!requests.length && !index.sitesOf("customElements").length) return new Set();
    const declared = requests.flatMap(({ call, name }) =>
      name === null ? [] : members.nearestInterfaces(wrapped(call as Child)),
    );
    return new Set(["Element", "HTMLElement", ...declared]);
  });

  return {
    canSend: memoize((type) => isGiven(type) || makesLike(type)),
    mayBeCustomElement: (expression) =>
      customInterfaces().size > 0 &&
      [expression, getValueSource(expression, sourceCode)].some((node) => {
        const names = members.nearestInterfaces(node);
        return names.length > 0 && names.every((name) => customInterfaces().has(name));
      }),
  };
}
