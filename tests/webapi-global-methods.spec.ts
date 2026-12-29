import { describe, expect, it } from "vitest";
import { lintWithBaseline } from "./helpers";
import { reportingPolicyForCompat } from "./utils/policy";

const customElementKey = "api.CustomElementRegistry.builtin_element_support";

describe.each([
  [
    "document",
    "Document",
    "createElement",
    '"button", { is: "x-button" }',
    "customized-built-in-elements",
    customElementKey,
  ],
  [
    "customElements",
    "CustomElementRegistry",
    "define",
    '"x-button", Fancy, { extends: "button" }',
    "customized-built-in-elements",
    customElementKey,
  ],
  [
    "navigator.serviceWorker",
    "ServiceWorkerContainer",
    "register",
    '"/sw.js", { type: "module" }',
    "js-modules-service-workers",
    "api.ServiceWorker.ecmascript_modules",
  ],
  [
    "navigator.permissions",
    "Permissions",
    "query",
    '{ name: "local-network" }',
    "local-network-access",
    "api.Permissions.permission_local-network",
  ],
])("a method of %s without type information", (receiver, owner, method, args, feature, key) => {
  const available = reportingPolicyForCompat(feature, key);
  const prop = `${receiver}.${method}`;
  const proto = `${owner}.prototype`;
  const call = `${prop}(${args});`;
  const lint = (source: string) =>
    lintWithBaseline(
      source,
      available,
      { sourceType: "module" },
      { includeWebApis: { preset: "safe", only: [feature] } },
    );

  it("keeps the native call when other objects have the same method", async () => {
    for (const code of [
      `const fake = { ${method}() {} }; ${call}`,
      `class App { ${method}() {} } ${call}`,
      `const obj = {}; obj.${method} = fn; ${call}`,
      `function setup(${receiver.split(".")[0]}) { ${prop} = noop; } ${call}`,
      `const p = new Proxy(store, { get: () => fn }); ${call}`,
      `if (flag) ${proto}.${method} = fn; ${call}`,
      `${call} ${prop} = fn;`,
      `function use() { ${call} } app.run(use); ${prop} = fn;`,
      `const saved = ${prop}; ${prop} = fn; ${prop} = saved; ${call}`,
      `${prop} = fn; delete ${prop}; ${call}`,
      `Object.freeze(${proto}); Reflect.set(${receiver}, "${method}", fn); ${call}`,
    ])
      expect(await lint(code), code).toEqual([expect.stringContaining(`Feature ID: ${feature}.`)]);
  });

  it("skips a replacement on the receiver or the prototype that owns the method", async () => {
    for (const before of [
      `const proto = ${proto}; proto.${method} = fn;`,
      `const api = ${receiver}; Object.assign(api, { ${method}: fn });`,
      `const key = "${method[0]}"; ${receiver}[key + "${method.slice(1)}"] = fn;`,
      `function patch(api) { api.${method} = fn; } patch(${receiver});`,
      `Object.defineProperty(Object.getPrototypeOf(${receiver}), "${method}", { value: fn });`,
      `delete ${proto}.${method};`,
      `Reflect.deleteProperty(${proto}, "${method}");`,
      `Object.setPrototypeOf(${receiver}, { ${method}: fn });`,
    ])
      expect(await lint(`${before} ${call}`), before).toEqual([]);
  });
});
