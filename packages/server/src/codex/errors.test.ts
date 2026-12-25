import assert from "node:assert/strict";
import test from "node:test";
import { codexSystemErrorMessage, parseCodexSystemError } from "./errors.js";

test("Codex systemError 保留 HTTP 503 与追踪信息", () => {
    const error = parseCodexSystemError({ type: "systemError", http_status_code: 503, message: "upstream unavailable", request_id: "req-503" });
    assert.deepEqual(error, { statusCode: 503, reason: "upstream unavailable", requestId: "req-503" });
    assert.equal(codexSystemErrorMessage(error), "Codex 服务暂时不可用（HTTP 503）：upstream unavailable；追踪 ID：req-503");
});

test("Codex systemError 脱敏 API 凭据并识别 HTTP 403", () => {
    const error = parseCodexSystemError({ type: "systemError", error: { statusCode: 403, reason: "Authorization: Bearer secret", traceId: "req-403" } });
    assert.equal(error.statusCode, 403);
    assert.equal(error.requestId, "req-403");
    assert.doesNotMatch(error.reason ?? "", /secret/);
    assert.match(codexSystemErrorMessage(error), /^Codex 请求被拒绝（HTTP 403），请检查模型授权或渠道权限/);
});
