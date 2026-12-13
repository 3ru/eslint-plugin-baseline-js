import { parseForESLint } from "@typescript-eslint/parser";
import * as ts from "typescript";

const filename = "/cart.ts";
const files = new Map(__TYPESCRIPT_LIBRARIES__);
const settings = {
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  types: [],
  noEmit: true,
  skipLibCheck: true,
};
let revision = 0;

const service = ts.createLanguageService({
  getCompilationSettings: () => settings,
  getCurrentDirectory: () => "/",
  getDefaultLibFileName: (options) => `/${ts.getDefaultLibFileName(options)}`,
  getScriptFileNames: () => [filename],
  getScriptVersion: (path) => (path === filename ? String(revision) : "0"),
  getScriptSnapshot(path) {
    const source = files.get(path);
    return source === undefined ? undefined : ts.ScriptSnapshot.fromString(source);
  },
  fileExists: (path) => files.has(path),
  readFile: (path) => files.get(path),
});

self.baselineTypeScript = Object.freeze({
  compiler: ts,
  parser: Object.freeze({
    parseForESLint(code) {
      files.set(filename, code);
      revision += 1;
      const program = service.getProgram();
      if (!program) throw new Error("The TypeScript program is unavailable.");
      try {
        return parseForESLint(code, {
          filePath: filename,
          tsconfigRootDir: "/",
          programs: [program],
          project: false,
          projectService: false,
          sourceType: "module",
          ecmaVersion: "latest",
        });
      } catch (error) {
        const start = error.location?.start;
        if (!start) throw error;
        // WebKit sets Error.column to the throw site. ESLint needs a one-based source column.
        throw Object.assign(new SyntaxError(error.message, { cause: error }), {
          lineNumber: start.line,
          column: start.column + 1,
        });
      }
    },
  }),
});
