import { contribute, definePlugin } from "@infinite-canvas/plugin-sdk";
import { settings } from "@infinite-canvas/plugin-sdk/builtin";
import { overview } from "./settings/overview";

export default definePlugin({
    contributions: [contribute(settings, { id: overview.id, value: overview })],
});
