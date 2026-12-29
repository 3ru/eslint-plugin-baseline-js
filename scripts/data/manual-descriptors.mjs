/** @typedef {import("../../src/baseline/types").GeneratedDescriptor} GeneratedDescriptor */

// https://wicg.github.io/local-network-access/#fetch-api
const targetAddressSpace = {
  index: 1,
  keyValues: [{ key: "targetAddressSpace", values: ["public", "local", "loopback"] }],
};

// https://drafts.csswg.org/cssom-view-1/#scrolling
// Both overloads return Promise<ScrollResult>. Only Element has scrollIntoView().
/** @param {"Window" | "Element"} iface @returns {GeneratedDescriptor[]} */
function scrollPromises(iface) {
  const methods = ["scroll", "scrollBy", "scrollTo"];
  if (iface === "Element") methods.push("scrollIntoView");
  return methods.map((prop) => ({
    featureId: "scroll-promises",
    compatKey: `api.${iface}.${prop}.returns_promise`,
    kind: "callMemberWithArgs",
    iface,
    ...(iface === "Window" ? { globals: ["window", "self"] } : {}),
    prop,
    promiseResult: true,
  }));
}

/** @type {GeneratedDescriptor[]} */
export const manualApi = [
  // https://html.spec.whatwg.org/multipage/interaction.html#dom-focus
  // A call that sets both options gets one report. Check preventScroll first.
  {
    featureId: "focus-events",
    kind: "callMemberWithArgs",
    iface: "HTMLElement",
    prop: "focus",
    objectArg: { index: 0, knownDefinedKeys: ["preventScroll"] },
    compatKey: "api.HTMLElement.focus.options_preventScroll_parameter",
  },
  {
    featureId: "focus-events",
    kind: "callMemberWithArgs",
    iface: "HTMLElement",
    prop: "focus",
    objectArg: { index: 0, knownDefinedKeys: ["focusVisible"] },
    compatKey: "api.HTMLElement.focus.options_focusVisible_parameter",
  },
  {
    featureId: "customized-built-in-elements",
    kind: "callMemberWithArgs",
    iface: "CustomElementRegistry",
    globals: ["customElements"],
    prop: "define",
    objectArg: {
      index: 2,
      nameKeys: ["extends"],
    },
    compatKey: "api.CustomElementRegistry.builtin_element_support",
  },
  {
    featureId: "customized-built-in-elements",
    kind: "callMemberWithArgs",
    iface: "Document",
    globals: ["document"],
    prop: "createElement",
    objectArg: {
      index: 1,
      nameKeys: ["is"],
    },
    compatKey: "api.CustomElementRegistry.builtin_element_support",
  },
  {
    featureId: "customized-built-in-elements",
    kind: "callMemberWithArgs",
    iface: "Document",
    globals: ["document"],
    prop: "createElementNS",
    objectArg: {
      index: 2,
      nameKeys: ["is"],
    },
    compatKey: "api.CustomElementRegistry.builtin_element_support",
  },
  {
    featureId: "canvas-2d-alpha",
    kind: "callMemberWithArgs",
    iface: "HTMLCanvasElement",
    prop: "getContext",
    stringArg: {
      index: 0,
      values: ["2d"],
    },
    objectArg: {
      index: 1,
      hasKeys: ["alpha"],
    },
    compatKey: "api.HTMLCanvasElement.getContext.2d_context.options_alpha_parameter",
  },
  {
    featureId: "canvas-2d-desynchronized",
    kind: "callMemberWithArgs",
    iface: "HTMLCanvasElement",
    prop: "getContext",
    stringArg: {
      index: 0,
      values: ["2d"],
    },
    objectArg: {
      index: 1,
      hasKeys: ["desynchronized"],
    },
    compatKey: "api.HTMLCanvasElement.getContext.2d_context.options_desynchronized_parameter",
  },
  {
    featureId: "canvas-2d-willreadfrequently",
    kind: "callMemberWithArgs",
    iface: "HTMLCanvasElement",
    prop: "getContext",
    stringArg: {
      index: 0,
      values: ["2d"],
    },
    objectArg: {
      index: 1,
      hasKeys: ["willReadFrequently"],
    },
    compatKey: "api.HTMLCanvasElement.getContext.2d_context.options_willReadFrequently_parameter",
  },
  {
    featureId: "canvas-2d-color-management",
    kind: "callMemberWithArgs",
    iface: "HTMLCanvasElement",
    prop: "getContext",
    stringArg: {
      index: 0,
      values: ["2d"],
    },
    objectArg: {
      index: 1,
      keyValues: [
        {
          key: "colorSpace",
          values: ["display-p3", "srgb"],
        },
      ],
    },
    compatKey: "api.HTMLCanvasElement.getContext.2d_context.options_colorSpace_parameter",
  },
  {
    featureId: "webgl-desynchronized",
    kind: "callMemberWithArgs",
    iface: "HTMLCanvasElement",
    prop: "getContext",
    stringArg: {
      index: 0,
      values: ["webgl", "experimental-webgl"],
    },
    objectArg: {
      index: 1,
      hasKeys: ["desynchronized"],
    },
    compatKey: "api.HTMLCanvasElement.getContext.webgl_context.options_desynchronized_parameter",
  },
  {
    featureId: "webgl2-desynchronized",
    kind: "callMemberWithArgs",
    iface: "HTMLCanvasElement",
    prop: "getContext",
    stringArg: {
      index: 0,
      values: ["webgl2"],
    },
    objectArg: {
      index: 1,
      hasKeys: ["desynchronized"],
    },
    compatKey: "api.HTMLCanvasElement.getContext.webgl2_context.options_desynchronized_parameter",
  },
  // https://w3c.github.io/clipboard-apis/#optional-data-types-x
  // The constructor takes a record of representations before the optional dictionary.
  {
    featureId: "clipboard-svg",
    compatKey: "api.ClipboardItem.type_image_svg_xml",
    kind: "newWithOptions",
    name: "ClipboardItem",
    objectArg: { index: 0, clipboardType: "image/svg+xml" },
  },
  {
    featureId: "clipboard-custom-format",
    compatKey: "api.ClipboardItem.type_web",
    kind: "newWithOptions",
    name: "ClipboardItem",
    objectArg: { index: 0, clipboardType: "web" },
  },
  // https://w3c.github.io/clipboard-apis/#dictdef-clipboardunsanitizedformats
  // The request is visible even when the browser will deny permission.
  {
    featureId: "clipboard-unsanitized-formats",
    compatKey: "api.Clipboard.read.formats_unsanitized_parameter",
    kind: "callMemberWithArgs",
    iface: "Clipboard",
    globals: ["navigator.clipboard"],
    prop: "read",
    objectArg: { index: 0, arrayIncludes: { key: "unsanitized", value: "text/html" } },
  },
  // https://github.com/whatwg/cookiestore/pull/274
  // These historical properties have keys only for get(). The CookieListItem dictionary is
  // also used by getAll() and change events, and no longer declares them.
  ...["domain", "expires", "path", "sameSite", "secure"].map(
    /** @returns {GeneratedDescriptor} */ (prop) => ({
      featureId: "cookie-store-get-metadata",
      compatKey: `api.CookieStore.get.${prop}_return_property`,
      kind: "awaitedMember",
      iface: "CookieStore",
      globals: ["cookieStore"],
      method: "get",
      prop,
      typedOnly: true,
    }),
  ),
  // https://w3c.github.io/reporting/#dom-reportingobserveroptions-types
  // types is a sequence. Each distinct report type has its own compatibility key.
  ...[
    ["connection-allowlists", "connection-allowlist"],
    ["reporting-coep-violations", "coep"],
    ["reporting-csp-violations", "csp-violation"],
    ["reporting-deprecation", "deprecation"],
    ["reporting-integrity-violations", "integrity-violation"],
    ["reporting-interventions", "intervention"],
    ["reporting-permissions-policy-violations", "permissions-policy-violation"],
  ].map(
    /** @returns {GeneratedDescriptor} */ ([featureId, value]) => ({
      featureId,
      compatKey: `api.ReportingObserver.ReportingObserver.options_parameter.types_property.${value}`,
      kind: "newWithOptions",
      name: "ReportingObserver",
      objectArg: { index: 1, arrayIncludes: { key: "types", value } },
    }),
  ),
  // https://fetch.spec.whatwg.org/#requestinit
  // https://w3c.github.io/webappsec-referrer-policy/#referrer-policy
  // Only fetch() has a compatibility key for the referrerPolicy option.
  {
    featureId: "fetch",
    compatKey: "api.fetch.options_parameter.referrerPolicy",
    kind: "callGlobal",
    name: "fetch",
    objectArg: {
      index: 1,
      keyValues: [
        {
          key: "referrerPolicy",
          values: [
            "",
            "no-referrer",
            "no-referrer-when-downgrade",
            "same-origin",
            "origin",
            "strict-origin",
            "origin-when-cross-origin",
            "strict-origin-when-cross-origin",
            "unsafe-url",
          ],
        },
      ],
    },
  },
  {
    featureId: "fetch",
    compatKey: "api.fetch.options_parameter.keepalive",
    kind: "callGlobal",
    name: "fetch",
    objectArg: { index: 1, knownDefinedKeys: ["keepalive"] },
  },
  {
    featureId: "fetch",
    compatKey: "api.Request.Request.options_parameter.keepalive",
    kind: "newWithOptions",
    name: "Request",
    objectArg: { index: 1, knownDefinedKeys: ["keepalive"] },
  },
  {
    featureId: "fetch-priority",
    compatKey: "api.fetch.options_parameter.priority",
    kind: "callGlobal",
    name: "fetch",
    objectArg: { index: 1, keyValues: [{ key: "priority", values: ["high", "low", "auto"] }] },
  },
  {
    featureId: "fetch-priority",
    compatKey: "api.Request.Request.options_parameter.priority",
    kind: "newWithOptions",
    name: "Request",
    objectArg: { index: 1, keyValues: [{ key: "priority", values: ["high", "low", "auto"] }] },
  },
  {
    featureId: "local-network-access",
    compatKey: "api.fetch.options_parameter.targetAddressSpace",
    kind: "callGlobal",
    name: "fetch",
    objectArg: targetAddressSpace,
  },
  {
    featureId: "local-network-access",
    compatKey: "api.Request.Request.options_parameter.targetAddressSpace",
    kind: "newWithOptions",
    name: "Request",
    objectArg: targetAddressSpace,
  },
  // https://wicg.github.io/local-network-access/#permissions
  // The older name and the narrower permission have separate compatibility keys.
  {
    featureId: "local-network-access",
    compatKey: "api.Permissions.permission_local-network-access",
    kind: "callMemberWithArgs",
    iface: "Permissions",
    globals: ["navigator.permissions"],
    prop: "query",
    objectArg: { index: 0, keyValues: [{ key: "name", values: ["local-network-access"] }] },
  },
  {
    featureId: "local-network-access",
    compatKey: "api.Permissions.permission_local-network",
    kind: "callMemberWithArgs",
    iface: "Permissions",
    globals: ["navigator.permissions"],
    prop: "query",
    objectArg: { index: 0, keyValues: [{ key: "name", values: ["local-network"] }] },
  },
  {
    featureId: "js-modules-workers",
    compatKey: "api.Worker.Worker.ecmascript_modules",
    kind: "newWithOptions",
    name: "Worker",
    objectArg: {
      index: 1,
      keyValues: [
        {
          key: "type",
          values: ["module"],
        },
      ],
    },
  },
  // Service workers take the script type at registration, not in a Worker constructor.
  // https://w3c.github.io/ServiceWorker/#dom-serviceworkercontainer-register
  {
    featureId: "js-modules-service-workers",
    compatKey: "api.ServiceWorker.ecmascript_modules",
    kind: "callMemberWithArgs",
    iface: "ServiceWorkerContainer",
    globals: ["navigator.serviceWorker"],
    prop: "register",
    objectArg: { index: 1, keyValues: [{ key: "type", values: ["module"] }] },
  },
  // https://drafts.csswg.org/cssom-view/#dom-scrollintoviewoptions-container
  {
    featureId: "scroll-into-view-container",
    compatKey: "api.Element.scrollIntoView.options_parameter.container_option",
    kind: "callMemberWithArgs",
    iface: "Element",
    prop: "scrollIntoView",
    objectArg: { index: 0, keyValues: [{ key: "container", values: ["nearest", "all"] }] },
  },
  ...scrollPromises("Window"),
  ...scrollPromises("Element"),
  {
    featureId: "js-modules-shared-workers",
    compatKey: "api.SharedWorker.SharedWorker.ecmascript_modules",
    kind: "newWithOptions",
    name: "SharedWorker",
    objectArg: {
      index: 1,
      keyValues: [
        {
          key: "type",
          values: ["module"],
        },
      ],
    },
  },
  {
    featureId: "transformstream-transformer-cancel",
    kind: "newWithOptions",
    name: "TransformStream",
    objectArg: {
      index: 0,
      hasKeys: ["cancel"],
    },
    compatKey: "api.TransformStream.TransformStream.transformer_cancel",
  },
  // https://gpuweb.github.io/gpuweb/#subgroups
  // An ordinary Set<string> also fits GPUSupportedFeatures, so require the WebGPU property.
  {
    featureId: "webgpu-subgroups",
    kind: "callMemberWithArgs",
    iface: "GPUSupportedFeatures",
    viaMember: { prop: "features", ifaces: ["GPUAdapter", "GPUDevice"] },
    prop: "has",
    stringArg: { index: 0, values: ["subgroups"] },
    compatKey: "api.GPUSupportedFeatures.feature_subgroups",
  },
  {
    featureId: "ext-srgb",
    kind: "callMemberWithArgs",
    iface: "WebGLRenderingContextBase",
    prop: "getExtension",
    stringArg: {
      index: 0,
      values: ["EXT_sRGB"],
    },
    compatKey: "api.EXT_sRGB",
  },
  {
    featureId: "ext-srgb",
    kind: "callMemberWithArgs",
    iface: "WebGLRenderingContextBase",
    prop: "includes",
    stringArg: {
      index: 0,
      values: ["EXT_sRGB"],
    },
    viaCall: {
      prop: "getSupportedExtensions",
    },
    compatKey: "api.EXT_sRGB",
  },
];

/**
 * Built-ins that TypeScript's library does not declare, and options whose key does not name the
 * property.
 *
 * @type {GeneratedDescriptor[]}
 */
export const manualJsbi = [
  ...["abs", "cbrt", "max", "min", "pow", "sign", "sqrt"].map((prop) => ({
    featureId: "bigint-math",
    compatKey: `javascript.builtins.BigInt.${prop}`,
    kind: /** @type {const} */ ("callStatic"),
    base: "BigInt",
    prop,
  })),
  // https://tc39.es/ecma262/#sec-canbeheldweakly
  // WeakMap and WeakSet call their insertion methods for each entry of the iterable.
  ...["WeakMap", "WeakSet"].flatMap(
    /** @returns {GeneratedDescriptor[]} */ (name) => {
      const featureId = name.toLowerCase();
      const compatKey = `javascript.builtins.${name}.symbol_as_keys`;
      const map = name === "WeakMap";
      return [
        { featureId, compatKey, kind: "newIdent", name, weakSymbol: map ? "entries" : "values" },
        {
          featureId,
          compatKey,
          kind: "callMemberWithArgs",
          iface: name,
          prop: map ? "set" : "add",
          weakSymbolArgs: [0],
        },
      ];
    },
  ),
  {
    featureId: "weak-references",
    compatKey: "javascript.builtins.WeakRef.WeakRef.symbol_as_target",
    kind: "newIdent",
    name: "WeakRef",
    weakSymbol: "target",
  },
  // register checks both the target and the unregister token, but keeps the held value strongly.
  ...["register", "unregister"].map(
    /** @returns {GeneratedDescriptor} */ (prop) => ({
      featureId: "weak-references",
      compatKey: `javascript.builtins.FinalizationRegistry.${prop}.symbol_as_target`,
      kind: "callMemberWithArgs",
      iface: "FinalizationRegistry",
      prop,
      weakSymbolArgs: prop === "register" ? [0, 2] : [0],
    }),
  ),
  {
    featureId: "date-get-year-set-year",
    compatKey: "javascript.builtins.Date.getYear",
    kind: "instanceMember",
    iface: "Date",
    prop: "getYear",
  },
  {
    featureId: "date-get-year-set-year",
    compatKey: "javascript.builtins.Date.setYear",
    kind: "instanceMember",
    iface: "Date",
    prop: "setYear",
  },
  {
    featureId: "date-to-gmt-string",
    compatKey: "javascript.builtins.Date.toGMTString",
    kind: "instanceMember",
    iface: "Date",
    prop: "toGMTString",
  },
  {
    featureId: "iterator-includes",
    compatKey: "javascript.builtins.Iterator.includes",
    kind: "instanceMember",
    iface: "Iterator",
    prop: "includes",
  },
  {
    featureId: "iterator-join",
    compatKey: "javascript.builtins.Iterator.join",
    kind: "instanceMember",
    iface: "Iterator",
    prop: "join",
  },
  {
    featureId: "intl-plural-rules",
    compatKey: "javascript.builtins.Intl.PluralRules.selectRange",
    kind: "instanceMember",
    iface: "PluralRules",
    prop: "selectRange",
  },
  {
    featureId: "iterator-concat",
    compatKey: "javascript.builtins.Iterator.concat",
    kind: "callStatic",
    base: "Iterator",
    prop: "concat",
  },
  {
    featureId: "iterator-zip-zipkeyed",
    compatKey: "javascript.builtins.Iterator.zip",
    kind: "callStatic",
    base: "Iterator",
    prop: "zip",
  },
  {
    featureId: "iterator-zip-zipkeyed",
    compatKey: "javascript.builtins.Iterator.zipKeyed",
    kind: "callStatic",
    base: "Iterator",
    prop: "zipKeyed",
  },
  {
    featureId: "json-raw",
    compatKey: "javascript.builtins.JSON.isRawJSON",
    kind: "callStatic",
    base: "JSON",
    prop: "isRawJSON",
  },
  {
    featureId: "json-raw",
    compatKey: "javascript.builtins.JSON.rawJSON",
    kind: "callStatic",
    base: "JSON",
    prop: "rawJSON",
  },
  // The inherited key `TypedArray.from` is older than this constructor.
  {
    featureId: "float16array",
    compatKey: "javascript.builtins.Float16Array",
    kind: "callStatic",
    base: "Float16Array",
    prop: "from",
  },
  {
    featureId: "float16array",
    compatKey: "javascript.builtins.Float16Array",
    kind: "callStatic",
    base: "Float16Array",
    prop: "of",
  },
  // NativeError and AggregateError run the same InstallErrorCause operation as Error.
  // https://tc39.es/ecma262/#sec-installerrorcause
  ...[
    "EvalError",
    "RangeError",
    "ReferenceError",
    "SyntaxError",
    "TypeError",
    "URIError",
    "AggregateError",
  ].map(
    /** @returns {GeneratedDescriptor} */ (name) => ({
      featureId: "error-cause",
      compatKey: "javascript.builtins.Error.Error.options_cause_parameter",
      kind: "newWithOptions",
      name,
      objectArg: { index: name === "AggregateError" ? 2 : 1, keyValues: [{ key: "cause" }] },
    }),
  ),
  {
    featureId: "intl",
    compatKey:
      "javascript.builtins.Intl.DateTimeFormat.DateTimeFormat.options_parameter.options_timeZoneName_parameter.extended_values",
    kind: "newWithOptions",
    name: "Intl.DateTimeFormat",
    objectArg: {
      index: 1,
      keyValues: [
        {
          key: "timeZoneName",
          values: ["shortOffset", "longOffset", "shortGeneric", "longGeneric"],
        },
      ],
    },
  },
  {
    featureId: "intl",
    compatKey:
      "javascript.builtins.Intl.NumberFormat.NumberFormat.options_parameter.options_signDisplay_parameter.negative",
    kind: "newWithOptions",
    name: "Intl.NumberFormat",
    objectArg: { index: 1, keyValues: [{ key: "signDisplay", values: ["negative"] }] },
  },
  {
    featureId: "intl",
    compatKey:
      "javascript.builtins.Intl.NumberFormat.NumberFormat.options_parameter.options_useGrouping_parameter.string_values",
    kind: "newWithOptions",
    name: "Intl.NumberFormat",
    objectArg: {
      index: 1,
      keyValues: [{ key: "useGrouping", values: ["always", "auto", "min2"] }],
    },
  },
  {
    featureId: "intl",
    compatKey: "javascript.builtins.Date.toLocaleString.iana_time_zone_names",
    kind: "callMemberWithArgs",
    iface: "Date",
    prop: "toLocaleString",
    objectArg: { index: 1, hasKeys: ["timeZone"] },
  },
  {
    featureId: "intl",
    compatKey: "javascript.builtins.Date.toLocaleDateString.iana_time_zone_names",
    kind: "callMemberWithArgs",
    iface: "Date",
    prop: "toLocaleDateString",
    objectArg: { index: 1, hasKeys: ["timeZone"] },
  },
  {
    featureId: "intl",
    compatKey: "javascript.builtins.Date.toLocaleTimeString.iana_time_zone_names",
    kind: "callMemberWithArgs",
    iface: "Date",
    prop: "toLocaleTimeString",
    objectArg: { index: 1, hasKeys: ["timeZone"] },
  },
  {
    featureId: "proxy-reflect",
    compatKey: "javascript.builtins.Proxy.handler.getPrototypeOf",
    kind: "newWithOptions",
    name: "Proxy",
    objectArg: { index: 1, hasKeys: ["getPrototypeOf"] },
  },
  {
    featureId: "resizable-buffers",
    compatKey: "javascript.builtins.ArrayBuffer.ArrayBuffer.maxByteLength_option",
    kind: "newWithOptions",
    name: "ArrayBuffer",
    objectArg: { index: 1, knownDefinedKeys: ["maxByteLength"] },
  },
  {
    featureId: "resizable-buffers",
    compatKey: "javascript.builtins.SharedArrayBuffer.SharedArrayBuffer.maxByteLength_option",
    kind: "newWithOptions",
    name: "SharedArrayBuffer",
    objectArg: { index: 1, knownDefinedKeys: ["maxByteLength"] },
    typedOnly: true,
  },
];
