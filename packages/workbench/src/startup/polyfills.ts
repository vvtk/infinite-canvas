import "core-js/modules/es.array.find-last.js";
import "core-js/modules/es.array.find-last-index.js";
import "core-js/modules/es.array.to-reversed.js";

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
