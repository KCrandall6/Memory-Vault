const { spawnSync } = require('node:child_process');
const path = require('node:path');

const executable = process.env.MEMORY_VAULT_TEST_ELECTRON || require('electron');
const result = spawnSync(executable, ['--test', path.join(__dirname, '../tests/library-reconnection.test.cjs'), path.join(__dirname, '../tests/vault-copy.test.cjs'), path.join(__dirname, '../tests/media-import.test.cjs'), path.join(__dirname, '../tests/renderer-security.test.cjs')], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  stdio: 'inherit',
  windowsHide: true,
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
