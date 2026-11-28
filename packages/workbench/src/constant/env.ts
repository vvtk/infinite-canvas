import { version } from "../../package.json";

// Vite 注入发布版本；直接运行源码的 Node 回归使用真实工作台包版本。
export const APP_VERSION = typeof __APP_VERSION__ === "undefined" ? version : __APP_VERSION__ || version;

export const DOCS_URL = import.meta.env?.VITE_DOC_URL || "https://docs.canvas.best";
