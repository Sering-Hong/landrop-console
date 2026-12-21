const fs = require('fs');
const path = require('path');
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  clipboard,
  dialog,
  nativeImage,
  powerMonitor,
  shell,
} = require('electron');
const { createLanDropServer } = require('../server/app');
const { getLanAddresses } = require('../server/network');

let mainWindow = null;
let tray = null;
let serverInstance = null;
let serverInfo = null;
let isQuitting = false;
let isShuttingDown = false;

const APP_ICON_PATH = path.join(__dirname, '..', 'build', 'icon.png');

/**
 * 使用 Electron 内置 nativeImage 生成等比缩放 JPEG 缩略图，返回原图宽高
 */
async function generateThumbnail(inputPath, outputPath, maxSize = 480) {
  const img = nativeImage.createFromPath(inputPath);
  if (!img || img.isEmpty()) return null;
  const size = img.getSize();
  if (!size || !size.width || !size.height) return null;

  const maxDim = Math.max(size.width, size.height);
  let resized = img;
  if (maxDim > maxSize) {
    const scale = maxSize / maxDim;
    resized = img.resize({
      width: Math.max(1, Math.round(size.width * scale)),
      height: Math.max(1, Math.round(size.height * scale)),
      quality: 'good',
    });
  }

  const jpegBuf = resized.toJPEG(78);
  await fs.promises.writeFile(outputPath, jpegBuf);
  return { width: size.width, height: size.height };
}

// 优先从 build/icon.png 加载 22x22 托盘图标，仅在缺失时回退到 SVG
function createTrayIcon() {
  if (fs.existsSync(APP_ICON_PATH)) {
    const pngImg = nativeImage.createFromPath(APP_ICON_PATH);
    if (!pngImg.isEmpty()) {
      return pngImg.resize({ width: 22, height: 22, quality: 'best' });
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
    <rect width="64" height="64" rx="14" fill="#10b981"/>
    <path d="M36 12L19 35h12l-3 17 17-23H33l3-17z" fill="#ffffff"/>
  </svg>`;
  const dataUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  return nativeImage.createFromDataURL(dataUrl).resize({ width: 22, height: 22 });
}

function getCurrentLanUrl() {
  const addresses = getLanAddresses();
  const primaryIp = addresses[0]?.address || '127.0.0.1';
  const port = serverInfo?.port || 17890;
  return `http://${primaryIp}:${port}`;
}

function refreshTray() {
  if (!tray || !serverInfo) return;
  const lanUrl = getCurrentLanUrl();
  tray.setToolTip(`LanDrop 传输控制台 (${lanUrl})`);
  const contextMenu = Menu.buildFromTemplate([
    {
      label: '打开控制台窗口',
      click: () => {
        if (mainWindow) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    {
      label: `复制局域网地址 (${lanUrl})`,
      click: () => {
        // 点击时实时读取最新局域网 IP，防止休眠唤醒/切换 Wi-Fi 后复制旧地址
        clipboard.writeText(getCurrentLanUrl());
      },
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
}

function createWindow(port) {
  const winOptions = {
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
  };
  if (fs.existsSync(APP_ICON_PATH)) {
    winOptions.icon = APP_ICON_PATH;
  }

  mainWindow = new BrowserWindow(winOptions);
  mainWindow.loadURL(`http://127.0.0.1:${port}`);

  // 外部链接用系统默认浏览器打开，默认拒绝所有新窗口
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  // 仅当系统托盘可用且非退出状态时隐藏到托盘，否则正常关闭退出
  mainWindow.on('close', (e) => {
    if (tray !== null && !isQuitting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });
}

function setupTray() {
  try {
    tray = new Tray(createTrayIcon());
    refreshTray();

    tray.on('click', () => {
      if (!mainWindow) return;
      if (mainWindow.isVisible()) {
        mainWindow.focus();
      } else {
        mainWindow.show();
      }
    });
  } catch (err) {
    tray = null;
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

  app
    .whenReady()
    .then(async () => {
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
        generateThumbnail,
        onOpenFolder: (dir) => {
          shell.openPath(dir);
        },
        onNetworkChange: () => {
          refreshTray();
        },
      });

      serverInfo = await serverInstance.start();
      setupTray();
      createWindow(serverInfo.port);

      powerMonitor.on('resume', () => {
        refreshTray();
      });
    })
    .catch((err) => {
      console.error('Failed to start LanDrop desktop app:', err);
      dialog.showErrorBox(
        'LanDrop 启动失败',
        `本地传输服务启动失败，请检查端口是否被占用或重试：\n\n${err?.message || String(err)}`
      );
      isQuitting = true;
      app.quit();
    });

  app.on('activate', () => {
    if (mainWindow) {
      mainWindow.show();
    }
  });

  app.on('before-quit', (e) => {
    isQuitting = true;
    if (isShuttingDown) return;
    if (!serverInstance && !tray) return;

    e.preventDefault();
    isShuttingDown = true;

    (async () => {
      try {
        if (tray) {
          tray.destroy();
          tray = null;
        }
        if (serverInstance) {
          await serverInstance.stop();
          serverInstance = null;
        }
      } catch (err) {
        console.error('Error while shutting down LanDrop:', err);
      } finally {
        app.quit();
      }
    })();
  });
}
