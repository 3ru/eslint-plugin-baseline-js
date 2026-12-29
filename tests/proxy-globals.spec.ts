import { describe, expect, it } from "vitest";
import { expectNativeCallsInScript, nativeLines } from "./utils/native-calls";
import { reportingPolicyFor } from "./utils/policy";
import { lintTypedPrograms } from "./utils/typed-fixture";

const feature = "url-canparse";
const call = 'URL.canParse("https://example.org");';
const native = `${call} // native`;

describe("a proxy installed as a global", () => {
  const programs = [
    `globalThis.URL = new Proxy(URL, {});\n${native}`,
    `globalThis.URL = new Proxy(URL, { get: Reflect.get });\n${native}`,
    `globalThis.URL = new Proxy(URL, { get(t, k, r) { return Reflect.get(t, k, r); } });\n${native}`,
    `globalThis.URL = new Proxy(URL, { get() { return () => false; } });\n${call}`,
    `globalThis.URL = new Proxy(URL, { get(t) { return t.parse; } });\n${call}`,
    `globalThis.URL = new Proxy(URL, { get(t, k) { return Reflect.get(Math, k); } });\n${call}`,
    `URL.canParse = () => false; globalThis.URL = new Proxy(URL, { get: Reflect.get });\n${call}`,
    `globalThis.URL = new Proxy(URL, { get: Reflect.get }); URL.canParse = () => false;\n${call}`,
  ];

  it.each([
    ...programs,
    `window.URL = new Proxy(URL, { get(t, k) { return t[k]; } });\n${native}`,
    `window.URL = new Proxy({ canParse: () => true }, { get: Reflect.get });\n${call}`,
    `window.URL = new Proxy(Math, { get: Reflect.get });\n${call}`,
    `window.URL = new Proxy(URL, { get(t, k) { return t[k] && (() => false); } });\n${call}`,
    `window.URL = new Proxy(URL, { get: Reflect.get }); delete URL.canParse;\n${call}`,
    `const Reflect = { get() { return () => false; } }; window.URL = new Proxy(URL, { get: Reflect.get });\n${call}`,
    `window.URL = new Proxy(URL, handler);\n${call}`,
    `window.URL = new Proxy(URL, { get: handler });\n${call}`,
    `const { proxy, revoke } = Proxy.revocable(URL, {}); revoke(); window.URL = new Proxy(proxy, { get: Reflect.get });\n${call}`,
  ])("checks what the get trap returns without types: %s", (source) => {
    expectNativeCallsInScript(feature, source);
  });

  it("checks what the get trap returns with types", async () => {
    const sources = [
      ...programs,
      `globalThis.URL = new Proxy(URL, { get(t, k) { return (t as any)[k]; } });\n${native}`,
    ];
    const results = await lintTypedPrograms(sources, {
      available: reportingPolicyFor(feature),
      includeWebApis: { preset: "type-aware", only: [feature] },
    });
    for (const [index, messages] of results.entries()) {
      const reports = messages.filter(({ message }) => message.includes(`Feature ID: ${feature}.`));
      expect(
        reports.map(({ line }) => line),
        sources[index],
      ).toEqual(nativeLines(sources[index]));
    }
  });

  it("keeps a forwarded standalone rule's member", () => {
    expectNativeCallsInScript(
      "math-sum-precise",
      "globalThis.Math = new Proxy(Math, { get: Reflect.get });\nMath.sumPrecise([1]); // native",
    );
  });
});
