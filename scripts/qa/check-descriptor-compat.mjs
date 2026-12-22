#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseAll } from "@webref/idl";
import { features as wfFeatures } from "web-features";
import { createEventKeyFinder, parseEventKey } from "../data/classify-events.mjs";
import { REGEXP_ALIASES, TYPED_ARRAYS } from "../data/classify-js-builtins.mjs";
import { classifyWindowMember, LEGACY_FACTORY_COMPAT_KEYS } from "../data/classify-web-apis.mjs";
import { buildWebIdlInstanceMembers, readDefinitions } from "../data/web-idl-members.mjs";

/** @typedef {import("../../src/baseline/types").GeneratedDescriptor} GeneratedDescriptor */
/** @typedef {typeof import("web-features").features} SourceFeatures */

// The one key for these options is named after the behavior, not after a method or an option.
const CUSTOMIZED_BUILT_IN_KEY = "api.CustomElementRegistry.builtin_element_support";
const CUSTOMIZED_BUILT_IN_CALLS = new Set([
  "CustomElementRegistry.define",
  "Document.createElement",
  "Document.createElementNS",
]);

const definitions = readDefinitions(await parseAll());
const instanceMembers = buildWebIdlInstanceMembers(definitions);
const findEventKey = createEventKeyFinder(
  definitions,
  Object.values(wfFeatures).flatMap((f) => (f.kind === "feature" ? (f.compat_features ?? []) : [])),
);

/** @param {string} pathFromRoot @returns {GeneratedDescriptor[]} */
function parseGeneratedDescriptorFile(pathFromRoot) {
  const abs = resolve(process.cwd(), pathFromRoot);
  const src = readFileSync(abs, "utf8");
  const m = src.match(/=\s*(\[[\s\S]*\]);\s*export default /m);
  if (!m) throw new Error(`Failed to parse descriptor array: ${pathFromRoot}`);
  return JSON.parse(m[1]);
}

/** @param {GeneratedDescriptor} desc @param {Set<string>} keys @param {SourceFeatures[string]} feature */
function matchesApiDescriptor(desc, keys, feature) {
  if (!keys.size) return true;
  switch (desc.kind) {
    case "callGlobal":
      return keys.has(`api.${desc.name}`) || keys.has(`api.Window.${desc.name}`);
    case "newIdent":
      return (
        keys.has(`api.${desc.name}.${desc.name}`) ||
        keys.has(`api.${desc.name}`) ||
        [...LEGACY_FACTORY_COMPAT_KEYS].some(([key, name]) => name === desc.name && keys.has(key))
      );
    case "newWithOptions":
      return true;
    case "callStatic":
    case "staticMember":
      return (
        keys.has(`api.${desc.base}.${desc.prop}_static`) ||
        keys.has(`api.${desc.base}.${desc.prop}`)
      );
    case "event":
      return findEventKey(desc.iface, desc.type) === desc.compatKey;
    case "member":
      if (desc.base === "window") {
        return keys.has(`api.Window.${desc.prop}`) || keys.has(`api.${desc.prop}`);
      }
      if (desc.base === "navigator") {
        return keys.has(`api.Navigator.${desc.prop}`);
      }
      return keys.has(`api.${desc.base}.${desc.prop}`);
    case "instanceMember":
      return (
        keys.has(`api.${desc.iface}.${desc.prop}`) ||
        (desc.prop.startsWith("on") &&
          !!instanceMembers.get(desc.iface)?.has(desc.prop) &&
          findEventKey(desc.iface, desc.prop.slice(2)) === desc.compatKey)
      );
    case "callMemberWithArgs":
      if (keys.has(CUSTOMIZED_BUILT_IN_KEY)) {
        return CUSTOMIZED_BUILT_IN_CALLS.has(`${desc.iface}.${desc.prop}`);
      }
      if ("group" in feature && feature.group?.includes("webgl-extensions")) {
        return (
          desc.iface === "WebGLRenderingContextBase" &&
          ((desc.prop === "getExtension" && !desc.viaCall) ||
            (desc.prop === "includes" && desc.viaCall?.prop === "getSupportedExtensions")) &&
          desc.stringArg?.index === 0 &&
          desc.stringArg.values.length === 1 &&
          keys.has(`api.${desc.stringArg.values[0]}`)
        );
      }
      return [...keys].some((key) =>
        key.startsWith(`api.${desc.iface}.${desc.viaCall?.prop ?? desc.prop}.`),
      );
    default:
      return true;
  }
}

/** @param {string} owner @param {string} prop */
function builtinMemberKeys(owner, prop) {
  const name = (owner === "RegExp" && REGEXP_ALIASES.get(prop)) || prop;
  const owners = TYPED_ARRAYS.includes(owner) ? [owner, "TypedArray"] : [owner];
  return owners.map((base) => `javascript.builtins.${base}.${name}`);
}

/** @param {GeneratedDescriptor} desc @param {Set<string>} keys */
function matchesJsbiDescriptor(desc, keys) {
  if (!keys.size) return true;
  /** @param {string} k */
  const hasKey = (k) => keys.has(k);
  switch (desc.kind) {
    case "newMember":
      return (
        hasKey(`javascript.builtins.${desc.base}.${desc.prop}`) ||
        hasKey(`javascript.builtins.${desc.base}.${desc.prop}.${desc.prop}`)
      );
    case "callStatic":
    case "staticMember":
    case "member":
      // An inherited static method can be older than the constructor it is called on.
      return (
        builtinMemberKeys(desc.base, desc.prop).some(hasKey) ||
        hasKey(`javascript.builtins.${desc.base}`)
      );
    case "newIdent":
      return (
        hasKey(`javascript.builtins.${desc.name}.${desc.name}`) ||
        hasKey(`javascript.builtins.${desc.name}`)
      );
    case "newWithOptions":
      return true;
    case "instanceMember": {
      if (builtinMemberKeys(desc.iface, desc.prop).some(hasKey)) return true;
      for (const key of keys) {
        if (key.endsWith(`.${desc.iface}.${desc.prop}`)) return true;
      }
      return false;
    }
    case "callMemberWithArgs":
      return true;
    default:
      return true;
  }
}

/**
 * Validate ownership and the selected compatibility key, not another member in the same feature.
 * Composite option patterns are explicit, reviewed mappings in manual-descriptors.mjs.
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
  // A future web-features update must review every new Window member's kind.
  for (const feature of Object.values(wfFeatures)) {
    if (feature.kind !== "feature") continue;
    for (const key of feature.compat_features ?? []) {
      const parts = key.split(".");
      if (
        parts.length === 3 &&
        parts[0] === "api" &&
        parts[1] === "Window" &&
        !parseEventKey(key)
      ) {
        if (!classifyWindowMember(parts[2])) {
          throw new Error(
            `Unreviewed Window compat key: ${key}; classify it in classify-web-apis.mjs`,
          );
        }
      }
    }
  }

  const api = parseGeneratedDescriptorFile("src/baseline/data/descriptors.api.ts");
  const jsbi = parseGeneratedDescriptorFile("src/baseline/data/descriptors.jsbi.ts");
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
  console.log(`[check:descriptor-compat] OK (api=${api.length}, jsbi=${jsbi.length})`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
