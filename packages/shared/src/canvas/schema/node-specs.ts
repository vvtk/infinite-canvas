import { CanvasNodeType, type CanvasNodeMetadata } from "./canvas.js";

type CanvasNodeSpec = {
    width: number;
    height: number;
    title: string;
    metadata?: CanvasNodeMetadata;
};

export const STANDARD_NODE_SIZE = { width: 400, height: 282 } as const;

export const NODE_DEFAULT_SIZE = {
    [CanvasNodeType.Image]: { ...STANDARD_NODE_SIZE, title: "图片" },
    [CanvasNodeType.Text]: { width: 340, height: 240, title: "文本" },
    [CanvasNodeType.Video]: { width: 420, height: 236, title: "视频" },
    [CanvasNodeType.Audio]: { width: 340, height: 120, title: "音频" },
    [CanvasNodeType.File]: { ...STANDARD_NODE_SIZE, title: "文件" },
    [CanvasNodeType.Config]: { ...STANDARD_NODE_SIZE, title: "生成配置" },
    [CanvasNodeType.Group]: { width: 760, height: 480, title: "组" },
} satisfies Record<CanvasNodeType, { width: number; height: number; title: string }>;

export const NODE_SPECS = {
    [CanvasNodeType.File]: {
        ...NODE_DEFAULT_SIZE[CanvasNodeType.File],
        metadata: { status: "idle" },
    },
    [CanvasNodeType.Config]: {
        ...NODE_DEFAULT_SIZE[CanvasNodeType.Config],
        metadata: { generationMode: "image", composerContent: "", status: "idle" },
    },
    [CanvasNodeType.Image]: {
        ...NODE_DEFAULT_SIZE[CanvasNodeType.Image],
        metadata: { content: "", status: "idle", keepMediaFrame: true },
    },
    [CanvasNodeType.Text]: {
        width: 340, height: 240, title: NODE_DEFAULT_SIZE[CanvasNodeType.Text].title,
        metadata: { content: "", status: "idle", fontSize: 14 },
    },
    [CanvasNodeType.Video]: {
        width: 420, height: 236, title: NODE_DEFAULT_SIZE[CanvasNodeType.Video].title,
        metadata: { content: "", status: "idle" },
    },
    [CanvasNodeType.Audio]: {
        width: 340, height: 120, title: NODE_DEFAULT_SIZE[CanvasNodeType.Audio].title,
        metadata: { content: "", status: "idle" },
    },
    [CanvasNodeType.Group]: {
        width: 760, height: 480, title: NODE_DEFAULT_SIZE[CanvasNodeType.Group].title,
        metadata: { status: "idle" },
    },
} satisfies Record<CanvasNodeType, CanvasNodeSpec>;

