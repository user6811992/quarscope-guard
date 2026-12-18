// SPDX-License-Identifier: MIT
import { Plugin } from "@opencode/plugin";
import { register } from "./register.js";

export default Plugin.define({
  id: "quarscope-guard",
  setup: register,
});
