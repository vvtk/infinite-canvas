import { app, BrowserWindow, dialog } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readStartupTheme, windowBackgroundColor } from './theme.mjs';

const labels = {
    service: '正在启动本地服务…', preflight: '正在准备 AutoCAD / SketchUp 连接组件…', 'preflight-failed': '连接组件准备未完成，正在继续启动…', workspace: '正在加载工作区…', projects: '正在加载项目…',
    plugins: '正在加载插件…', rendering: '正在准备工作台…',
};

export function createSplash(updates, reveal, retry) {
    const file = join(app.getAppPath(), 'splash', 'index.html');
    const theme = readStartupTheme();
    const splash = new BrowserWindow({
        title: '无限画布', width: 460, height: 300, center: true, frame: false, resizable: false,
        show: false, skipTaskbar: true, backgroundColor: windowBackgroundColor(theme),
        webPreferences: { preload: join(app.getAppPath(), 'splash', 'preload.cjs'), sandbox: true,
            contextIsolation: true, nodeIntegration: false, devTools: false },
    });
    const contents = splash.webContents;
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', event => event.preventDefault());
    let phase = 'service';
    let update;
    let shown = false;
    let finished = false;
    function refresh() {
        if (!shown || splash.isDestroyed() || finished) return;
        const checking = update?.status === 'checking';
        const prompt = update?.open || update?.required;
        if (!checking && !prompt && phase === 'ready') {
            finished = true;
            reveal();
            splash.destroy();
            return;
        }
        contents.send('splash:state', {
            version: `v${app.getVersion()}`, packaged: app.isPackaged,
            label: checking ? '正在检测更新…' : labels[phase], failed: phase === 'failed',
            update: prompt ? update : undefined,
        });
    }
    contents.ipc.on('splash:action', (event, action) => {
        if (event.senderFrame !== contents.mainFrame || contents.getURL() !== pathToFileURL(file).href || finished) return;
        if (action === 'exit') return app.quit();
        if (update?.open || update?.required) return void updates.startupAction(action);
        if (action === 'retry' && phase === 'failed') {
            phase = 'workspace';
            refresh();
            retry();
        }
    });
    splash.once('closed', () => { if (!finished) app.quit(); });
    function failed() {
        if (finished || splash.isDestroyed()) return;
        dialog.showErrorBox('无法启动无限画布', '启动画面加载失败，请检查应用文件后重试。');
        app.quit();
    }
    contents.once('render-process-gone', failed);
    contents.once('preload-error', failed);
    void splash.loadFile(file).then(() => {
        if (splash.isDestroyed()) return;
        shown = true;
        contents.send('splash:theme', theme);
        refresh();
        if (!finished) splash.show();
    }, failed);
    updates.start(state => { update = state; refresh(); });
    return next => {
        if (phase === 'failed' || (!Object.hasOwn(labels, next) && next !== 'ready' && next !== 'failed')) return;
        phase = next;
        refresh();
    };
}
