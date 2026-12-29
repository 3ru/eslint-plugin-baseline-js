#!/usr/bin/env node
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { features as wfFeatures } from "web-features";
import { LEGACY_FACTORY_COMPAT_KEYS } from "../data/classify-web-apis.mjs";
import { manualApi, manualJsbi } from "../data/manual-descriptors.mjs";
import {
  buildWebIdlInstanceMembers,
  lineageOf,
  loadWebIdl,
  readDefinitions,
} from "../data/web-idl-members.mjs";
import { REGEXP_PROPERTIES, TYPED_ARRAYS } from "./key-uses.mjs";
import { readLibraryEvents } from "./library-events.mjs";
import { readDescriptors } from "./read-descriptors.mjs";

/** @typedef {import("../../src/baseline/types").GeneratedDescriptor} GeneratedDescriptor */
/** @typedef {typeof import("web-features").features} SourceFeatures */

const definitions = readDefinitions(await loadWebIdl());
const instanceMembers = buildWebIdlInstanceMembers(definitions);
const libraryEvents = readLibraryEvents();
const everyKey = new Set(
  Object.values(wfFeatures).flatMap((f) => (f.kind === "feature" ? (f.compat_features ?? []) : [])),
);

/**
 * An event of an element also reaches its document and its window.
 * https://dom.spec.whatwg.org/#concept-event-dispatch
 *
 * @type {ReadonlyMap<string, readonly string[]>}
 */
const PASSED_BY = new Map([
  ["Document", ["Element"]],
  ["Window", ["Document", "Element"]],
]);

/**
 * The key for an event that TypeScript's library declares: the one of the nearest interface. The
 * descriptors come from Web IDL. A document or a window counts for the events that pass by if it has
 * an `on` attribute for them.
 *
 * @param {string} iface @param {string} type
 */
function libraryEventKey(iface, type) {
  const { types, handled } = libraryEvents.get(iface) ?? {};
  if (!types?.has(type)) return;
  return [iface, ...((handled?.has(type) && PASSED_BY.get(iface)) || [])]
    .flatMap((name) => libraryEvents.get(name)?.lineage ?? [])
    .map((name) => `api.${name}.${type}_event`)
    .find((key) => everyKey.has(key));
}

/** @param {string} iface @param {string} type @param {string} compatKey */
function matchesEvent(iface, type, compatKey) {
  const key = libraryEventKey(iface, type);
  if (key) return key === compatKey;
  return [...lineageOf(definitions, iface), ...(PASSED_BY.get(iface) ?? [])].some(
    (name) => compatKey === `api.${name}.${type}_event`,
  );
}

/**
 * The listeners and handlers that TypeScript's library declares and no descriptor covers, although
 * the data has a key for the event.
 *
 * @param {ReadonlyArray<GeneratedDescriptor>} descs
 */
export function findUncoveredEvents(descs) {
  const described = new Set(
    descs.flatMap((desc) => {
      if (desc.kind === "event") return `${desc.iface} ${desc.type} ${desc.compatKey}`;
      return desc.kind === "instanceMember" ? `${desc.iface} ${desc.prop} ${desc.compatKey}` : [];
    }),
  );
  return [...libraryEvents].flatMap(([iface, { types, handled, lineage }]) =>
    [...types].flatMap((type) => {
      const key = libraryEventKey(iface, type);
      const uses = key ? [type, ...(handled.has(type) ? [`on${type}`] : [])] : [];
      return uses
        .filter((use) => !lineage.some((name) => described.has(`${name} ${use} ${key}`)))
        .map((use) => `${iface} ${use}`);
    }),
  );
}

/** @param {string} iface @param {string} prop */
function definesMember(iface, prop) {
  return !!instanceMembers.get(iface)?.has(prop);
}

/** Whether manual-descriptors.mjs has the pattern with its key. @param {GeneratedDescriptor} desc */
function isReviewed(desc) {
  return [...manualApi, ...manualJsbi].some((row) => isDeepStrictEqual(row, desc));
}

/**
 * Whether a key such as `api.Meter.Meter.options_scale_parameter` names the constructor and the
 * option of a pattern, whatever the value of the option is.
 *
 * @param {import("../../src/baseline/types").NewWithOptionsDescriptor & { compatKey: string }} desc
 * @param {string} prefix
 */
function namesOption({ name, compatKey, objectArg }, prefix) {
  const owner = `${prefix}${name}.${name?.split(".").at(-1)}.`;
  if (!compatKey.startsWith(owner)) return false;
  const key = /^(?:options_parameter\.)?options_(\w+)_parameter$/.exec(
    compatKey.slice(owner.length),
  )?.[1];
  if (!key) return false;
  // SharedWorker, Error and the Intl constructors take their options second.
  // Error installs a cause even when its value is undefined.
  return isDeepStrictEqual(
    objectArg,
    key === "cause" ? { index: 1, keyValues: [{ key }] } : { index: 1, hasKeys: [key] },
  );
}

/** @param {GeneratedDescriptor} desc @param {Set<string>} keys @param {SourceFeatures[string]} feature */
function matchesApiDescriptor(desc, keys, feature) {
  if (!keys.size) return true;
  if ((desc.kind === "callGlobal" || desc.kind === "newIdent") && desc.name?.includes("."))
    return false;
  switch (desc.kind) {
    case "callGlobal":
      if (desc.objectArg) return isReviewed(desc);
      return keys.has(`api.${desc.name}`) || keys.has(`api.Window.${desc.name}`);
    case "newIdent":
      return (
        keys.has(`api.${desc.name}.${desc.name}`) ||
        keys.has(`api.${desc.name}`) ||
        [...LEGACY_FACTORY_COMPAT_KEYS].some(([key, name]) => name === desc.name && keys.has(key))
      );
    case "newWithOptions":
      return namesOption(desc, "api.") || isReviewed(desc);
    case "callStatic":
    case "staticMember": {
      // An unqualified key can also describe a behavior, such as ClipboardItem.type_web.
      const member = definitions.get(desc.base)?.statics.get(desc.prop);
      const key = `api.${desc.base}.${desc.prop}`;
      return (
        member?.isOperation === (desc.kind === "callStatic") &&
        (keys.has(`${key}_static`) || keys.has(key))
      );
    }
    case "event":
      return matchesEvent(desc.iface, desc.type, desc.compatKey);
    case "member":
      return desc.base === "window"
        ? definesMember("Window", desc.prop) &&
            (keys.has(`api.Window.${desc.prop}`) || keys.has(`api.${desc.prop}`))
        : definesMember("Navigator", desc.prop) && keys.has(`api.Navigator.${desc.prop}`);
    case "instanceMember":
      return (
        definesMember(desc.iface, desc.prop) &&
        (keys.has(`api.${desc.iface}.${desc.prop}`) ||
          (desc.prop.startsWith("on") &&
            matchesEvent(desc.iface, desc.prop.slice(2), desc.compatKey)))
      );
    case "awaitedMember":
      return (
        !!instanceMembers.get(desc.iface)?.get(desc.method)?.isOperation &&
        keys.has(`api.${desc.iface}.${desc.method}.${desc.prop}_return_property`) &&
        isReviewed(desc)
      );
    case "callMemberWithArgs": {
      if ("group" in feature && feature.group?.includes("webgl-extensions")) {
        const { featureId, compatKey, kind, iface, prop, stringArg, ...path } = desc;
        return (
          iface === "WebGLRenderingContextBase" &&
          ((prop === "getExtension" && isDeepStrictEqual(path, {})) ||
            (prop === "includes" &&
              isDeepStrictEqual(path, { viaCall: { prop: "getSupportedExtensions" } }))) &&
          isDeepStrictEqual(stringArg, { index: 0, values: [compatKey.slice("api.".length)] })
        );
      }
      // A method may select several capabilities. Check the whole reviewed argument and
      // receiver path, then independently verify that the operations exist in Web IDL.
      const { viaMember } = desc;
      return (
        isReviewed(desc) &&
        !!instanceMembers.get(desc.iface)?.get(desc.prop)?.isOperation &&
        (!viaMember || viaMember.ifaces.every((iface) => definesMember(iface, viaMember.prop)))
      );
    }
    default:
      return false;
  }
}

/** Inherited static methods whose own key is older than the constructor they are called on. */
const DATED_BY_CONSTRUCTOR = new Set(["Float16Array.from", "Float16Array.of"]);

/** @param {string} owner @param {string} prop */
function builtinMemberKeys(owner, prop) {
  const [name = prop] =
    owner === "RegExp"
      ? ([...REGEXP_PROPERTIES].find(([, properties]) => properties.includes(prop)) ?? [])
      : [];
  const owners = TYPED_ARRAYS.includes(owner) ? [owner, "TypedArray"] : [owner];
  const keys = owners.map((base) => `javascript.builtins.${base}.${name}`);
  if (DATED_BY_CONSTRUCTOR.has(`${owner}.${prop}`)) keys.push(`javascript.builtins.${owner}`);
  return keys;
}

/** @param {GeneratedDescriptor} desc @param {Set<string>} keys */
function matchesJsbiDescriptor(desc, keys) {
  if (!keys.size) return true;
  /** @param {string} k */
  const hasKey = (k) => keys.has(k);
  // These labels describe an argument. They never name a member, even on the right owner.
  if (/\.symbol_as_(?:keys|target)$/.test(desc.compatKey)) return isReviewed(desc);
  if (/\.options_\w+_parameter$/.test(desc.compatKey) && desc.kind !== "newWithOptions")
    return false;
  switch (desc.kind) {
    case "newMember":
      return (
        hasKey(`javascript.builtins.${desc.base}.${desc.prop}`) ||
        hasKey(`javascript.builtins.${desc.base}.${desc.prop}.${desc.prop}`)
      );
    case "callStatic":
    case "staticMember":
    case "member":
      return builtinMemberKeys(desc.base, desc.prop).some(hasKey);
    case "newIdent":
      if (desc.weakSymbol) return false;
      if (desc.withoutArguments) {
        const { name } = desc;
        return hasKey(`javascript.builtins.${name}.${name}.constructor_without_parameters`);
      }
      return (
        hasKey(`javascript.builtins.${desc.name}.${desc.name}`) ||
        hasKey(`javascript.builtins.${desc.name}`)
      );
    case "newWithOptions":
      return namesOption(desc, "javascript.builtins.") || isReviewed(desc);
    case "instanceMember": {
      if (builtinMemberKeys(desc.iface, desc.prop).some(hasKey)) return true;
      for (const key of keys) {
        if (key.endsWith(`.${desc.iface}.${desc.prop}`)) return true;
      }
      return false;
    }
    case "callMemberWithArgs":
      return isReviewed(desc);
    default:
      return false;
  }
}

/**
 * Validate ownership and the selected compatibility key, not another member in the same feature.
 * A pattern whose key does not name it must be a row of manual-descriptors.mjs.
 * @param {ReadonlyArray<GeneratedDescriptor>} descs
 * @param {SourceFeatures} features
 * @param {"api." | "javascript.builtins."} keyPrefix
 */
export function checkDescriptors(descs, features, keyPrefix) {
  const matcher = keyPrefix === "api." ? matchesApiDescriptor : matchesJsbiDescriptor;
  const problems = [];
  for (const d of descs) {
    if (!d?.featureId || !d?.kind) {
      problems.push({ featureId: d?.featureId, descriptor: d, reason: "invalid-descriptor" });
      continue;
    }
    const feature = features[d.featureId];
    if (!feature || !("compat_features" in feature)) {
      problems.push({
        featureId: d.featureId,
        descriptor: d,
        reason: "feature-not-found-in-web-features",
      });
      continue;
    }
    const keySet = new Set(feature.compat_features ?? []);
    if (typeof d.compatKey !== "string" || !d.compatKey) {
      problems.push({
        featureId: d.featureId,
        descriptor: d,
        reason: "missing-compat-key",
      });
      continue;
    }
    if (!d.compatKey.startsWith(keyPrefix)) {
      problems.push({
        featureId: d.featureId,
        descriptor: d,
        reason: "compat-key-outside-namespace",
      });
      continue;
    }
    if (!keySet.has(d.compatKey)) {
      problems.push({
        featureId: d.featureId,
        descriptor: d,
        reason: "compat-key-not-in-feature",
      });
      continue;
    }
    if (!matcher(d, new Set([d.compatKey]), feature)) {
      problems.push({
        featureId: d.featureId,
        descriptor: d,
        reason: "no-compat-key-match",
      });
    }
  }
  return problems;
}

function main() {
  const api = readDescriptors("api");
  const jsbi = readDescriptors("jsbi");
  const all = [
    ...checkDescriptors(api, wfFeatures, "api."),
    ...checkDescriptors(jsbi, wfFeatures, "javascript.builtins."),
  ];
  if (all.length > 0) {
    console.error("[check:descriptor-compat] Found descriptor/compat mismatches:");
    for (const p of all.slice(0, 50)) {
      console.error(`- ${p.featureId} (${p.reason}) :: ${JSON.stringify(p.descriptor)}`);
    }
    if (all.length > 50) console.error(`...and ${all.length - 50} more.`);
    process.exitCode = 1;
    return;
  }
  const uncovered = findUncoveredEvents(api);
  if (uncovered.length > 0) {
    console.error(`[check:descriptor-compat] No descriptor for: ${uncovered.join(", ")}`);
    process.exitCode = 1;
    return;
  }
  console.log(`[check:descriptor-compat] OK (api=${api.length}, jsbi=${jsbi.length})`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
