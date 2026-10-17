const path = require('node:path');
const { startProjectPreview } = require('react-game/project');

startProjectPreview({ directory: path.resolve(__dirname, '..') }).then(preview => {
  console.log(`Preview: ${preview.url}`);
  if (process.connected && process.send) process.send({ type: 'react-game:ready', url: preview.url }, () => {});
  const shutdown = () => preview.close().catch(error => { console.error(error.message); process.exitCode = 1; });
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}, error => {
  console.error(error.message);
  process.exitCode = 1;
});
