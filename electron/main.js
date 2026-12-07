const path = require('path');
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  clipboard,
  nativeImage,
  shell,
} = require('electron');
const { createLanDropServer } = require('../server/app');

let mainWindow = null;
let tray = null;
let serverInstance = null;
let serverInfo = null;
let isQuitting = false;

// 生成简洁的绿色托盘图标（无需外部 png 文件依赖）
function createTrayIcon() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
    <rect width="64" height="64" rx="14" fill="#10b981"/>
    <path d="M36 12L19 35h12l-3 17 17-23H33l3-17z" fill="#ffffff"/>
  </svg>`;
  const dataUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  return nativeImage.createFromDataURL(dataUrl).resize({ width: 20, height: 20 });
}

function createWindow(port) {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 820,
    minHeight: 560,
    title: 'LanDrop 局域网传输控制台',
    backgroundColor: '#f1f5f9',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadURL(`http://127.0.0.1:${port}`);

  // 外部链接用系统默认浏览器打开
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  // 关闭窗口时隐藏到系统托盘，保持局域网传输服务后台在线
  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });
}

function setupTray() {
  try {
    tray = new Tray(createTrayIcon());
    const primaryIp = serverInfo?.addresses?.[0]?.address || '127.0.0.1';
    const lanUrl = `http://${primaryIp}:${serverInfo.port}`;

    tray.setToolTip(`LanDrop 传输控制台 (${lanUrl})`);
    const contextMenu = Menu.buildFromTemplate([
      {
        label: '打开控制台窗口',
        click: () => {
          if (mainWindow) {
            mainWindow.show();
            mainWindow.focus();
          }
        },
      },
      {
        label: `复制局域网地址 (${lanUrl})`,
        click: () => clipboard.writeText(lanUrl),
      },
      {
        label: '打开本地文件存储目录',
        click: () => shell.openPath(path.join(serverInfo.dataDir, 'files')),
      },
      { type: 'separator' },
      {
        label: '彻底退出 LanDrop',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]);

    tray.setContextMenu(contextMenu);
    tray.on('click', () => {
      if (!mainWindow) return;
      if (mainWindow.isVisible()) {
        mainWindow.focus();
      } else {
        mainWindow.show();
      }
    });
  } catch (err) {
    console.warn('Tray initialization skipped:', err.message);
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    const port = Number(process.env.PORT || 17890);
    const defaultDataDir = app.isPackaged
      ? path.join(app.getPath('userData'), 'data')
      : path.join(__dirname, '..', 'data');
    const dataDir = process.env.LANDROP_DATA_DIR || defaultDataDir;
    const webDistDir = path.join(__dirname, '..', 'web', 'dist');

    serverInstance = createLanDropServer({
      dataDir,
      webDistDir,
      port,
      onOpenFolder: (dir) => {
        shell.openPath(dir);
      },
    });

    serverInfo = await serverInstance.start();
    createWindow(serverInfo.port);
    setupTray();
  });

  app.on('activate', () => {
    if (mainWindow) {
      mainWindow.show();
    }
  });

  app.on('before-quit', async () => {
    isQuitting = true;
    if (serverInstance) {
      await serverInstance.stop();
      serverInstance = null;
    }
  });
}
