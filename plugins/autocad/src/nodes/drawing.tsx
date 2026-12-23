import React from "react";
import { DraftingCompass } from "lucide-react";
import { nativeNodeTypes, type CanvasNodeDefinition } from "@infinite-canvas/plugin-sdk";
import { imageNodeDefaultSize } from "@infinite-canvas/plugin-sdk/builtin";
import { NativeCard, openNative } from "@infinite-canvas/plugin-sdk/ui/native-node";

export const drawing: CanvasNodeDefinition = {
    type: nativeNodeTypes.cad, title: "AutoCAD", icon: <DraftingCompass />,
    description: "连接本机 AutoCAD，保存 DWG 附件并将当前视口作为画布预览",
    defaultSize: imageNodeDefaultSize, hidePanel: true, hasSourceHandle: true,
    appearance: { background: "fill", border: "normal", bottomGradient: false },
    Content: NativeCard,
    onDoubleClick(ctx) { void openNative(ctx); return true; },
};
