// 仅服务发起的任务需要跨工作台加载回放。页面发起的安装由请求持有，按 ID 转发步骤。
export function createDesktopInstalls(send, splash) {
    const tasks = new Map();
    let startupIds;
    let timer;
    function release() {
        clearTimeout(timer);
        startupIds = undefined;
        splash(undefined);
    }
    function refresh() {
        if (!startupIds) return;
        const batch = startupIds.map(id => tasks.get(id)).filter(Boolean);
        const active = batch.filter(task => !['completed', 'failed', 'cancelled'].includes(task.status));
        if (!active.length) return release();
        const current = active.find(t => t.status !== 'pending' && t.status !== 'loading') ?? active[0];
        const percent = active.every(t => t.progress != null)
            ? Math.floor(batch.reduce((sum, task) => sum + (task.progress ?? 0), 0) / batch.length) : undefined;
        splash({ label: `${current.name} · ${current.stage}`, percent });
    }
    function receive({ tasks: incoming, preflight, id, step }) {
        if (incoming) {
            for (const task of incoming) tasks.set(task.id, task);
            if (preflight) {
                startupIds = incoming.map(task => task.id);
                timer = setTimeout(release, 60_000);
            }
            send({ tasks: incoming });
        } else {
            const task = tasks.get(id);
            if (task) {
                const error = step.status === 'failed' && task.kind === 'runtime' ? `${task.stage.replace(/^正在/, '')}：${step.error}` : step.error;
                const next = { ...task, received: undefined, total: undefined, progress: undefined, ...step, error };
                tasks.set(id, next);
                send({ tasks: [next] });
            } else send({ id, step });
        }
        refresh();
    }
    return {
        receive,
        busy: () => [...tasks.values()].some(task => !['completed', 'failed', 'cancelled'].includes(task.status)),
        replay() { send({ tasks: [...tasks.values()] }); },
        loaded(id, success) {
            if (tasks.get(id)?.status !== 'loading') return;
            receive({ id, step: success ? { status: 'completed', stage: '已安装', progress: 100 }
                : { status: 'failed', stage: '加载失败', error: '插件启动失败，请停用后重新启用，或更新插件。' } });
        },
        forget(ids) {
            for (const id of ids) {
                if (['completed', 'failed', 'cancelled'].includes(tasks.get(id)?.status)) tasks.delete(id);
            }
        },
        dispose() { clearTimeout(timer); },
    };
}
