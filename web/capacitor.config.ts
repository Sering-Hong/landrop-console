import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.seringhong.landrop',
  appName: 'LanDrop',
  webDir: 'dist',
  server: {
    // 使用 http scheme 以避免局域网 http://192.168.x.x 请求被混合内容策略拦截
    androidScheme: 'http',
    cleartext: true,
  },
  android: {
    allowMixedContent: true,
  },
};

export default config;
