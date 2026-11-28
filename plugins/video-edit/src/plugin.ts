import { contribute, definePlugin } from "@infinite-canvas/plugin-sdk";
import { nodes } from "@infinite-canvas/plugin-sdk/builtin";
import { editor } from "./nodes/editor";

export default definePlugin({
    contributions: [contribute(nodes, { id: editor.type, value: editor })],
});
