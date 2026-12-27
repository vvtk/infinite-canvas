import assert from 'node:assert/strict';
import test from 'node:test';
import { createDesktopInstalls } from './splash/installs.mjs';

const tasks = ['a', 'b', 'c', 'd'].map(id => ({ id, name: id, status: 'pending', stage: '等待安装', progress: 0 }));

test('四项插件预装共用 60 秒，超时后继续上报，回放不重启等待', t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const events = [], splash = [];
    const installs = createDesktopInstalls(event => events.push(event), state => splash.push(state));
    installs.receive({ tasks, preflight: true });
    t.mock.timers.tick(59_999);
    installs.receive({ id: 'a', step: { status: 'completed', progress: 100 } });
    assert.equal(splash.at(-1).percent, 25);
    t.mock.timers.tick(1);
    assert.equal(splash.at(-1), undefined);
    installs.receive({ id: 'b', step: { status: 'downloading', received: 1 } });
    installs.replay();
    assert.equal(events.at(-1).tasks[1].received, 1);
    assert.equal(splash.at(-1), undefined);
    assert.equal(splash.length, 3);
});

test('插件加载确认与安装失败均可提前放行，普通任务不阻塞启动', t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const events = [], splash = [];
    const installs = createDesktopInstalls(event => events.push(event), state => splash.push(state));
    installs.receive({ tasks: tasks.slice(0, 2), preflight: true });
    installs.receive({ tasks: tasks.slice(2) });
    installs.receive({ id: 'a', step: { status: 'failed' } });
    installs.receive({ id: 'b', step: { status: 'loading' } });
    assert.ok(splash.at(-1));
    installs.loaded('b', true);
    assert.equal(splash.at(-1), undefined);
    installs.forget(['a', 'b', 'c']);
    installs.replay();
    assert.deepEqual(events.at(-1).tasks.map(task => task.id), ['c', 'd']);
    t.mock.timers.tick(60_000);
    assert.equal(splash.filter(state => !state).length, 1);
});
