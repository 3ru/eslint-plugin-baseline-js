import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, relative, resolve } from "node:path";
import { context } from "esbuild";
import { MAX_BASELINE_YEAR, MAX_SOURCE_BYTES, MIN_BASELINE_YEAR } from "../editor-lint.ts";
import { workerSource } from "./worker-source.mjs";

export const PLAYGROUND_RUNTIME = Object.freeze({
  eslint: "10.16.0",
  esx: "9.7.0",
  eslintUtils: "4.10.1",
});

const pluginImports = new Set([
  "node:module",
  "eslint/use-at-your-own-risk",
  "eslint-plugin-es-x",
  "eslint-plugin-es-x/dist/util/type-checker/property-guards.js",
]);

export async function buildPlaygroundWorker(release) {
  const root = process.cwd();
  const require = createRequire(resolve(root, "package.json"));
  const eslintPackage = require("eslint/package.json");
  const esxPackage = require("eslint-plugin-es-x/package.json");
  if (
    eslintPackage.version !== PLAYGROUND_RUNTIME.eslint ||
    esxPackage.version !== PLAYGROUND_RUNTIME.esx ||
    require("@eslint-community/eslint-utils/package.json").version !==
      PLAYGROUND_RUNTIME.eslintUtils
  ) {
    throw new Error("The installed playground dependencies do not match the supported versions.");
  }
  const eslintRoot = dirname(require.resolve("eslint/package.json"));
  const esxRoot = dirname(require.resolve("eslint-plugin-es-x/package.json"));
  const modules = new Map([
    ["process", 'import process from "process/browser"; export { process };'],
    [
      "builtin-rules",
      `export { default as builtinRules } from ${JSON.stringify(resolve(eslintRoot, "lib/rules/index.js"))};`,
    ],
    [
      "node-module",
      `
      import esx from "eslint-plugin-es-x";
      const pkg = ${JSON.stringify({ name: "eslint-plugin-baseline-js", version: release.version })};
      export function createRequire() {
        return (specifier) => {
          if (specifier === "../package.json") return pkg;
          if (specifier === "eslint-plugin-es-x") return esx;
          if (specifier === "typescript" && self.baselineTypeScript?.compiler) {
            return self.baselineTypeScript.compiler;
          }
          throw new Error("Unsupported browser module: " + specifier);
        };
      }
    `,
    ],
    ["node-url", 'export function pathToFileURL(path) { return new URL(path, "file:///"); }'],
  ]);
  const build = await context({
    stdin: {
      contents: workerSource,
      sourcefile: "playground-worker.mjs",
      resolveDir: root,
    },
    bundle: true,
    platform: "browser",
    format: "iife",
    target: "es2022",
    outfile: "playground-worker.mjs",
    write: false,
    minify: true,
    logLevel: "silent",
    inject: ["playground-process"],
    define: {
      "process.env.NODE_ENV": '"production"',
      "import.meta.url": '"about:blank"',
      __filename: '"/playground-worker.mjs"',
      __MAX_SOURCE_BYTES__: String(MAX_SOURCE_BYTES),
      __MIN_BASELINE_YEAR__: String(MIN_BASELINE_YEAR),
      __MAX_BASELINE_YEAR__: String(MAX_BASELINE_YEAR),
    },
    plugins: [
      {
        name: "playground-browser-imports",
        setup(build) {
          build.onResolve({ filter: /.*/, namespace: "published-plugin" }, ({ path }) => {
            // Use the same copy as es-x, which loads the CommonJS entry.
            if (path === "@eslint-community/eslint-utils") return { path: require.resolve(path) };
            if (!pluginImports.has(path)) {
              throw new Error(`Unsupported import in the published plugin: ${path}`);
            }
          });
          build.onResolve({ filter: /^eslint-plugin-baseline-js$/ }, () => ({
            path: "eslint-plugin-baseline-js",
            namespace: "published-plugin",
          }));
          build.onLoad({ filter: /.*/, namespace: "published-plugin" }, () => ({
            contents: release.entry,
            resolveDir: root,
            loader: "js",
          }));
          build.onResolve({ filter: /^playground-process$/ }, () => ({
            path: "process",
            namespace: "playground-adapter",
          }));
          build.onResolve({ filter: /^eslint\/use-at-your-own-risk$/ }, ({ namespace }) => {
            if (namespace !== "published-plugin")
              throw new Error("Unexpected ESLint internal API import.");
            return { path: "builtin-rules", namespace: "playground-adapter" };
          });
          build.onResolve({ filter: /^(node:)?path$/ }, () => ({
            path: require.resolve("path-browserify"),
          }));
          build.onResolve({ filter: /^(node:)?module$/ }, ({ importer, namespace }) => {
            if (
              namespace !== "published-plugin" &&
              !importer.includes("/node_modules/eslint-type-tracer/")
            ) {
              throw new Error("Unexpected Node module resolution import.");
            }
            return { path: "node-module", namespace: "playground-adapter" };
          });
          build.onResolve({ filter: /^url$/ }, ({ importer }) => {
            if (!importer.includes("/node_modules/eslint-type-tracer/"))
              throw new Error("Unexpected Node URL import.");
            return { path: "node-url", namespace: "playground-adapter" };
          });
          build.onLoad({ filter: /.*/, namespace: "playground-adapter" }, ({ path }) => {
            const contents = modules.get(path);
            if (contents === undefined) throw new Error("Unknown playground module.");
            return { contents, resolveDir: root, loader: "js" };
          });
          build.onLoad(
            { filter: /[/]eslint-plugin-es-x[/]dist[/]configs[/][^/]+\.js$/ },
            async ({ path }) => {
              const requireFromConfig = createRequire(path);
              const source = await readFile(path, "utf8");
              const contents = source.replace(/require\.resolve\(("[^"]+")\)/g, (_, literal) => {
                const resolved = requireFromConfig.resolve(JSON.parse(literal));
                return JSON.stringify(
                  `/node_modules/eslint-plugin-es-x/${relative(esxRoot, resolved)}`,
                );
              });
              if (contents.includes("require.resolve("))
                throw new Error("Unsupported dynamic es-x configuration import.");
              return { contents, loader: "js" };
            },
          );
        },
      },
    ],
  });
  let timedOut = false;
  let cancellation;
  const timer = setTimeout(() => {
    timedOut = true;
    cancellation = build.cancel();
  }, 15_000);
  try {
    const result = await build.rebuild();
    if (timedOut) throw new Error("The playground build timed out.");
    if (result.outputFiles.length !== 1)
      throw new Error("The playground build did not produce one worker.");
    return result.outputFiles[0].text;
  } catch (error) {
    if (timedOut) throw new Error("The playground build timed out.", { cause: error });
    throw error;
  } finally {
    clearTimeout(timer);
    try {
      await cancellation;
    } finally {
      await build.dispose();
    }
  }
}
