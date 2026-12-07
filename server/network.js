const os = require('os');
const QRCode = require('qrcode');

/**
 * 获取本机所有可用局域网 IPv4 地址，优先将 Wi-Fi / 常见私有网段排在前面
 */
function getLanAddresses() {
  const interfaces = os.networkInterfaces();
  const candidates = [];

  for (const [ifaceName, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      // 跳过常见虚拟网桥 / Docker / VPN 网卡优先级
      const lower = ifaceName.toLowerCase();
      let priority = 50;
      if (/^(wl|wifi|wi-fi|en0|wlan)/.test(lower)) priority = 100;
      else if (/^(en|eth)/.test(lower)) priority = 80;
      else if (/^(docker|br-|veth|virbr|tailscale|utun|tun|vmnet|vbox)/.test(lower)) priority = 10;

      if (addr.address.startsWith('192.168.')) priority += 15;
      else if (addr.address.startsWith('10.')) priority += 10;
      else if (addr.address.startsWith('172.')) priority += 5;

      candidates.push({
        interface: ifaceName,
        address: addr.address,
        priority,
      });
    }
  }

  candidates.sort((a, b) => b.priority - a.priority);
  if (candidates.length === 0) {
    candidates.push({ interface: 'loopback', address: '127.0.0.1', priority: 0 });
  }
  return candidates;
}

/**
 * 根据 User-Agent 识别设备类型和友好默认名称
 */
function detectDeviceFromUA(userAgent = '') {
  const ua = String(userAgent);
  if (/iPhone/i.test(ua)) {
    return { type: 'phone', defaultName: 'iPhone' };
  }
  if (/iPad/i.test(ua)) {
    return { type: 'tablet', defaultName: 'iPad' };
  }
  if (/Android/i.test(ua)) {
    const modelMatch = ua.match(/;\s*([^;)]+)\s*Build\//i);
    const model = modelMatch ? modelMatch[1].trim() : '';
    const isTablet = !/Mobile/i.test(ua);
    return {
      type: isTablet ? 'tablet' : 'phone',
      defaultName: model ? model : isTablet ? 'Android 平板' : 'Android 手机',
    };
  }
  if (/Macintosh|Mac OS X/i.test(ua)) {
    return { type: 'desktop', defaultName: 'Mac 电脑' };
  }
  if (/Windows/i.test(ua)) {
    return { type: 'desktop', defaultName: 'Windows 电脑' };
  }
  if (/Linux/i.test(ua)) {
    return { type: 'desktop', defaultName: 'Linux 电脑' };
  }
  return { type: 'desktop', defaultName: '局域网设备' };
}

/**
 * 判断请求是否来自本机回环地址（桌面控制台自身）
 */
function isLocalhostRequest(req) {
  const remote = req.socket?.remoteAddress || req.ip || '';
  return (
    remote === '127.0.0.1' ||
    remote === '::1' ||
    remote === '::ffff:127.0.0.1'
  );
}

/**
 * 提取清理后的客户端 IP
 */
function getClientIp(req) {
  const remote = req.socket?.remoteAddress || req.ip || '';
  return remote.replace(/^::ffff:/, '');
}

/**
 * 生成二维码 DataURL
 */
async function generateQrDataUrl(text) {
  return QRCode.toDataURL(text, {
    width: 260,
    margin: 2,
    color: {
      dark: '#0f172a',
      light: '#ffffff',
    },
  });
}

module.exports = {
  getLanAddresses,
  detectDeviceFromUA,
  isLocalhostRequest,
  getClientIp,
  generateQrDataUrl,
};
