const dgram = require('dgram');

const MULTICAST_GROUP = '224.0.0.167';
const DEFAULT_DISCOVERY_PORT = 17891;

/**
 * LocalSend 风格的 UDP 局域网服务发现应答器
 * 收到 LANDROP_DISCOVER 或 {"type":"discover"} 探测包后，单播回复本机服务元数据
 */
function createDiscoveryResponder({
  discoveryPort = DEFAULT_DISCOVERY_PORT,
  getAnnouncePayload,
} = {}) {
  let socket = null;
  let boundPort = null;
  let closed = false;

  function isDiscoverPacket(msg) {
    const text = msg.toString('utf8').trim();
    if (!text) return false;
    if (text.startsWith('LANDROP_DISCOVER')) return true;
    if (text.startsWith('{')) {
      try {
        const parsed = JSON.parse(text);
        return parsed && parsed.type === 'discover';
      } catch (_) {
        return false;
      }
    }
    return false;
  }

  function start() {
    if (socket) {
      return Promise.resolve({ port: boundPort });
    }
    closed = false;

    return new Promise((resolve, reject) => {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      let settled = false;

      sock.on('error', (err) => {
        if (!settled) {
          settled = true;
          try {
            sock.close();
          } catch (_) {}
          reject(err);
          return;
        }
        // 运行时异常不导致主服务崩溃
      });

      sock.on('message', (msg, rinfo) => {
        if (closed || !isDiscoverPacket(msg)) return;
        try {
          const payload =
            typeof getAnnouncePayload === 'function' ? getAnnouncePayload() : {};
          const response = Buffer.from(
            JSON.stringify({
              app: 'landrop-console',
              type: 'announce',
              version: 2,
              ...payload,
            }),
            'utf8'
          );
          sock.send(response, rinfo.port, rinfo.address, () => {});
        } catch (_) {}
      });

      sock.once('listening', () => {
        if (settled) return;
        settled = true;
        socket = sock;
        try {
          boundPort = sock.address().port;
        } catch (_) {
          boundPort = discoveryPort;
        }

        try {
          sock.setBroadcast(true);
        } catch (_) {}

        try {
          sock.addMembership(MULTICAST_GROUP);
        } catch (_) {
          // 无组播路由（如纯回环或受限环境）时不视为致命错误
        }

        resolve({ port: boundPort });
      });

      try {
        sock.bind(discoveryPort, '0.0.0.0');
      } catch (err) {
        if (!settled) {
          settled = true;
          try {
            sock.close();
          } catch (_) {}
          reject(err);
        }
      }
    });
  }

  function stop() {
    closed = true;
    const sock = socket;
    socket = null;
    boundPort = null;
    if (!sock) return Promise.resolve();

    return new Promise((resolve) => {
      try {
        try {
          sock.dropMembership(MULTICAST_GROUP);
        } catch (_) {}
        sock.close(() => resolve());
      } catch (_) {
        resolve();
      }
    });
  }

  function getPort() {
    return boundPort;
  }

  return { start, stop, getPort };
}

module.exports = {
  MULTICAST_GROUP,
  DEFAULT_DISCOVERY_PORT,
  createDiscoveryResponder,
};
