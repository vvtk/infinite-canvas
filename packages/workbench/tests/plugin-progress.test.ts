import assert from "node:assert/strict";
import test from "node:test";
import { installStep, installSummary, readInstallBytes, type InstallTask } from "@infinite-canvas/shared/install-progress";
import { useInstallStore } from "../src/stores/use-install-store";

const task = (id: string): InstallTask => ({ id, name: id, pluginId: id, kind: "plugin", action: "install", status: "pending", stage: "等待安装", progress: 0 });

test("插件进度按任务汇总，未知长度不模拟，失败不计为完成", async () => {
    const a = { ...task("a"), ...installStep("downloading", "下载", 1, 4, 50, 100) };
    const b = { ...task("b"), status: "completed" as const };
    assert.equal(installSummary([a, b]).progress, 68);
    assert.equal(installSummary([{ ...a, progress: undefined }, b]).progress, undefined);
    assert.equal(installSummary([{ ...a, status: "failed" }, b]).completed, 1);
    const reports: number[] = [];
    const bytes = await readInstallBytes(new Response("abc", { headers: { "content-length": "3" } }), n => reports.push(n));
    assert.deepEqual(reports, [0, 3]);
    assert.equal(new TextDecoder().decode(bytes), "abc");
});

test("插件安装同 ID 合并，取消的迟到回执不覆盖新任务，失败查看后清理", () => {
    const { receive, step, setOpen } = useInstallStore.getState();
    const tasks = () => useInstallStore.getState().tasks;
    receive([task("old"), task("next")]);
    step("old", { status: "cancelled", stage: "已取消" });
    step("old", { status: "completed", stage: "已完成" });
    step("next", { status: "failed", stage: "失败" });
    assert.deepEqual(tasks().map(t => t.id), ["next"]);
    setOpen(true);
    receive([{ ...task("new"), pluginId: "next" }]);
    step("new", { status: "completed", stage: "已完成" });
    assert.deepEqual(tasks().map(t => t.id), ["new"]);
    setOpen(false);
    assert.deepEqual(tasks(), []);
    receive([{ ...task("failed"), status: "failed" }]);
    setOpen(true);
    setOpen(false);
    assert.deepEqual(tasks(), []);
});
