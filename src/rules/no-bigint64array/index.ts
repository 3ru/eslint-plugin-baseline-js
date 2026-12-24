import { createGlobalRule } from "../../utils/global-rule";

export default createGlobalRule({
  globals: ["BigInt64Array", "BigUint64Array"],
  description: "disallow BigInt64Array/BigUint64Array usage",
  message: "BigInt64Array/BigUint64Array are not allowed.",
});
