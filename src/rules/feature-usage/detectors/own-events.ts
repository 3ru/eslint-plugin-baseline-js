import type { NewExpression, Node } from "estree";
import { getGlobalPath, getStaticMemberName, getValueSource } from "../../../util/ast";
import { memoize, once } from "../memoize";
import { type Child, type SourceIndex, wrapped } from "../source-index";
import type { MemberResolver } from "../typed-members";
import { callAt, type OwnNames } from "./own-names";

/**
 * The events and the elements of the program. It can send an event from any place to any object, so
 * each answer is about the whole file. An unclear case counts as the program's.
 */
export interface OwnEvents {
  /** Whether the file can send an event of a type. */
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
  { fixedString, spellingsOf, usesOf }: OwnNames,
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

  /** Whether the file does not show the type of an event that it makes. */
  function isUnnamed({ arguments: [type] }: NewExpression): boolean {
    return type?.type !== "ObjectExpression" && fixedString(type) === null;
  }

  /** Whether a use of `dispatchEvent` shows the type of the event. */
  function showsType(use: Child): boolean {
    const argument = callAt(use)?.arguments[0];
    const event = argument && getValueSource(argument, sourceCode);
    if (event?.type !== "NewExpression" || !getGlobalPath(event.callee, sourceCode)) return false;
    return !isUnnamed(event);
  }

  /** Whether a use of an event constructor can make an event of a type that the file does not show. */
  function makesAnyType(use: Child): boolean {
    const { parent } = use;
    if (parent.type === "NewExpression" && parent.callee === use) return isUnnamed(parent);
    // Other code can make events with a constructor that it gets.
    return parent.type !== "MemberExpression";
  }

  /** Whether the member or the global at a site can be an event constructor. */
  function mayConstructEvent(site: Child): boolean {
    if (site.type !== "MemberExpression")
      return site.type === "Identifier" || site.type === "Property";
    return index.keyOf(site) !== "constructor" || members.mayHave(site.object, "preventDefault");
  }

  /** Whether the file makes or dispatches an event of a type that it does not show. */
  const sendsAnyType = once(() => {
    const words = new Set(sourceCode.ast.tokens.map(({ value }) => value.replace(/["'`]/g, "")));
    const sitesLike = (pattern: RegExp) =>
      [...words].filter((word) => pattern.test(word)).flatMap(index.sitesOf);
    return (
      index
        .sitesOf("dispatchEvent")
        .flatMap(usesOf)
        .some((use) => !showsType(use)) ||
      sitesLike(/^init\w*Event$/)
        .flatMap(usesOf)
        .some((use) => fixedString(callAt(use)?.arguments[0]) === null) ||
      sitesLike(/^(?:constructor|(?:[A-Z]\w*)?Event)$/)
        .filter(mayConstructEvent)
        .flatMap(usesOf)
        .some(makesAnyType)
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
    canSend: memoize((type) => isGiven(type) || sendsAnyType()),
    mayBeCustomElement: (expression) =>
      customInterfaces().size > 0 &&
      [expression, getValueSource(expression, sourceCode)].some((node) => {
        const names = members.nearestInterfaces(node);
        return names.length > 0 && names.every((name) => customInterfaces().has(name));
      }),
  };
}
