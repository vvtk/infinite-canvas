import DOMPurify from "dompurify";
import { createZip } from "@workbench/lib/zip";
import type { CanvasImageLayer, CanvasImageLayerText, CanvasLayerEditorState } from "@infinite-canvas/shared/canvas/schema/canvas";

export type LayerFile = { id: string; name?: string; source: Blob | string };
export type LayerEditorInput = { name: string; width: number; height: number; files?: LayerFile[]; editorFiles?: LayerFile[]; svg?: string; state?: LayerDocument; original?: LayerDocument };
export type LayerText = CanvasImageLayerText;
export type Layer = CanvasImageLayer;
/** 图层按从后到前排列；文件由调用方持有，编辑状态不保存临时 URL。 */
export type LayerDocument = CanvasLayerEditorState;
export type LayerEditorSave = { document: LayerDocument; composite: Blob; svg?: string; files?: LayerFile[] };
export type LayerEditorImage = { name: string; blob: Blob };
export type LayerBitmap = { image: HTMLImageElement; pixels: Uint8ClampedArray; width: number; height: number };
export type LayerAssets = Map<string, LayerBitmap>;

const svgNamespace = "http://www.w3.org/2000/svg";
const drawable = new Set(["g", "image", "rect", "path", "text", "circle", "ellipse", "polygon", "polyline", "line", "svg", "use"]);
export const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
export const layerKey = (layer: Layer) => layer.svg ?? layer.sourceId;

function hasExternalCss(value: string) {
    const local = value.replace(/url\(\s*(['"]?)(?:#[\w.-]+|data:font\/(?:woff2?|ttf|otf);base64,[a-z\d+/=\s]+)\1\s*\)/gi, "");
    return /@import|expression\s*\(|url\s*\(|\\/i.test(local);
}

export function cleanSvg(markup: string) {
    const clean = DOMPurify.sanitize(markup, {
        USE_PROFILES: { svg: true, svgFilters: true }, ADD_TAGS: ["use"], ADD_ATTR: ["xlink:href"],
        FORBID_TAGS: ["script", "foreignObject", "a", "animate", "animateTransform", "animateMotion", "set"],
    });
    const xml = new DOMParser().parseFromString(clean, "image/svg+xml");
    if (xml.querySelector("parsererror") || xml.documentElement.localName !== "svg") throw new Error("SVG 文件无法解析");
    // SVG 保持自包含，避免图片和导出结果依赖外部资源或样式导入。
    for (const element of [xml.documentElement, ...xml.querySelectorAll("*")]) {
        for (const attr of [...element.attributes]) {
            const value = attr.value;
            if (attr.localName === "href" && !value.startsWith("#") && !/^data:image\/(png|jpeg|webp|gif);base64,[a-z\d+/=\s]+$/i.test(value)) element.removeAttributeNode(attr);
            else if ((attr.localName === "style" || /url\s*\(/i.test(value)) && hasExternalCss(value)) element.removeAttributeNode(attr);
        }
        if (element.localName === "style" && hasExternalCss(element.textContent ?? "")) element.remove();
    }
    xml.documentElement.setAttribute("xmlns", svgNamespace);
    return xml;
}

function serialize(xml: Document | Element) { return new XMLSerializer().serializeToString(xml); }
function svgUrl(svg: string) { return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`; }

export async function loadBitmap(source: Blob | string, signal?: AbortSignal): Promise<LayerBitmap> {
    signal?.throwIfAborted();
    const url = source instanceof Blob ? URL.createObjectURL(source) : source;
    const image = new Image();
    image.crossOrigin = "anonymous";
    try {
        await new Promise<void>((resolve, reject) => {
            const abort = () => { image.src = ""; reject(signal?.reason); };
            const done = (error?: Error) => { signal?.removeEventListener("abort", abort); error ? reject(error) : resolve(); };
            image.onload = () => done();
            image.onerror = () => done(new Error("图层图片无法加载"));
            signal?.addEventListener("abort", abort, { once: true });
            image.src = url;
        });
        signal?.throwIfAborted();
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
        const context = canvas.getContext("2d", { willReadFrequently: true })!;
        context.drawImage(image, 0, 0);
        return { image, width: canvas.width, height: canvas.height, pixels: context.getImageData(0, 0, canvas.width, canvas.height).data };
    } finally { if (source instanceof Blob) URL.revokeObjectURL(url); }
}

function alphaBounds(bitmap: LayerBitmap) {
    let left = bitmap.width, top = bitmap.height, right = -1, bottom = -1;
    for (let y = 0; y < bitmap.height; y++) for (let x = 0; x < bitmap.width; x++) {
        if (!bitmap.pixels[(y * bitmap.width + x) * 4 + 3]) continue;
        left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y);
    }
    return right < left ? { x: 0, y: 0, width: bitmap.width, height: bitmap.height } : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

function readTexts(svg: string): LayerText[] {
    const xml = cleanSvg(svg);
    const host = document.createElement("div");
    host.style.cssText = "all:initial;position:fixed;left:-100000px;visibility:hidden;pointer-events:none";
    const shadow = host.attachShadow({ mode: "closed" });
    const element = document.importNode(xml.documentElement, true); shadow.append(element); document.body.append(host);
    try {
        return [...element.querySelectorAll("text")].map((text, index) => {
            const computed = getComputedStyle(text);
            const value = (name: string, fallback: string) => computed.getPropertyValue(name) || fallback;
            const color = document.createElement("canvas").getContext("2d")!;
            color.fillStyle = value("fill", "#000000");
            return { index, text: text.textContent ?? "", family: value("font-family", "serif"), size: parseFloat(value("font-size", "16")),
                weight: value("font-weight", "400"), italic: value("font-style", "normal") === "italic", fill: color.fillStyle,
                spacing: parseFloat(value("letter-spacing", "0")) || 0, anchor: value("text-anchor", "start") };
        });
    } finally { host.remove(); }
}

function splitSvg(markup: string, width: number, height: number): { id: string; name: string; svg: string; visible: boolean }[] {
    const xml = cleanSvg(markup), root = xml.documentElement;
    root.setAttribute("width", String(width)); root.setAttribute("height", String(height));
    if (!root.hasAttribute("viewBox")) root.setAttribute("viewBox", `0 0 ${width} ${height}`);
    let children = [...root.children].filter(child => drawable.has(child.localName));
    while (children.length === 1 && children[0].localName === "g") {
        const inner = [...children[0].children].filter(child => drawable.has(child.localName));
        if (!inner.length) break;
        children = inner;
    }
    if (!children.length) throw new Error("SVG 中没有可编辑的图层");
    children.forEach((child, index) => child.setAttribute("data-editor-layer", String(index)));
    return children.map((child, index) => {
        const clone = root.cloneNode(true) as Element;
        const target = clone.querySelector(`[data-editor-layer="${index}"]`)!;
        const visible = child.getAttribute("display") !== "none" && child.getAttribute("visibility") !== "hidden" && (child as SVGElement).style?.display !== "none";
        for (const item of [...clone.querySelectorAll("[data-editor-layer]")]) if (item !== target) item.remove();
        target.removeAttribute("display"); target.removeAttribute("visibility"); (target as SVGElement).style?.removeProperty("display");
        for (const item of [...clone.querySelectorAll("*")].reverse()) if (item.localName === "g" && !item.children.length && !item.textContent && item !== target) item.remove();
        const name = child.getAttribute("data-name") || child.querySelector("title")?.textContent || child.getAttribute("id") || `图层 ${index + 1}`;
        return { id: `svg-${index}`, name, svg: serialize(clone), visible };
    });
}

export async function prepareLayerDocument(input: LayerEditorInput, signal: AbortSignal) {
    if (!(input.width > 0 && input.height > 0 && Number.isFinite(input.width) && Number.isFinite(input.height))) throw new Error("画面尺寸无效");
    const assets: LayerAssets = new Map();
    if (input.state) {
        const original = input.original ? { document: input.original, assets: new Map<string, LayerBitmap>() }
            : await prepareLayerDocument({ ...input, state: undefined }, signal);
        for (const [key, bitmap] of original.assets) assets.set(key, bitmap);
        const restored = structuredClone(input.state);
        for (const layer of [...restored.layers, ...input.original?.layers ?? []]) {
            if (layer.svg) { layer.svg = serialize(cleanSvg(layer.svg)); layer.texts = readTexts(layer.svg); }
            const source = layer.svg ? svgUrl(layer.svg) : [...input.files ?? [], ...input.editorFiles ?? []].find(file => file.id === layer.sourceId)?.source;
            if (!source) throw new Error(`图层「${layer.name}」的文件已丢失`);
            if (!assets.has(layerKey(layer))) assets.set(layerKey(layer), await loadBitmap(source, signal));
        }
        return { document: restored, original: original.document, assets };
    }
    const files = input.svg ? splitSvg(input.svg, input.width, input.height) : (input.files ?? []).map((file, index) => ({ ...file, name: file.name || (index ? `图层 ${index}` : "背景"), svg: undefined, visible: true }));
    const layers: Layer[] = [];
    for (const [index, file] of files.entries()) {
        const source = file.svg ? svgUrl(file.svg) : (file as LayerFile).source;
        const bitmap = await loadBitmap(source, signal);
        const texts = file.svg ? readTexts(file.svg) : [];
        const background = index === 0 && (!file.svg || !texts.length && (/background|背景/i.test(file.name) || bitmap.pixels.every((alpha, i) => i % 4 !== 3 || alpha === 255)));
        const crop = background ? { x: 0, y: 0, width: bitmap.width, height: bitmap.height } : alphaBounds(bitmap);
        const sx = input.width / bitmap.width, sy = input.height / bitmap.height;
        const layer: Layer = { id: file.id, sourceId: file.id, name: file.name!, kind: background ? "background" : texts.length ? "text" : file.svg ? "shape" : "image",
            visible: file.visible, locked: background, x: crop.x * sx, y: crop.y * sy, width: crop.width * sx, height: crop.height * sy,
            scale: 1, opacity: 1, crop, texts, svg: file.svg };
        layers.push(layer); assets.set(layerKey(layer), bitmap);
    }
    if (!layers.length) throw new Error("没有可编辑的图层");
    const document = { width: input.width, height: input.height, layers };
    return { document, original: document, assets };
}

export async function changeLayerText(layer: Layer, index: number, patch: Partial<LayerText>, assets: LayerAssets, signal: AbortSignal) {
    if (!layer.svg) return layer;
    const xml = cleanSvg(layer.svg), element = xml.querySelectorAll("text")[index];
    if (!element) throw new Error("文字元素不存在");
    const current = layer.texts[index], next = { ...current, ...patch };
    if (patch.text !== undefined) {
        const x = element.getAttribute("x") || "0";
        element.replaceChildren();
        next.text.split("\n").forEach((line, i) => {
            const span = xml.createElementNS(svgNamespace, "tspan");
            span.setAttribute("x", x); if (i) span.setAttribute("dy", "1.2em"); span.textContent = line || " "; element.append(span);
        });
    }
    const attributes = { "font-family": next.family, "font-size": String(next.size), "font-weight": next.weight, "font-style": next.italic ? "italic" : "normal", fill: next.fill, "letter-spacing": String(next.spacing), "text-anchor": next.anchor };
    for (const target of [element, ...element.querySelectorAll("tspan")]) for (const [key, value] of Object.entries(attributes)) {
        target.setAttribute(key, value); (target as SVGElement).style?.setProperty(key, value);
    }
    try {
        const loaded = await document.fonts.load(`${next.italic ? "italic " : ""}${next.weight} ${next.size}px ${next.family}`, next.text);
        const family = next.family.split(",")[0].trim().replace(/^['"]|['"]$/g, "");
        if (!loaded.length && !["serif", "sans-serif", "monospace", "system-ui", "cursive", "fantasy"].includes(family)) await new FontFace("LayerEditorFontProbe", `local(${JSON.stringify(family)})`).load();
    } catch { throw new Error(`字体「${next.family}」无法加载，请选择已安装的字体；修改内容仍保留在输入框中。`); }
    const svg = serialize(xml), bitmap = await loadBitmap(svgUrl(svg), signal), crop = alphaBounds(bitmap);
    const sx = layer.width / layer.crop.width, sy = layer.height / layer.crop.height;
    const updated = { ...layer, svg, texts: readTexts(svg), crop, width: crop.width * sx, height: crop.height * sy,
        x: layer.x + (crop.x - layer.crop.x) * sx * layer.scale, y: layer.y + (crop.y - layer.crop.y) * sy * layer.scale };
    assets.set(layerKey(updated), bitmap);
    return updated;
}

export function hitLayer(doc: LayerDocument, assets: LayerAssets, x: number, y: number) {
    return [...doc.layers].reverse().find(layer => {
        if (!layer.visible || layer.locked || layer.opacity === 0) return false;
        const dx = (x - layer.x) / (layer.width * layer.scale), dy = (y - layer.y) / (layer.height * layer.scale);
        if (dx < 0 || dy < 0 || dx >= 1 || dy >= 1) return false;
        const bitmap = assets.get(layerKey(layer));
        if (!bitmap) return false;
        const px = Math.floor(layer.crop.x + dx * layer.crop.width), py = Math.floor(layer.crop.y + dy * layer.crop.height);
        return bitmap.pixels[(py * bitmap.width + px) * 4 + 3] > 0;
    });
}

export function paintLayers(canvas: HTMLCanvasElement, doc: LayerDocument, assets: LayerAssets, only?: Layer) {
    canvas.width = doc.width; canvas.height = doc.height;
    const context = canvas.getContext("2d")!;
    context.clearRect(0, 0, canvas.width, canvas.height);
    for (const layer of only ? [only] : doc.layers) {
        if (!only && !layer.visible) continue;
        const bitmap = assets.get(layerKey(layer));
        if (!bitmap) throw new Error(`图层「${layer.name}」无法读取`);
        context.globalAlpha = layer.opacity;
        const crop = layer.crop;
        context.drawImage(bitmap.image, crop.x, crop.y, crop.width, crop.height, layer.x, layer.y, layer.width * layer.scale, layer.height * layer.scale);
    }
    context.globalAlpha = 1;
}

export function canvasBlob(canvas: HTMLCanvasElement) {
    return new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("无法导出图片")), "image/png"));
}

export async function exportLayerImage(layer: Layer, assets: LayerAssets, opacity = layer.opacity, frame?: LayerDocument): Promise<LayerEditorImage> {
    const canvas = document.createElement("canvas");
    if (frame) paintLayers(canvas, frame, assets, { ...layer, opacity });
    else {
        const bitmap = assets.get(layerKey(layer));
        if (!bitmap) throw new Error(`图层「${layer.name}」无法读取`);
        const context = canvas.getContext("2d")!;
        canvas.width = Math.max(1, Math.round(layer.width * layer.scale)); canvas.height = Math.max(1, Math.round(layer.height * layer.scale));
        context.globalAlpha = opacity;
        context.drawImage(bitmap.image, layer.crop.x, layer.crop.y, layer.crop.width, layer.crop.height, 0, 0, canvas.width, canvas.height);
    }
    return { name: layer.name, blob: await canvasBlob(canvas) };
}

export function exportLayerSvg(doc: LayerDocument, assets: LayerAssets, only?: Layer) {
    const xml = document.implementation.createDocument(svgNamespace, "svg"), root = xml.documentElement;
    root.setAttribute("width", String(doc.width)); root.setAttribute("height", String(doc.height)); root.setAttribute("viewBox", `0 0 ${doc.width} ${doc.height}`);
    for (const [index, layer] of (only ? [only] : doc.layers).entries()) {
        if (!only && !layer.visible) continue;
        const group = xml.createElementNS(svgNamespace, "g");
        group.setAttribute("data-name", layer.name); group.setAttribute("opacity", String(layer.opacity));
        const viewport = xml.createElementNS(svgNamespace, "svg");
        viewport.setAttribute("x", String(layer.x)); viewport.setAttribute("y", String(layer.y));
        viewport.setAttribute("width", String(layer.width * layer.scale)); viewport.setAttribute("height", String(layer.height * layer.scale));
        viewport.setAttribute("viewBox", `${layer.crop.x} ${layer.crop.y} ${layer.crop.width} ${layer.crop.height}`);
        if (layer.svg) {
            const svg = cleanSvg(layer.svg).documentElement;
            // 每层都有独立的引用空间，避免渐变、裁剪和蒙版 ID 相互覆盖。
            const ids = new Map([...svg.querySelectorAll("[id]")].map(element => [element.id, `layer${index}_${element.id}`]));
            for (const element of [svg, ...svg.querySelectorAll("*")]) {
                for (const attribute of [...element.attributes]) {
                    if (attribute.name === "id") element.setAttribute("id", ids.get(attribute.value)!);
                    else {
                        let value = attribute.value;
                        for (const [id, replacement] of ids) {
                            const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
                            value = value.replace(new RegExp(`url\\(\\s*['"]?#${escaped}['"]?\\s*\\)`, "g"), `url(#${replacement})`);
                            if (value === `#${id}`) value = `#${replacement}`;
                        }
                        element.setAttribute(attribute.name, value);
                    }
                }
                if (element.localName === "style") element.textContent = (element.textContent ?? "").replace(/#([\w-]+)/g, (match, id) => ids.has(id) ? `#${ids.get(id)}` : match);
            }
            const original = xml.createElementNS(svgNamespace, "svg");
            for (const attribute of [...svg.attributes]) if (attribute.name !== "xmlns") original.setAttribute(attribute.name, attribute.value);
            for (const child of [...svg.childNodes]) original.append(xml.importNode(child, true));
            viewport.append(original);
        } else {
            const bitmap = assets.get(layerKey(layer))!, canvas = document.createElement("canvas");
            canvas.width = bitmap.width; canvas.height = bitmap.height; canvas.getContext("2d")!.drawImage(bitmap.image, 0, 0);
            const image = xml.createElementNS(svgNamespace, "image");
            image.setAttribute("width", String(bitmap.width)); image.setAttribute("height", String(bitmap.height)); image.setAttribute("href", canvas.toDataURL("image/png")); viewport.append(image);
        }
        group.append(viewport); root.append(group);
    }
    return serialize(xml);
}

export async function exportLayerDocument(doc: LayerDocument, assets: LayerAssets): Promise<LayerEditorSave> {
    const canvas = document.createElement("canvas"); paintLayers(canvas, doc, assets);
    return { document: structuredClone(doc), composite: await canvasBlob(canvas), svg: doc.layers.some(layer => layer.svg) ? exportLayerSvg(doc, assets) : undefined };
}

export async function exportLayersPsd(doc: LayerDocument, assets: LayerAssets, canvas = document.createElement("canvas")) {
    const { writePsd } = await import("ag-psd");
    paintLayers(canvas, doc, assets);
    const children = doc.layers.map(layer => {
        // 保留画面外的像素，透明度交给 PSD 图层属性，避免重复叠加。
        const left = Math.floor(layer.x), top = Math.floor(layer.y);
        const x = layer.x - left, y = layer.y - top;
        const width = Math.ceil(x + layer.width * layer.scale), height = Math.ceil(y + layer.height * layer.scale);
        const pixels = document.createElement("canvas");
        paintLayers(pixels, { ...doc, width, height }, assets, { ...layer, x, y, opacity: 1 });
        return { name: layer.name, left, top, canvas: pixels, hidden: !layer.visible, opacity: layer.opacity, protected: { position: layer.locked } };
    });
    const bytes = writePsd({ width: canvas.width, height: canvas.height, canvas, children }, { noBackground: true });
    return new Blob([bytes], { type: "image/vnd.adobe.photoshop" });
}

export async function exportLayersZip(doc: LayerDocument, assets: LayerAssets, name: string) {
    const result = await exportLayerDocument(doc, assets), files: { name: string; data: BlobPart }[] = [{ name: "composite.png", data: result.composite }];
    if (result.svg) files.push({ name: "layers.svg", data: result.svg });
    const manifest = { width: doc.width, height: doc.height, source: name, layers: [] as object[] };
    for (const [index, layer] of doc.layers.entries()) {
        const filename = `${String(index + 1).padStart(2, "0")}_${layer.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_") || "图层"}.png`;
        const canvas = document.createElement("canvas"); paintLayers(canvas, doc, assets, layer);
        files.push({ name: filename, data: await canvasBlob(canvas) });
        manifest.layers.push({ file: filename, name: layer.name, kind: layer.kind, x: layer.x, y: layer.y, width: layer.width * layer.scale, height: layer.height * layer.scale, opacity: layer.opacity, visible: layer.visible, locked: layer.locked });
    }
    files.push({ name: "layers.json", data: JSON.stringify(manifest, null, 2) });
    return createZip(files);
}
