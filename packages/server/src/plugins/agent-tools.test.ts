import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createCanvasMcpServer } from "../server/mcp.js";

test("外部 MCP 暴露插件查询与安装，校验参数并保留项目绑定", async t => {
    const calls: unknown[] = [];
    const server = createCanvasMcpServer(async (name, input, _client, projectId) => {
        calls.push({ name, input, projectId });
        return { status: "active" };
    });
    const client = new Client({ name: "plugin-test", version: "1.0.0" });
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    t.after(async () => { await client.close(); await server.close(); });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    assert.equal(tools.find(tool => tool.name === "canvas_list_plugins")?.annotations?.readOnlyHint, true);
    const install = tools.find(tool => tool.name === "canvas_install_plugin")!;
    assert.equal(install.annotations?.readOnlyHint, false);
    assert.deepEqual(install.inputSchema.required, ["name"]);
    const result = await client.callTool({ name: install.name, arguments: { name: "canvas-plugin-cadcraft", projectId: "original" } });
    assert.notEqual(result.isError, true);
    assert.deepEqual(calls, [{ name: install.name, input: { name: "canvas-plugin-cadcraft" }, projectId: "original" }]);
    const rejected = await client.callTool({ name: install.name, arguments: { name: "canvas-plugin-cadcraft", registry: "https://other.invalid/index.json" } });
    assert.equal(rejected.isError, true);
    assert.equal(calls.length, 1);
});
