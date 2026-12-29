import { expect, it } from "vitest";
import { lintWithBaseline } from "./helpers";
import {
  compatReportedUnder,
  compatYearPolicyMessage,
  reportingPolicyFor,
  reportingPolicyForCompat,
} from "./utils/policy";
import { lintTypedPrograms, lintTypedSource } from "./utils/typed-fixture";

it.each([
  {
    id: "bigint-math",
    base: "BigInt",
    methods: ["abs", "cbrt", "max", "min", "pow", "sign", "sqrt"],
    key: (name: string) => `javascript.builtins.BigInt.${name}`,
  },
  {
    id: "webrtc-diagnostic-logging",
    base: "RTCPeerConnection",
    methods: ["cancelDiagnosticLogging", "startDiagnosticLogging", "stopDiagnosticLogging"],
    key: (name: string) => `api.RTCPeerConnection.${name}_static`,
  },
])("[$id] checks static methods individually", async ({ id, base, methods, key }) => {
  const available = Math.min(...methods.map((name) => reportingPolicyForCompat(id, key(name))));
  const lint = (code: string, ...ignoreFeatures: string[]) =>
    lintWithBaseline(
      code,
      available,
      {},
      { includeJsBuiltins: true, includeWebApis: true, ignoreFeatures },
    );
  const calls = methods
    .map((name) => {
      const args = base === "BigInt" ? (name === "pow" ? "4n, 2n" : "4n") : "";
      return `${base}.${name}(${args});`;
    })
    .join("\n");
  const expected = methods.map((name) =>
    compatYearPolicyMessage(id, key(name), available, `'${base}.${name}'`),
  );
  await expect(lint(calls)).resolves.toEqual(expected);
  await expect(lint(calls, key(methods[0]))).resolves.toEqual(expected.slice(1));
  await expect(lint(calls, id)).resolves.toEqual([]);
  await expect(lint(`function local(${base}) { ${calls} }`)).resolves.toEqual([]);
  await expect(lint(`${base}.prototype.${methods[0]}(x);`)).resolves.toEqual([]);
  await expect(lint(`${base}.${methods[0]} = shim; ${base}.${methods[0]}(x);`)).resolves.toEqual(
    [],
  );
});

it("[unload] shares a key between the window listener and its handler", async () => {
  const key = "api.Window.unload_event";
  const available = reportingPolicyForCompat("unload", key);
  const code = `addEventListener("unload", run);
    window.onunload = run;
    document.addEventListener("unload", run);
    window.removeEventListener("unload", run);
    function local(window) { window.onunload = run; }`;
  const lint = (...ignoreFeatures: string[]) =>
    lintWithBaseline(code, available, {}, { includeWebApis: true, ignoreFeatures });
  await expect(lint()).resolves.toEqual([
    compatYearPolicyMessage("unload", key, available, "The 'unload' event on Window"),
    compatYearPolicyMessage("unload", key, available, "The 'onunload' member of Window instances"),
  ]);
  await expect(lint(key)).resolves.toEqual([]);
});

it("[referrer-policy] [image-maps] reports a setter and later read only on the DOM receiver", async () => {
  const attributes = [
    ["referrer-policy", "SVGFEImageElement", "referrerPolicy"],
    ["referrer-policy", "SVGImageElement", "referrerPolicy"],
    ["referrer-policy", "SVGScriptElement", "referrerPolicy"],
    ["image-maps", "HTMLAreaElement", "hreflang"],
    ["image-maps", "HTMLAreaElement", "type"],
  ].map(([id, iface, prop]) => ({ id, iface, prop, key: `api.${iface}.${prop}` }));
  const available = Math.min(...attributes.map(({ id, key }) => reportingPolicyForCompat(id, key)));
  // The DOM library may know the receiver before it declares the attribute.
  const programs = attributes.map(
    ({ iface, prop }) =>
      `declare const element: ${iface} & { ${prop}: string };
     declare const local: { ${prop}: string };
     element.${prop} = "";
     element.${prop};
     local.${prop} = "";
     local.${prop};`,
  );
  const results = await lintTypedPrograms(programs, {
    available,
    includeWebApis: { preset: "type-aware", only: ["referrer-policy", "image-maps"] },
  });
  for (const [i, { id, key, iface, prop }] of attributes.entries()) {
    const subject = `The '${prop}' member of ${iface} instances`;
    const expected = compatYearPolicyMessage(id, key, available, subject);
    expect(results[i].map(({ line, message }) => [line, message])).toEqual([
      [3, expected],
      [4, expected],
    ]);
  }
});

it("[tabindex] [textpath] uses the member's feature ID even on a derived SVG element", async () => {
  const members = [
    ["tabindex", "MathMLElement", "tabIndex"],
    ["tabindex", "SVGElement", "tabIndex"],
    ["textpath", "SVGTextPathElement", "href"],
    ["textpath", "SVGTextPathElement", "method"],
    ["textpath", "SVGTextPathElement", "spacing"],
    ["textpath", "SVGTextPathElement", "startOffset"],
  ].map(([id, iface, prop]) => ({ id, iface, prop, key: `api.${iface}.${prop}` }));
  const available = Math.min(...members.map(({ id, key }) => reportingPolicyForCompat(id, key)));
  const code = `declare const math: MathMLElement;
    declare const path: SVGTextPathElement;
    math.tabIndex = 1;
    path.tabIndex = 1;
    path.href;
    path.method;
    path.spacing;
    path.startOffset;`;
  const reports = await lintTypedSource(code, {
    available,
    includeWebApis: { preset: "type-aware", only: ["tabindex", "textpath"] },
    ignoreFeatures: ["mathml", "svg"],
  });
  expect(reports.map(({ message }) => message)).toEqual(
    members.map(({ id, key, iface, prop }) =>
      compatYearPolicyMessage(id, key, available, `The '${prop}' member of ${iface} instances`),
    ),
  );
});

it("[temporal] checks withCalendar on a prototype as well as on an instance", async () => {
  const owners = ["PlainDate", "PlainDateTime", "ZonedDateTime"];
  const key = (name: string) => `javascript.builtins.Temporal.${name}.withCalendar`;
  const available = Math.min(
    ...owners.map((name) => reportingPolicyForCompat("temporal", key(name))),
  );
  const programs = owners.map(
    (name) =>
      `declare const value: Temporal.${name};
     declare const local: { withCalendar(id: string): void };
     value.withCalendar("iso8601");
     Temporal.${name}.prototype.withCalendar;
     Temporal.${name}.prototype.add;
     local.withCalendar("iso8601");
     const prototype = Temporal.${name}.prototype;
     prototype.withCalendar;`,
  );
  const options = {
    available,
    includeJsBuiltins: { preset: "type-aware" as const, only: ["temporal"] },
  };
  const reports = await lintTypedPrograms(programs, options);
  const namespaceReports = compatReportedUnder(
    "temporal",
    "javascript.builtins.Temporal",
    available,
  );
  for (const [i, name] of owners.entries()) {
    const subject = `The 'withCalendar' member of ${name} instances`;
    const expected = compatYearPolicyMessage("temporal", key(name), available, subject);
    const addKey = `javascript.builtins.Temporal.${name}.add`;
    expect(
      reports[i].filter(({ line }) => line < 7).map(({ line }) => line),
      name,
    ).toEqual(compatReportedUnder("temporal", addKey, available) ? [3, 4, 5] : [3, 4]);
    expect(reports[i][0].message).toBe(expected);
    // When the namespace meets the target, only the member can explain either warning.
    if (!namespaceReports) {
      expect(reports[i][1].message).toBe(expected);
      expect(
        reports[i].filter(({ line }) => line >= 7).map(({ line, message }) => [line, message]),
      ).toEqual([[8, expected]]);
    }
  }
  const ignored = await lintTypedPrograms(programs, {
    ...options,
    ignoreFeatures: [key("PlainDate")],
  });
  expect(ignored.map((messages) => messages.some(({ line }) => line === 3))).toEqual([
    false,
    true,
    true,
  ]);
  if (!namespaceReports) expect(ignored[0]).toEqual([]);
});

it("[temporal] reports a direct prototype use only once when the namespace also reports", async () => {
  const available = Math.min(
    reportingPolicyFor("temporal"),
    reportingPolicyForCompat("temporal", "javascript.builtins.Temporal.PlainDate.withCalendar"),
    reportingPolicyForCompat("temporal", "javascript.builtins.Temporal.PlainDate.add"),
  );
  const reports = await lintTypedSource(
    `Temporal.PlainDate.prototype.withCalendar;
     Temporal.PlainDate.prototype.add;
     Temporal;`,
    { available, includeJsBuiltins: { preset: "type-aware", only: ["temporal"] } },
  );
  expect(reports.map(({ line }) => line)).toEqual([1, 2, 3]);
  for (const { message } of reports) expect(message).toMatch(/Feature ID: temporal\.$/);
});
