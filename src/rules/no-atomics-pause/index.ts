import { createGlobalRule } from "../../utils/global-rule";

export default createGlobalRule({
  globals: ["Atomics.pause"],
  description: "disallow Atomics.pause() usage",
  message: "Atomics.pause is not allowed.",
});
