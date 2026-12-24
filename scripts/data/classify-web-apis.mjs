import { buildWebIdlInstanceMembers, instanceTraits, propertyTraits } from "./web-idl-members.mjs";

/** @typedef {import("../../src/baseline/types").DescriptorPattern} DescriptorPattern */
/** @typedef {import("./web-idl-members.mjs").Definition} Definition */

// https://html.spec.whatwg.org/multipage/media.html#dom-audio
// https://html.spec.whatwg.org/multipage/embedded-content.html#dom-image
// https://html.spec.whatwg.org/multipage/form-elements.html#dom-option
export const LEGACY_FACTORY_COMPAT_KEYS = new Map([
  ["api.HTMLAudioElement.Audio", "Audio"],
  ["api.HTMLImageElement.Image", "Image"],
  ["api.HTMLOptionElement.Option", "Option"],
]);

const STATIC_SUFFIX = "_static";

/** The mixin with the globals that windows and workers share. */
const SHARED_GLOBALS = "WindowOrWorkerGlobalScope";

/**
 * Whether a key that no definition lists labels a behavior, such as `worker_support` and
 * `permission_camera`, instead of naming a member. Labels have a separator, except for this one.
 * https://github.com/mdn/browser-compat-data/blob/main/docs/data-guidelines/api.md#web-workers-worker_support
 *
 * @param {string} name
 */
function isBehaviorLabel(name) {
  return /[_-]/.test(name) || name === "transferable";
}

/**
 * Convert API compat keys into supported AST/typed descriptor patterns. Web IDL says what a key
 * names, and a member that it does not list stops the generation. No pattern comes from a label of a
 * behavior, or from deeper options, values, or behavior subfeatures unless an explicit, auditable
 * rule supports that exact key.
 *
 * @param {ReadonlyMap<string, Definition>} definitions
 * @returns {(key: string) => DescriptorPattern[]}
 */
export function createWebApiClassifier(definitions) {
  const instanceMembers = buildWebIdlInstanceMembers(definitions);
  const shared = definitions.get(SHARED_GLOBALS);
  if (shared?.kind !== "interface mixin")
    throw new Error(`Web IDL does not define the mixin ${SHARED_GLOBALS}.`);
  const sharedGlobals = shared.members;

  return (key) => {
    if (!key.startsWith("api.")) return [];
    // https://html.spec.whatwg.org/multipage/workers.html#dom-sharedworkeroptions-extendedlifetime
    if (key === "api.SharedWorker.SharedWorker.options_extendedLifetime_parameter") {
      return [
        {
          kind: "newWithOptions",
          name: "SharedWorker",
          objectArg: { index: 1, hasKeys: ["extendedLifetime"] },
        },
      ];
    }
    const legacyFactory = LEGACY_FACTORY_COMPAT_KEYS.get(key);
    if (legacyFactory) return [{ kind: "newIdent", name: legacyFactory }];

    const [, iface, prop, ...rest] = key.split(".");
    if (rest.length > 0) return [];
    if (prop === undefined) return classifySharedGlobal(key, iface);
    if (iface === prop && !definitions.has(iface)) throw unlisted(key);
    if (iface === prop) return [{ kind: "newIdent", name: iface }];
    if (prop.endsWith(STATIC_SUFFIX))
      return classifyStatic(key, iface, prop.slice(0, -STATIC_SUFFIX.length));

    const member = instanceMembers.get(iface)?.get(prop);
    if (!member && isBehaviorLabel(prop)) return [];
    if (!member) throw unlisted(key);
    if (iface === "Navigator")
      return [{ kind: "member", base: "navigator", prop, ...propertyTraits(member) }];
    if (iface !== "Window")
      return [{ kind: "instanceMember", iface, prop, ...instanceTraits(member) }];
    return [
      { kind: "member", base: "window", prop, ...propertyTraits(member) },
      ...(member.isOperation ? [{ kind: /** @type {const} */ ("callGlobal"), name: prop }] : []),
    ];
  };

  /**
   * An `api.<name>` key is an interface, or a global that windows and workers share. Only the shared
   * globals are names that code can call or read as they are.
   * https://github.com/mdn/browser-compat-data/blob/main/docs/data-guidelines/api.md#global-apis
   *
   * @param {string} key
   * @param {string} name
   * @returns {DescriptorPattern[]}
   */
  function classifySharedGlobal(key, name) {
    const member = sharedGlobals.get(name);
    if (member?.isOperation) return [{ kind: "callGlobal", name }];
    if (member) return [{ kind: "member", base: "window", prop: name, ...propertyTraits(member) }];
    const kind = definitions.get(name)?.kind;
    if (kind !== "interface" && kind !== "namespace") throw unlisted(key);
    return [];
  }

  /**
   * @param {string} key
   * @param {string} base
   * @param {string} prop
   * @returns {DescriptorPattern[]}
   */
  function classifyStatic(key, base, prop) {
    const member = definitions.get(base)?.statics.get(prop);
    if (!member) throw unlisted(key);
    return member.isOperation
      ? [{ kind: "callStatic", base, prop }]
      : [{ kind: "staticMember", base, prop, ...propertyTraits(member) }];
  }
}

/** @param {string} key */
function unlisted(key) {
  return new Error(`Web IDL does not list ${key}. Add its definition to supplement.idl.`);
}
