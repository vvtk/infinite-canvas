import assert from "node:assert/strict";
import { test } from "node:test";
import { captureCadView, cadViewInput, getCadView, setCadView, type CadView, type CadViewInput } from "../src/editor/view";

function fixture(theme = "light") {
    const calls: [string, unknown][] = [];
    const view = { center: [50, 25], height: 100, twist: 0, viewportPx: [1200, 600] } as CadView;
    const extents = [[0, 0], [100, 50]];
    const api = {
        async execute(command: string, params?: unknown) {
            calls.push([command, params]);
            const input = params as Record<string, any>;
            if (command === "view.get") return { ...view };
            if (command === "view.set") { view.center = input.center; view.height = input.height; }
            if (command === "pan") view.center = view.center.map((value, index) => value - input.delta[index]) as [number, number];
            if (command === "zoom.extents") { view.center = [50, 25]; view.height = 60; }
            if (command === "zoom" && input.mode === "scale") view.height /= input.factor;
            if (command === "zoom" && input.mode === "window") {
                view.center = input.p1.map((value: number, index: number) => (value + input.p2[index]) / 2);
                view.height = Math.max(input.p2[1] - input.p1[1], (input.p2[0] - input.p1[0]) / 2);
            }
            return null;
        },
        async request(method: string, params?: unknown) {
            calls.push([method, params]);
            if (method === "drawing.inspect") return { extents, space: "Model" };
            if (method === "ui.inspect") return { theme };
            if (method === "ui.render") return { pngBase64: btoa("png"), width: 1200, height: 600 };
            throw new Error(`意外请求 ${method}`);
        },
    };
    return { api, calls, view, extents };
}

test("CAD 视图按图纸坐标平移、缩放、定位、框选，并返回引擎实际取景", async () => {
    const { api, calls, view, extents } = fixture();
    assert.deepEqual(await getCadView(api), { ...view, extents, space: "Model" });
    assert.deepEqual((await setCadView(api, { action: "pan", delta: [10, -5] })).center, [60, 20]);
    assert.ok(calls.some(([name, input]) => name === "pan" && JSON.stringify(input) === JSON.stringify({ delta: [-10, 5] })));
    assert.equal((await setCadView(api, { action: "zoom", factor: 2 })).height, 50);
    assert.equal((await setCadView(api, { action: "zoom", factor: 0.5 })).height, 100);
    assert.deepEqual((await setCadView(api, { action: "center", center: [-10, 30] })).center, [-10, 30]);
    assert.equal(view.height, 100);
    assert.equal((await setCadView(api, { action: "center", center: [0, 0], height: 20 })).height, 20);
    const window = await setCadView(api, { action: "window", min: [10, 20], max: [90, 30] });
    assert.deepEqual(window.center, [50, 25]);
    assert.equal(window.height, 40, "矩形取景应回读引擎按视口比例调整后的高度");
    assert.equal((await setCadView(api, { action: "fit" })).height, 60);
});

test("CAD 拒绝无效取景、坐标和倍率，不发送引擎命令", async () => {
    const { api, calls } = fixture();
    for (const input of [
        { action: "zoom", factor: 0 }, { action: "zoom", factor: -1 }, { action: "zoom", factor: Infinity },
        { action: "center", center: [NaN, 0] }, { action: "center", center: [0, 0], height: 0 },
        { action: "pan", delta: [1] }, { action: "fit", command: "erase" },
        { action: "window", min: [10, 0], max: [0, 10] }, { action: "window", min: [0, 0], max: [10, 0] },
    ]) {
        await assert.rejects(setCadView(api, input as CadViewInput));
    }
    assert.equal(calls.length, 0);
    assert.equal(cadViewInput.safeParse({ action: "zoom", factor: 0.25 }).success, true);
});

test("CAD 截图保留当前取景、绘图区比例与浅深背景，不输出编辑器 UI", async () => {
    for (const theme of ["light", "dark"]) {
        const { api, calls } = fixture(theme);
        const result = await captureCadView(api);
        assert.equal(new TextDecoder().decode(result.bytes), "png");
        assert.deepEqual([result.width, result.height], [1200, 600]);
        assert.deepEqual(calls.at(-1), ["ui.render", { fit: false, width: 1200, height: 600, background: theme === "light" ? "white" : "dark" }]);
        assert.equal(calls.some(([name]) => name === "zoom.extents" || name === "ui.screenshot"), false);
    }
    const { api, view, calls } = fixture();
    view.viewportPx = [0, 0];
    await assert.rejects(captureCadView(api), /尚未就绪/);
    assert.equal(calls.some(([name]) => name === "ui.render"), false);
});
