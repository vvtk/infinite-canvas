const { ipcRenderer } = require('electron');

// 启动页只用隔离环境中的 DOM，不向页面提供任何 Node 或工作台接口。
window.addEventListener('DOMContentLoaded', () => {
    const byId = id => document.getElementById(id);
    const send = action => ipcRenderer.send('splash:action', action);
    byId('exit').onclick = () => send('exit');
    byId('retry').onclick = () => send('retry');
    ipcRenderer.on('splash:state', (_, state) => {
        document.body.classList.toggle('packaged', state.packaged);
        document.body.classList.toggle('failed', state.failed);
        byId('version').textContent = state.version;
        byId('status').textContent = state.failed ? '暂时无法打开工作台，请重试。' : state.label;
        byId('retry').hidden = !state.failed;
    });
});
