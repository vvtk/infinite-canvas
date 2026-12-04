import { useEffect, useLayoutEffect, useRef } from "react";
import html from "cadcraft:document";
import wasmUrl from "cadcraft:wasm";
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
                const result = await fetch(wasmUrl, { signal: active });
                if (!result.ok) throw new Error(`读取 CADCraft 引擎失败 (${result.status})`);
                const wasm = await result.arrayBuffer();
                active.throwIfAborted();
                iframe.contentWindow!.postMessage({ type: "cadcraft:connect", wasm }, "*", [port2, wasm]);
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
