const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('landropDesktop', {
  isDesktopApp: true,
  platform: process.platform,
});
