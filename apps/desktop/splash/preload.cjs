const { ipcRenderer } = require('electron');

function applyTheme(theme) {
    if (!theme || !["light", "dark"].includes(theme.mode)) return;
    const root = document.documentElement;
    root.dataset.theme = theme.mode;
    root.style.colorScheme = theme.mode;
    for (const [key, value] of Object.entries({ paper: theme.background, ink: theme.foreground, muted: theme.muted, accent: theme.accent, "accent-text": theme.accentText })) {
        if (typeof value === "string") root.style.setProperty("--" + key, value);
    }
}

ipcRenderer.on('splash:theme', (_, theme) => applyTheme(theme));

// 启动页只用隔离环境中的 DOM，不向页面提供任何 Node 或工作台接口。
window.addEventListener('DOMContentLoaded', () => {
    const byId = id => document.getElementById(id);
    const send = action => ipcRenderer.send('splash:action', action);
    byId('exit').onclick = () => send('exit');
    byId('retry').onclick = () => send('retry');
    byId('recover').onclick = () => send('recover');
    byId('confirm').onclick = () => send('update');
    let previous;
    function showUpdate(update, current) {
        const { version, required, status, error, size, received = 0, windowsInstaller, signed } = update;
        const busy = ['downloading', 'verifying', 'ready'].includes(status);
        const exitOnly = required || busy;
        if (!previous) {
            byId('title').textContent = required ? '需要更新无限画布' : '发现新版本';
            byId('details').textContent = `当前版本 ${current}` + (version ? `　最新版本 ${version}　·　${(size / 1e6).toFixed(1)} MB` : '');
            const install = windowsInstaller || update.macInstaller ? '更新后将自动重启。' : !signed ? '退出后请在文件夹中手动打开安装包。'
                : update.platform.startsWith('darwin') ? '请将新版拖入「应用程序」并替换旧版。' : '退出后请按提示手动安装。';
            byId('notice').textContent = (required ? '当前版本已停止支持，请更新后继续使用。' : '') + (version ? install : '');
            for (const item of update.changelog ?? []) {
                const row = document.createElement('p');
                const type = document.createElement('span');
                type.textContent = item.type;
                row.append(type, item.content);
                byId('notes').append(row);
            }
        }
        byId('error').hidden = !error;
        byId('error').textContent = error ?? '';
        byId('notes').hidden = busy;
        byId('transfer').hidden = !busy;
        if (busy) {
            const downloading = status === 'downloading';
            byId('progress').hidden = !downloading;
            byId('progress').value = received / size;
            byId('progress-label').textContent = downloading ? `正在下载更新　${Math.floor(received * 100 / size)}%`
                : status === 'verifying' ? '正在校验安装包…' : '正在准备安装…';
            byId('source').textContent = downloading ? (update.waiting ? '等待网络恢复…' : update.site ?? '正在连接…') : '';
        }
        byId('secondary').textContent = exitOnly ? '退出' : '稍后再说';
        byId('secondary').onclick = () => send(exitOnly ? 'exit' : 'later');
        byId('recover').hidden = !update.macInstaller || busy || !error;
        byId('confirm').hidden = busy || status === 'error';
        byId('confirm').textContent = status === 'failed' ? (update.macInstaller ? '重试更新' : '重试下载') : '立即更新';
        if (previous !== status && !busy) byId(required && version ? 'confirm' : 'secondary').focus();
        previous = status;
    }
    ipcRenderer.on('splash:state', (_, state) => {
        byId('exit').hidden = !!state.update;
        for (const logo of document.querySelectorAll('.logo:not([src])')) {
            logo.src = state.packaged ? './logo.svg' : '../../../packages/workbench/public/logo.svg';
        }
        byId('startup').hidden = !!state.update;
        byId('update').hidden = !state.update;
        if (state.update) return showUpdate(state.update, state.version);
        document.body.classList.toggle('failed', state.failed);
        byId('version').textContent = state.version;
        const measured = state.percent != null;
        byId('track').hidden = measured;
        byId('install-progress').hidden = !measured;
        byId('install-progress').value = state.percent ?? 0;
        byId('status').textContent = state.failed ? '暂时无法打开工作台，请重试。' : state.label + (measured ? `  ${state.percent}%` : '');
        byId('retry').hidden = !state.failed;
    });
});
