import { createGlobalRule } from "../../utils/global-rule";

export default createGlobalRule({
  globals: ["Math.sumPrecise"],
  description: "disallow Math.sumPrecise() usage",
  message: "Math.sumPrecise is not allowed.",
});
