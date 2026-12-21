const path = require('path');
const { createLanDropServer } = require('./app');
const { DEFAULT_DISCOVERY_PORT } = require('./discovery');

async function main() {
  const port = Number(process.env.PORT || 17890);
  const discoveryPort =
    process.env.LANDROP_DISCOVERY_PORT !== undefined
      ? Number(process.env.LANDROP_DISCOVERY_PORT)
      : DEFAULT_DISCOVERY_PORT;
  const enableDiscovery = process.env.LANDROP_DISABLE_DISCOVERY !== '1';
  const dataDir =
    process.env.LANDROP_DATA_DIR || path.join(__dirname, '..', 'data');
  const webDistDir = path.join(__dirname, '..', 'web', 'dist');

  const instance = createLanDropServer({
    dataDir,
    webDistDir,
    port,
    enableDiscovery,
    discoveryPort,
  });
  const info = await instance.start();

  console.log('\n==================================================');
  console.log('  LanDrop 局域网传输控制台 服务已启动');
  console.log(`  服务标识:   ${info.serverId}`);
  console.log(`  本机访问:   http://127.0.0.1:${info.port}`);
  for (const a of info.addresses) {
    console.log(`  局域网访问: http://${a.address}:${info.port}  (${a.interface})`);
  }
  if (info.discoveryPort) {
    console.log(`  UDP 发现:   0.0.0.0:${info.discoveryPort}`);
  }
  console.log(`  数据目录:   ${info.dataDir}`);
  console.log('==================================================\n');

  const shutdown = async () => {
    await instance.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Failed to start LanDrop server:', err);
    process.exit(1);
  });
}

module.exports = { createLanDropServer };
