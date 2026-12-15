import "core-js/modules/es.array.find-last.js";
import "core-js/modules/es.array.find-last-index.js";
import "core-js/modules/es.array.to-reversed.js";
import { ReadableStream as Readable, TransformStream as Transform } from "web-streams-polyfill";

if (typeof AbortSignal.any !== "function") {
    AbortSignal.any = (signals) => {
        const controller = new AbortController();
        for (const signal of new Set(signals)) {
            if (signal.aborted) {
                controller.abort(signal.reason);
                break;
            }
            // 任一来源取消时，同时移除所有来源上的监听器。
            signal.addEventListener("abort", () => controller.abort(signal.reason), { signal: controller.signal });
        }
        return controller.signal;
    };
}

// eventsource-parser 加载时会继承 TransformStream，流式响应还需接入 fetch 的原生流。
if (typeof TransformStream === "undefined") {
    Object.assign(globalThis, { TransformStream: Transform });
}
if (!ReadableStream.prototype.pipeThrough) {
    Object.defineProperty(ReadableStream.prototype, "pipeThrough", {
        configurable: true,
        writable: true,
        value(this: ReadableStream, transform: Transform, options?: StreamPipeOptions) {
            return Readable.from(this).pipeThrough(transform, options);
        },
    });
}
if (typeof TextDecoderStream === "undefined") {
    globalThis.TextDecoderStream = class extends TransformStream<BufferSource, string> {
        readonly encoding: string;
        readonly fatal: boolean;
        readonly ignoreBOM: boolean;

        constructor(label?: string, options?: TextDecoderOptions) {
            const decoder = new TextDecoder(label, options);
            super({
                transform(chunk, controller) {
                    const text = decoder.decode(chunk, { stream: true });
                    if (text) controller.enqueue(text);
                },
                flush(controller) {
                    const text = decoder.decode();
                    if (text) controller.enqueue(text);
                },
            });
            this.encoding = decoder.encoding;
            this.fatal = decoder.fatal;
            this.ignoreBOM = decoder.ignoreBOM;
        }
    };
}

// React 开发版会用对象参数调用 performance.measure，旧版 Firefox 只接受标记名。
if (import.meta.env?.DEV && typeof PerformanceMeasure !== "undefined" && !("detail" in PerformanceMeasure.prototype)) {
    Object.assign(console, { timeStamp: undefined });
}
