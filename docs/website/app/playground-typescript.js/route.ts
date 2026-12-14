import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { build } from "esbuild";

export const runtime = "nodejs";
export const dynamic = "force-static";

export async function GET() {
  const root = process.cwd();
  const require = createRequire(resolve(root, "package.json"));
  const parserEntry = require.resolve("playground-typescript");
  const requireFromParser = createRequire(parserEntry);
  const typescriptRoot = dirname(requireFromParser.resolve("typescript/package.json"));
  const libraryRoot = resolve(typescriptRoot, "lib");
  const libraryNames = (await readdir(libraryRoot))
    .filter((name) => /^lib\..*\.d\.ts$/.test(name))
    .sort();
  const libraries = await Promise.all(
    libraryNames.map(async (name) => [
      `/${name}`,
      await readFile(resolve(libraryRoot, name), "utf8"),
    ]),
  );
  const unavailable = `function unavailable() {
    throw new Error("Project discovery and Node capabilities are unavailable in the TypeScript playground.");
  }`;
  const modules = new Map([
    ["process", 'import process from "process/browser"; export { process };'],
    [
      "fs",
      `${unavailable}
      module.exports = { existsSync: unavailable, readFileSync: unavailable, statSync: unavailable };`,
    ],
    ["util", `${unavailable} module.exports = { isDeepStrictEqual: unavailable };`],
    [
      "tinyglobby",
      `${unavailable} module.exports = { globSync: unavailable, isDynamicPattern: unavailable };`,
    ],
    ["os", `${unavailable} unavailable();`],
    ["crypto", `${unavailable} unavailable();`],
    ["inspector", `${unavailable} unavailable();`],
    ["perf_hooks", `${unavailable} unavailable();`],
  ]);
  const result = await build({
    absWorkingDir: root,
    entryPoints: [parserEntry],
    alias: { typescript: typescriptRoot },
    bundle: true,
    platform: "browser",
    format: "iife",
    target: "es2022",
    write: false,
    minify: true,
    logLevel: "silent",
    inject: ["playground-typescript-process"],
    define: {
      "process.env.NODE_ENV": '"production"',
      __TYPESCRIPT_LIBRARIES__: JSON.stringify(libraries),
    },
    plugins: [
      {
        name: "playground-typescript-browser",
        setup(build) {
          build.onResolve({ filter: /^playground-typescript-process$/ }, () => ({
            path: "process",
            namespace: "typescript-browser",
          }));
          build.onResolve({ filter: /^(node:)?path$/ }, () => ({
            path: require.resolve("path-browserify"),
          }));
          build.onResolve(
            { filter: /^(node:)?(fs|os|util|crypto|inspector|perf_hooks)$|^tinyglobby$/ },
            ({ path }) => ({
              path: path.replace(/^node:/, ""),
              namespace: "typescript-browser",
            }),
          );
          build.onLoad({ filter: /.*/, namespace: "typescript-browser" }, ({ path }) => {
            const contents = modules.get(path);
            if (contents === undefined) throw new Error("Unknown TypeScript browser module.");
            return { contents, resolveDir: root, loader: "js" };
          });
        },
      },
    ],
  });
  if (result.outputFiles.length !== 1)
    throw new Error("The TypeScript build did not produce one browser adapter.");
  return new Response(result.outputFiles[0].text, {
    headers: {
      "Content-Type": "text/javascript; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
