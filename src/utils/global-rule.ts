import type { Rule } from "eslint";
import type { Node, Property } from "estree";
import { indexDescriptors } from "../rules/feature-usage/builder";
import { createOwnMembers } from "../rules/feature-usage/detectors/own-members";
import { createOwnNames } from "../rules/feature-usage/detectors/own-names";
import { getPatternSource } from "../rules/feature-usage/detectors/safe-core";
import { once } from "../rules/feature-usage/memoize";
import type { Child } from "../rules/feature-usage/source-index";
import { createMemberResolver } from "../rules/feature-usage/typed-members";
import {
  GLOBAL_OBJECT_NAMES,
  type GlobalPath,
  getGlobalPath,
  getMemberPropertyNode,
  getPatternPath,
  getStaticPropertyName,
  isMemberUse,
  isSpelledOut,
} from "../util/ast";
import { createErasedCheck } from "../util/erased-code";

const noDescriptors = indexDescriptors([], () => false);

interface GlobalRuleOptions {
  /** Globals and static members, such as `Temporal` and `Math.sumPrecise`. */
  readonly globals: readonly string[];
  readonly description: string;
  readonly message: string;
}

/** Whether the code uses the global where it names it, as in `Math.sumPrecise` or `Temporal.Now`. */
function isUsedInPlace(read: Node, path: GlobalPath): boolean {
  if (!isSpelledOut(path)) return false;
  if (read.type === "MemberExpression" && path.names.length > 1) return !read.computed;
  const { parent } = read as Child;
  if (parent.type === "MemberExpression") return parent.object === read && !parent.computed;
  return parent.type === "NewExpression" && parent.callee === read;
}

/**
 * A rule that reports each place that reads one of the globals, also through an alias of the object
 * in front of it. An alias of the global itself is one read, whatever the code does with it. A use in
 * place is silent if the file surely replaced the global, and any other read if it can do so.
 */
export function createGlobalRule({
  globals,
  description,
  message,
}: GlobalRuleOptions): Rule.RuleModule {
  const lastNames = new Set(globals.map((name) => name.slice(name.lastIndexOf(".") + 1)));
  const roots = [...globals.map((name) => name.split(".")[0]), ...GLOBAL_OBJECT_NAMES];

  return {
    meta: {
      type: "problem",
      docs: { description, url: "https://baselinejs.vercel.app/docs/config#standalone-rules" },
      messages: { forbidden: message },
      schema: [],
    },
    create(context) {
      const { sourceCode } = context;
      const { through = [], set } = sourceCode.scopeManager.globalScope ?? {};
      const references = [...through, ...roots.flatMap((name) => set?.get(name)?.references ?? [])];
      const pathStarts = references.flatMap(({ identifier }) =>
        identifier.type === "Identifier" && roots.includes(identifier.name) ? identifier : [],
      );
      if (pathStarts.length === 0) return {};
      const isErased = createErasedCheck(context);
      const resolver = once(() => createMemberResolver(sourceCode, undefined, noDescriptors));
      const ownMembers = once(() => {
        const { index } = resolver();
        return createOwnMembers(index, createOwnNames(index), resolver());
      });

      function mayRead(key: Node, computed: boolean): boolean {
        return lastNames.has(getStaticPropertyName(key, computed, sourceCode) ?? "");
      }

      function check(read: Node, path: GlobalPath | null) {
        if (!path) return;
        const name = path.names.join(".");
        if (!globals.includes(name) || isErased(read)) return;
        if (resolver().isReplaced(path.reads)) return;
        if (!isUsedInPlace(read, path) && ownMembers().canReplace(path.names)) return;
        const member = name.includes(".") ? getMemberPropertyNode(read) : null;
        context.report({ node: member ?? read, messageId: "forbidden", data: { name } });
      }

      return {
        Program() {
          for (const identifier of pathStarts) {
            const path = getGlobalPath(identifier, sourceCode);
            if (!path?.isAlias && isMemberUse(identifier, () => false)) check(identifier, path);
          }
        },
        MemberExpression(node) {
          if (!mayRead(node.property, node.computed) || !isMemberUse(node, () => false)) return;
          check(node, getGlobalPath(node, sourceCode));
        },
        Property(node: Property & Rule.NodeParentExtension) {
          if (node.parent.type !== "ObjectPattern" || !mayRead(node.key, node.computed)) return;
          const source = getPatternSource(node.parent);
          if (source) check(node.key, getPatternPath(node, source, sourceCode));
        },
      };
    },
  };
}
