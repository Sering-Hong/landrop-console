const os = require('os');
const QRCode = require('qrcode');

const VIRTUAL_IFACE_REGEX =
  /(docker|br-|veth|virbr|tailscale|utun|(?<![a-z])tun|vmnet|vbox|virtualbox|vmware|vethernet|wsl|hyper-v|clash|mihomo|(?<![a-z])meta(?![a-z])|sing-box|zerotier|wireguard|(?<![a-z])wg\d|radmin|hamachi|npcap|loopback)/i;

const WIFI_HOTSPOT_REGEX = /(wi-fi|wifi|wlan|^wl|^en0$|^ap\d*)/i;
const LAN_USB_REGEX = /(ethernet|^eth|^en\d+|以太网|本地连接|usb|rndis)/i;

function isExcludedIpv4(ip) {
  if (!ip || ip === '0.0.0.0') return true;
  // Link-local APIPA 169.254.0.0/16
  if (/^169\.254\./.test(ip)) return true;
  // Proxy Fake-IP / Benchmarking 198.18.0.0/15 (198.18.x.x - 198.19.x.x)
  if (/^198\.1[89]\./.test(ip)) return true;
  return false;
}

function isVirtualInterface(ifaceName = '') {
  return VIRTUAL_IFACE_REGEX.test(String(ifaceName));
}

/**
 * 获取本机所有可用局域网 IPv4 地址，过滤虚拟网卡/代理 Fake-IP/APIPA，
 * 优先将物理 Wi-Fi / 热点 / 有线以太网与常见私有网段排在前面
 */
function getLanAddresses(networkInterfaces = os.networkInterfaces()) {
  const candidatesByIp = new Map();

  for (const [ifaceName, addrs] of Object.entries(networkInterfaces || {})) {
    if (!addrs || isVirtualInterface(ifaceName)) continue;

    for (const addr of addrs) {
      if (!addr || addr.family !== 'IPv4' || addr.internal) continue;
      if (isExcludedIpv4(addr.address)) continue;

      const lower = ifaceName.toLowerCase();
      let priority = 50;
      if (WIFI_HOTSPOT_REGEX.test(lower)) {
        priority = 100;
      } else if (LAN_USB_REGEX.test(lower)) {
        priority = 85;
      }

      if (addr.address.startsWith('192.168.')) {
        priority += 15;
      } else if (addr.address.startsWith('10.')) {
        priority += 10;
      } else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(addr.address)) {
        priority += 5;
      }

      const existing = candidatesByIp.get(addr.address);
      if (!existing || priority > existing.priority) {
        candidatesByIp.set(addr.address, {
          interface: ifaceName,
          address: addr.address,
          priority,
        });
      }
    }
  }

  const candidates = Array.from(candidatesByIp.values());
  candidates.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    return a.address.localeCompare(b.address);
  });

  if (candidates.length === 0) {
    candidates.push({ interface: 'loopback', address: '127.0.0.1', priority: 0 });
  }
  return candidates;
}

/**
 * 生成当前局域网地址集合的稳定签名，用于检测网络切换/IP 变化
 */
function getLanSignature(networkInterfaces) {
  return getLanAddresses(networkInterfaces)
    .map((a) => a.address)
    .sort()
    .join(',');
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
  VIRTUAL_IFACE_REGEX,
  isExcludedIpv4,
  isVirtualInterface,
  getLanAddresses,
  getLanSignature,
  detectDeviceFromUA,
  isLocalhostRequest,
  getClientIp,
  generateQrDataUrl,
};
