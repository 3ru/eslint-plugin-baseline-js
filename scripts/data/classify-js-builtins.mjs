import ts from "typescript";

/** @typedef {import("../../src/baseline/types").DescriptorPattern} DescriptorPattern */
/** @typedef {"newMember" | "callStatic" | "staticMember"} ValueKind */
/** @typedef {{ valueKind: ValueKind | null, instanceKind: "instanceMember" | null }} Classification */

const PREFERRED_STATIC_BASES = new Set(["Atomics", "JSON", "Math", "Object", "Proxy", "Reflect"]);

const PREFERRED_INSTANCE_BASES = new Set([
  "Array",
  "BigInt",
  "Boolean",
  "Date",
  "Error",
  "Function",
  "Map",
  "Number",
  "Promise",
  "RegExp",
  "Set",
  "String",
  "WeakMap",
  "WeakSet",
]);

/** @type {{ compatKey: string, descriptor: DescriptorPattern }[]} */
export const JS_BUILTIN_CLASSIFICATION_FALLBACKS = [
  {
    compatKey: "javascript.builtins.Date.getYear",
    descriptor: { kind: "instanceMember", iface: "Date", prop: "getYear" },
  },
  {
    compatKey: "javascript.builtins.Date.setYear",
    descriptor: { kind: "instanceMember", iface: "Date", prop: "setYear" },
  },
  {
    compatKey: "javascript.builtins.Date.toGMTString",
    descriptor: { kind: "instanceMember", iface: "Date", prop: "toGMTString" },
  },
  {
    compatKey: "javascript.builtins.JSON.isRawJSON",
    descriptor: { kind: "callStatic", base: "JSON", prop: "isRawJSON" },
  },
  {
    compatKey: "javascript.builtins.JSON.rawJSON",
    descriptor: { kind: "callStatic", base: "JSON", prop: "rawJSON" },
  },
  {
    compatKey: "javascript.builtins.Iterator.join",
    descriptor: { kind: "instanceMember", iface: "Iterator", prop: "join" },
  },
  {
    compatKey: "javascript.builtins.Iterator.includes",
    descriptor: { kind: "instanceMember", iface: "Iterator", prop: "includes" },
  },
  {
    compatKey: "javascript.builtins.Iterator.zip",
    descriptor: { kind: "callStatic", base: "Iterator", prop: "zip" },
  },
  {
    compatKey: "javascript.builtins.Iterator.zipKeyed",
    descriptor: { kind: "callStatic", base: "Iterator", prop: "zipKeyed" },
  },
];

const jsBuiltinFallbackByCompatKey = new Map(
  JS_BUILTIN_CLASSIFICATION_FALLBACKS.map((entry) => [entry.compatKey, entry.descriptor]),
);

/** @type {ReturnType<typeof createDummyProgram> | null} */
let tsLibContextCache = null;

function createDummyProgram() {
  const options = {
    target: ts.ScriptTarget.ESNext,
    lib: ["lib.esnext.full.d.ts"],
    noEmit: true,
  };
  const host = ts.createCompilerHost(options, true);
  const dummyFile = "__baseline_js_builtin_classifier__.ts";
  const dummyText = "export {};";

  const program = ts.createProgram([dummyFile], options, {
    ...host,
    getSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile) {
      if (fileName === dummyFile) {
        return ts.createSourceFile(fileName, dummyText, languageVersion, true);
      }
      return host.getSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile);
    },
    readFile(fileName) {
      if (fileName === dummyFile) return dummyText;
      return host.readFile(fileName);
    },
    fileExists(fileName) {
      if (fileName === dummyFile) return true;
      return host.fileExists(fileName);
    },
  });

  const sourceFile = program.getSourceFile(dummyFile);
  if (!sourceFile) {
    throw new Error("[baseline-js] failed to create TypeScript lib classifier source file");
  }

  const checker = program.getTypeChecker();
  const globals = new Map(
    checker
      .getSymbolsInScope(
        sourceFile,
        ts.SymbolFlags.Value | ts.SymbolFlags.Type | ts.SymbolFlags.Namespace,
      )
      .map((symbol) => [symbol.getName(), symbol]),
  );

  return { checker, sourceFile, globals };
}

function getTsLibContext() {
  if (!tsLibContextCache) {
    tsLibContextCache = createDummyProgram();
  }
  return tsLibContextCache;
}

/**
 * @param {ts.Symbol} propSymbol
 * @param {ts.SourceFile} sourceFile
 * @param {ts.TypeChecker} checker
 * @returns {ValueKind}
 */
function getTsValueKind(propSymbol, sourceFile, checker) {
  const propType = checker.getTypeOfSymbolAtLocation(propSymbol, sourceFile);
  const constructSigs = checker.getSignaturesOfType(propType, ts.SignatureKind.Construct).length;
  if (constructSigs > 0) return "newMember";
  const callSigs = checker.getSignaturesOfType(propType, ts.SignatureKind.Call).length;
  if (callSigs > 0) return "callStatic";
  return "staticMember";
}

/** @param {string} base @param {string} prop @returns {Classification | null} */
function classifyWithTsLib(base, prop) {
  const { checker, sourceFile, globals } = getTsLibContext();
  const baseSymbol = globals.get(base);
  const instanceSymbol = base === "Iterator" ? globals.get("IteratorObject") : baseSymbol;
  if (!baseSymbol || !instanceSymbol) return null;

  const valueType = checker.getTypeOfSymbolAtLocation(baseSymbol, sourceFile);
  const declaredType = checker.getDeclaredTypeOfSymbol(instanceSymbol);
  const valueProp = checker.getPropertyOfType(valueType, prop);
  const instanceProp = checker.getPropertyOfType(declaredType, prop);

  return {
    valueKind: valueProp ? getTsValueKind(valueProp, sourceFile, checker) : null,
    instanceKind: instanceProp ? "instanceMember" : null,
  };
}

/** @param {ValueKind} kind @param {string} base @param {string} prop @returns {DescriptorPattern | null} */
function buildStaticDescriptor(kind, base, prop) {
  if (kind === "newMember" || kind === "callStatic" || kind === "staticMember") {
    return { kind, base, prop };
  }
  return null;
}

/** @param {string} base @param {string} prop */
function getJsBuiltinClassificationFallback(base, prop) {
  return jsBuiltinFallbackByCompatKey.get(`javascript.builtins.${base}.${prop}`) ?? null;
}

/**
 * @param {string} base
 * @param {string} prop
 * @returns {DescriptorPattern | null}
 */
export function classifyJsBuiltinCompatFeature(base, prop) {
  if (!base || !prop) return null;
  if (prop.startsWith("@@")) return null;
  if (prop === base) return null;

  const { valueKind, instanceKind } = classifyWithTsLib(base, prop) ?? {};

  if (valueKind && !instanceKind) {
    return buildStaticDescriptor(valueKind, base, prop);
  }
  if (!valueKind && instanceKind) {
    return { kind: "instanceMember", iface: base, prop };
  }
  if (valueKind && instanceKind) {
    if (PREFERRED_STATIC_BASES.has(base)) {
      return buildStaticDescriptor(valueKind, base, prop);
    }
    if (PREFERRED_INSTANCE_BASES.has(base)) {
      return { kind: "instanceMember", iface: base, prop };
    }
  }

  return getJsBuiltinClassificationFallback(base, prop);
}
