import assert from "node:assert/strict";
import { test } from "node:test";
import { accountChannelPrefix } from "@infinite-canvas/shared/models";
import { searchWeb } from "@infinite-canvas/model-runtime/web-search";

const channel = { baseUrl: "https://search.invalid/gateway/v1/", model: "chat-model", apiKey: "test-key" };

test("联网搜索按渠道选择模型，浏览器代理与本地服务复用同一请求", async t => {
    const upstream = { results: [{ title: "示例", url: "https://source.invalid/" }] };
    const request = t.mock.method(globalThis, "fetch", async (_url: string, _init: RequestInit) => Response.json(upstream));
    const signal = new AbortController().signal;
    const ids = new Set<string>();
    for (const [groupId, mapped, model] of [[`${accountChannelPrefix}test:models`, true, "gpt-6.2-sol"], ["private", false, "chat-model"]] as const) {
        const mapUrl = mapped ? (url: string) => `https://proxy.invalid/${url}` : undefined;
        assert.deepEqual(await searchWeb({ ...channel, groupId }, "绘图标准", signal, mapUrl), upstream);
        const [url, init] = request.mock.calls.at(-1)!.arguments;
        assert.equal(url, `${mapped ? "https://proxy.invalid/" : ""}https://search.invalid/gateway/v1/alpha/search`);
        assert.equal(init.method, "POST");
        assert.deepEqual(init.headers, { Authorization: "Bearer test-key", "Content-Type": "application/json" });
        const { id, ...body } = JSON.parse(String(init.body));
        assert.match(id, /^req_[0-9a-f]{32}$/);
        ids.add(id);
        assert.deepEqual(body, {
            model,
            input: [{ role: "user", content: "绘图标准" }],
            commands: { search_query: [{ q: "绘图标准" }] },
        });
        assert.equal(init.signal, signal);
    }
    assert.equal(ids.size, 2);
});

test("联网搜索拒绝上游失败，并将停止信号传给正在进行的请求", async t => {
    const request = t.mock.method(globalThis, "fetch", async (_url: string, _init: RequestInit) => new Response("upstream unavailable", { status: 503 }));
    await assert.rejects(searchWeb(channel, "绘图标准"), /503/);
    request.mock.mockImplementationOnce(async () => Response.json({ error: { message: "下游失败" } }));
    await assert.rejects(searchWeb(channel, "绘图标准"), /Invalid web search response/);
    const controller = new AbortController();
    request.mock.mockImplementation((_url, { signal }: RequestInit) => new Promise((_resolve, reject) => {
        signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
    }));
    const pending = searchWeb(channel, "绘图标准", controller.signal);
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    await assert.rejects(searchWeb(channel, "绘图标准", controller.signal), { name: "AbortError" });
    assert.equal(request.mock.callCount(), 3);
});
