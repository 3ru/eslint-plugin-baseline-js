import { createGlobalRule } from "../../utils/global-rule";

export default createGlobalRule({
  globals: ["Temporal"],
  description: "disallow Temporal API usage",
  message: "Temporal API usage is not allowed.",
});
