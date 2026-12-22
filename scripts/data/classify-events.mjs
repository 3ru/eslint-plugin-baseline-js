import { buildWebIdlInstanceMembers } from "./web-idl-members.mjs";

/** @typedef {import("../../src/baseline/types").DescriptorPattern} DescriptorPattern */
/** @typedef {import("./web-idl-members.mjs").Definition} Definition */

const EVENT_KEY = /^api\.(\w+)\.(\w+)_event$/;

/** @param {string} key */
export function parseEventKey(key) {
  const [, iface, type] = EVENT_KEY.exec(key) ?? [];
  return iface && type ? { iface, type } : null;
}

// Apache Cordova dispatches a `resume` event of its own on the document of an app.
// https://cordova.apache.org/docs/en/latest/cordova/events/events.html#resume
const AMBIGUOUS_LISTENERS = new Set(["api.Document.resume_event"]);

// An event travels from its target up to the document and then to the window.
// https://dom.spec.whatwg.org/#concept-event-dispatch
// https://dom.spec.whatwg.org/#interface-document
const EVENT_PATH = ["Element", "Document", "Window"];

const GLOBAL_ROOTS = [
  ["", "Window"],
  ["document.", "Document"],
  ["navigator.", "Navigator"],
  ["screen.", "Screen"],
];

// Any other node that a global exposes, such as `document.activeElement`, can be a custom element.
/** @type {[path: string, iface: string][]} */
const GLOBAL_NODES = [
  ["window", "Window"],
  ["document", "Document"],
  ["document.body", "HTMLElement"],
  ["document.documentElement", "HTMLElement"],
];

/**
 * A compat key `api.Element.scrollend_event` names the interface that receives the event. It covers
 * both the event and its `onscrollend` attribute.
 * https://github.com/mdn/browser-compat-data/blob/main/docs/data-guidelines/api.md#dom-events-eventname_event
 *
 * @param {ReadonlyMap<string, Definition>} definitions
 * @param {Iterable<string>} compatKeys Every key in the data set, to find the closest one per receiver.
 * @returns {(key: string) => DescriptorPattern[]}
 */
export function createEventClassifier(definitions, compatKeys) {
  const eventKeys = new Set([...compatKeys].filter(parseEventKey));
  const instanceMembers = buildWebIdlInstanceMembers(definitions);
  const scopes = [...definitions].flatMap(([name, { global }]) => (global ? [name] : []));

  /** @param {string} iface @returns {string[]} The interface and its ancestors, nearest first. */
  function lineage(iface) {
    const names = new Set([iface]);
    for (const name of names) {
      for (const parent of definitions.get(name)?.parents ?? []) names.add(parent);
    }
    return [...names];
  }

  /** @param {string} iface @param {string} type */
  function hasHandler(iface, type) {
    return !!instanceMembers.get(iface)?.has(`on${type}`);
  }

  /**
   * The interface whose key describes `type` events heard on an `iface` object. A document or window
   * without a key of its own hears the events that pass by and that Web IDL gives it a handler for.
   * @param {string} iface
   * @param {string} type
   */
  function target(iface, type) {
    const candidates = lineage(iface);
    if (EVENT_PATH.includes(iface) && hasHandler(iface, type)) {
      candidates.push(...EVENT_PATH.slice(0, EVENT_PATH.indexOf(iface)).reverse().flatMap(lineage));
    }
    return candidates.find((name) => eventKeys.has(`api.${name}.${type}_event`));
  }

  /** @param {string} name @param {string} iface */
  function receiverFor(name, iface) {
    return lineage(name).includes(iface) ? iface : name;
  }

  /** @type {Map<string, string>} */
  const globals = new Map(GLOBAL_NODES);
  for (const [prefix, root] of GLOBAL_ROOTS) {
    const attributes = lineage(root).flatMap((name) => [
      ...(definitions.get(name)?.attributes ?? []),
    ]);
    for (const [name, iface] of attributes) {
      if (!iface || iface === "Window") continue;
      const names = lineage(iface);
      if (names.includes("EventTarget") && !names.includes("Node"))
        globals.set(`${prefix}${name}`, iface);
    }
  }

  return (key) => {
    const event = parseEventKey(key);
    if (!event) return [];
    const { iface, type } = event;
    const interfaces = [...instanceMembers.keys()].filter((name) => target(name, type) === iface);
    const receivers = new Set([iface, ...interfaces.map((name) => receiverFor(name, iface))]);

    const listening = scopes.filter((scope) => target(scope, type) || hasHandler(scope, type));
    const expressions = new Map(globals);
    if (listening.length === 1) expressions.set("self", listening[0]);

    /**
     * @param {string[]} names
     * @returns {{ globals?: [string, ...string[]] }}
     */
    function globalsOf(names) {
      const [first, ...rest] = [...expressions]
        .flatMap(([path, name]) => (names.includes(name) ? [path] : []))
        .sort();
      return first ? { globals: [first, ...rest] } : {};
    }

    return [...receivers].flatMap((receiver) => {
      const heardBy = interfaces.filter((name) => receiverFor(name, iface) === receiver);
      const declaring = heardBy.filter((name) => hasHandler(name, type));
      const owners = declaring.filter(
        (name) => !declaring.some((other) => other !== name && lineage(name).includes(other)),
      );
      /** @type {DescriptorPattern[]} */
      const handlers = owners.map((owner) => ({
        kind: "instanceMember",
        iface: owner,
        prop: `on${type}`,
        ...globalsOf(declaring.filter((name) => lineage(name).includes(owner))),
      }));
      if (AMBIGUOUS_LISTENERS.has(key)) return handlers;
      return [{ kind: "event", iface: receiver, type, ...globalsOf(heardBy) }, ...handlers];
    });
  };
}
