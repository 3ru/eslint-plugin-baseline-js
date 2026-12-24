import { buildWebIdlInstanceMembers, instanceTraits, lineageOf } from "./web-idl-members.mjs";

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

/**
 * Finds the key that describes `type` events heard on an `iface` object, which is the one with the
 * nearest interface. A document or window also hears the events that pass by and that Web IDL gives
 * it a handler for.
 * @param {ReadonlyMap<string, Definition>} definitions
 * @param {Iterable<string>} compatKeys Every key in the data set.
 * @returns {(iface: string, type: string) => string | undefined}
 */
export function createEventKeyFinder(definitions, compatKeys) {
  const keys = new Set(compatKeys);
  const instanceMembers = buildWebIdlInstanceMembers(definitions);
  return (iface, type) => {
    const hasHandler = instanceMembers.get(iface)?.has(`on${type}`);
    const below = hasHandler ? EVENT_PATH.slice(0, Math.max(0, EVENT_PATH.indexOf(iface))) : [];
    return [iface, ...below.reverse()]
      .flatMap((name) => lineageOf(definitions, name))
      .map((name) => `api.${name}.${type}_event`)
      .find((key) => keys.has(key));
  };
}

// Any other node that a global exposes, such as `document.activeElement`, can be a custom element.
/** @type {[path: string, iface: string][]} */
const GLOBAL_NODES = [
  ["window", "Window"],
  ["document", "Document"],
  ["document.body", "HTMLElement"],
  ["document.documentElement", "HTMLElement"],
];

/**
 * The event targets that a window holds as a global, such as `navigation`, or as an attribute of a
 * global, such as `navigator.serviceWorker`.
 * @param {ReadonlyMap<string, Definition>} definitions
 * @returns {ReadonlyMap<string, string>} The interface of each expression.
 */
function readGlobalReceivers(definitions) {
  /** @param {string} iface @param {string} [prefix] */
  function attributesOf(iface, prefix = "") {
    return lineageOf(definitions, iface)
      .flatMap((name) => [...(definitions.get(name)?.attributes ?? [])])
      .flatMap(([name, type]) => (type ? [{ path: `${prefix}${name}`, type }] : []));
  }

  const globals = attributesOf("Window");
  const attributes = globals.flatMap(({ path, type }) => attributesOf(type, `${path}.`));
  const receivers = new Map(GLOBAL_NODES);
  for (const { path, type } of [...globals, ...attributes]) {
    const names = lineageOf(definitions, type);
    if (type !== "Window" && names.includes("EventTarget") && !names.includes("Node"))
      receivers.set(path, type);
  }
  return receivers;
}

/**
 * A compat key `api.Element.scrollend_event` names the interface that receives the event. It covers
 * both the event and its `onscrollend` attribute.
 * https://github.com/mdn/browser-compat-data/blob/main/docs/data-guidelines/api.md#dom-events-eventname_event
 *
 * @param {ReadonlyMap<string, Definition>} definitions
 * @param {Iterable<string>} compatKeys Every key in the data set.
 * @returns {(key: string) => DescriptorPattern[]}
 */
export function createEventClassifier(definitions, compatKeys) {
  const findKey = createEventKeyFinder(definitions, compatKeys);
  const instanceMembers = buildWebIdlInstanceMembers(definitions);
  const globals = readGlobalReceivers(definitions);
  const scopes = [...definitions].flatMap(([name, { global }]) => (global ? [name] : []));

  /** @param {string} iface @param {string} type */
  function handlerOf(iface, type) {
    return instanceMembers.get(iface)?.get(`on${type}`);
  }

  /** @param {string} name @param {string} iface */
  function receiverFor(name, iface) {
    return lineageOf(definitions, name).includes(iface) ? iface : name;
  }

  return (key) => {
    const event = parseEventKey(key);
    if (!event) return [];
    const { iface, type } = event;
    // The definitions follow the order of the files in `@webref/idl`, which a release can change.
    const interfaces = [...instanceMembers.keys()]
      .filter((name) => findKey(name, type) === key)
      .sort();
    const receivers = new Set([iface, ...interfaces.map((name) => receiverFor(name, iface))]);

    const listening = scopes.filter((scope) => findKey(scope, type) || handlerOf(scope, type));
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
      const declaring = heardBy.filter((name) => handlerOf(name, type));
      const owners = declaring.filter(
        (name) =>
          !declaring.some(
            (other) => other !== name && lineageOf(definitions, name).includes(other),
          ),
      );
      /** @type {DescriptorPattern[]} */
      const handlers = owners.flatMap((owner) => {
        const handler = handlerOf(owner, type);
        if (!handler) return [];
        const holders = declaring.filter((name) => lineageOf(definitions, name).includes(owner));
        return [
          {
            kind: "instanceMember",
            iface: owner,
            prop: `on${type}`,
            ...instanceTraits(handler),
            ...globalsOf(holders),
          },
        ];
      });
      if (AMBIGUOUS_LISTENERS.has(key)) return handlers;
      return [{ kind: "event", iface: receiver, type, ...globalsOf(heardBy) }, ...handlers];
    });
  };
}
