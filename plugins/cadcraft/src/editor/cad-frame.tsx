import { useEffect, useLayoutEffect, useRef } from "react";
import html from "cadcraft:document";
import wasmUrl from "cadcraft:wasm";
import fontUrl from "cadcraft:cjk-font";
import { connectEditor, type CadRequest } from "./bridge";
import { errorText, type CadEvent } from "./protocol";

export type EditorEvent = Exclude<CadEvent, { type: "reply" }>;

export function CadFrame({ signal, locked, hidden, onEvent }: {
    signal: AbortSignal;
    locked: boolean;
    hidden: boolean;
    onEvent(event: EditorEvent, request: CadRequest): void;
}) {
    const frame = useRef<HTMLIFrameElement>(null);
    const events = useRef(onEvent);
    useLayoutEffect(() => { events.current = onEvent; }, [onEvent]);
    // 锁定时先释放 iframe 的键盘焦点。
    useLayoutEffect(() => { if (locked) frame.current?.blur(); }, [locked]);
    useEffect(() => {
        const iframe = frame.current!;
        const controller = new AbortController();
        const active = AbortSignal.any([signal, controller.signal]);
        const { port1, port2 } = new MessageChannel();
        const request = connectEditor(port1, active, event => events.current(event, request));
        iframe.addEventListener("load", async () => {
            try {
                const load = async (url: string, name: string) => {
                    const result = await fetch(url, { signal: active });
                    if (!result.ok) throw new Error(`读取 CADCraft ${name}失败 (${result.status})`);
                    return result.arrayBuffer();
                };
                const [wasm, font] = await Promise.all([load(wasmUrl, "引擎"), load(fontUrl, "中文字体")]);
                active.throwIfAborted();
                iframe.contentWindow!.postMessage({ type: "cadcraft:connect", wasm, font }, "*", [port2, wasm, font]);
            } catch (error) {
                if (!active.aborted) events.current({ type: "failed", error: errorText(error) }, request);
            }
        }, { once: true, signal: active });
        iframe.srcdoc = html;
        return () => { controller.abort(); port2.close(); };
    }, [signal]);
    return <iframe ref={frame} title="CADCraft 绘图编辑器" sandbox="allow-scripts"
        aria-hidden={hidden} inert={locked} tabIndex={locked ? -1 : 0}
        className={`block size-full border-0${hidden ? " pointer-events-none absolute inset-0 opacity-0" : ""}`} />;
}
