import assert from "node:assert/strict";
import { test } from "node:test";
import axios from "axios";
import { toModelError } from "../src/execute.ts";
import { ModelExecutionError, modelErrorMessages } from "@infinite-canvas/shared/model-http";

function apiError(statusCode: number, responseBody?: string) {
    return Object.assign(new Error("Request failed"), { name: "AI_APICallError", statusCode, responseBody });
}

test("文本协议保留上游 JSON 和纯文本错误说明", () => {
    for (const body of [JSON.stringify({ error: { message: "当前模型无可用渠道" } }), JSON.stringify({ message: "当前模型无可用渠道" }), "当前模型无可用渠道"]) {
        const error = toModelError(apiError(503, body));
        assert.ok(error instanceof ModelExecutionError);
        assert.equal(error.code, "MODEL_BUSY");
        assert.equal(error.message, "当前模型无可用渠道");
    }
});

test("文本协议缺少可展示说明时按 HTTP 状态提示", () => {
    for (const [status, code] of [[401, "MODEL_AUTH"], [403, "MODEL_AUTH"], [404, "MODEL_NOT_FOUND"], [429, "MODEL_LIMITED"], [502, "MODEL_BAD_GATEWAY"], [503, "MODEL_BUSY"]] as const) {
        const error = toModelError(apiError(status, "<html>gateway error</html>"));
        assert.ok(error instanceof ModelExecutionError);
        assert.equal(error.code, code);
        assert.equal(error.message, modelErrorMessages[code]);
    }
});

test("内部异常不作为服务说明展示，已有错误和取消保持原样", () => {
    const internal = toModelError(new Error("C:\\private\\internal.ts stack"));
    assert.ok(internal instanceof ModelExecutionError);
    assert.equal(internal.message, modelErrorMessages.MODEL_FAILED);
    const known = new ModelExecutionError("MODEL_UNAVAILABLE");
    assert.equal(toModelError(known), known);
    const cancelled = new DOMException("Aborted", "AbortError");
    assert.equal(toModelError(cancelled), cancelled);
    const network = toModelError(new axios.AxiosError("Network Error"));
    assert.ok(network instanceof ModelExecutionError);
    assert.equal(network.message, "Network Error");
});
