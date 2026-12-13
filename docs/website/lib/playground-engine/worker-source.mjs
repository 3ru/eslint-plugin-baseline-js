export const workerSource = `
import { Linter } from "eslint/universal";
import baselineJs from "eslint-plugin-baseline-js";

const linter = new Linter();
const encoder = new TextEncoder();
const ruleId = "baseline-js/use-baseline";
const versions = { plugin: baselineJs.meta.version, eslint: Linter.version };

self.onmessage = ({ data }) => {
  if (!data || typeof data !== "object" || !Number.isSafeInteger(data.id) || data.id < 0) return;
  const { id, code, available, language = "js" } = data;
  try {
    if (typeof code !== "string") throw new Error("Source must be a string.");
    if (encoder.encode(code).byteLength > __MAX_SOURCE_BYTES__) {
      throw new Error("Source exceeds 8 KB.");
    }
    const validYear = typeof available === "number" && Number.isInteger(available)
      && available >= __MIN_BASELINE_YEAR__ && available <= __MAX_BASELINE_YEAR__;
    if (available !== "widely" && available !== "newly" && !validYear) {
      throw new Error('Target must be "widely", "newly", or a year from 1995 to 2100.');
    }
    if (language !== "js" && language !== "ts") throw new Error("Unsupported source language.");
    const adapter = self.baselineTypeScript;
    if (language === "ts" && (!adapter?.compiler || typeof adapter.parser?.parseForESLint !== "function")) {
      throw new Error("The TypeScript adapter is unavailable.");
    }
    const config = language === "ts" ? {
      ...baselineJs.configs["recommended-ts"]({ available, level: "error" }),
      languageOptions: { parser: adapter.parser, ecmaVersion: "latest", sourceType: "module" },
      plugins: { "baseline-js": { meta: baselineJs.meta, rules: baselineJs.rules } }
    } : {
      languageOptions: { ecmaVersion: "latest", sourceType: "module" },
      plugins: { "baseline-js": { meta: baselineJs.meta, rules: baselineJs.rules } },
      rules: {
        [ruleId]: ["error", {
          available,
          includeWebApis: { preset: "auto" },
          includeJsBuiltins: { preset: "auto" }
        }]
      }
    };
    const messages = linter.verify(code, config, {
      filename: language === "ts" ? "example.ts" : "example.js",
      allowInlineConfig: false
    })
      .filter((result) => result.fatal || result.ruleId === ruleId)
      .map((result) => ({
        line: result.line,
        column: result.column,
        endLine: result.endLine ?? null,
        endColumn: result.endColumn ?? null,
        message: result.message,
        severity: result.severity === 1 ? 1 : 2,
        kind: result.fatal ? "syntax" : "baseline"
      }));
    self.postMessage({ id, messages, versions });
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : "The browser linter failed." });
  }
};
`;
