import React from "react";
import { Box } from "lucide-react";
import { nativeNodeTypes, type CanvasNodeDefinition } from "@infinite-canvas/plugin-sdk";
import { imageNodeDefaultSize } from "@infinite-canvas/plugin-sdk/builtin";
import { NativeCard, openNative } from "@infinite-canvas/plugin-sdk/ui/native-node";

export const model: CanvasNodeDefinition = {
    type: nativeNodeTypes.sketchup, title: "SketchUp", icon: <Box />,
    description: "连接本机 SketchUp，保存 SKP 附件并将当前视口作为画布预览",
    defaultSize: imageNodeDefaultSize, hidePanel: true, hasSourceHandle: true,
    appearance: { background: "fill", border: "normal", bottomGradient: false },
    Content: NativeCard,
    onDoubleClick(ctx) { void openNative(ctx); return true; },
};
