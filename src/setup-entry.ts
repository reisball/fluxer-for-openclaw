import { defineSetupPluginEntry } from "openclaw/plugin-sdk/channel-core";
import { setupPlugin } from "./setup-plugin.ts";

export default defineSetupPluginEntry(setupPlugin);
