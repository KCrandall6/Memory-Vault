const { build } = require('./package.json');

module.exports = {
  ...build,
  appId: 'com.kcrandall.memoryvault.privatebeta',
  productName: 'Memory Vault Private Beta',
  // One-click per-user NSIS uses the package name for the installation directory.
  extraMetadata: { name: 'memory-vault-private-beta' },
  nsis: {
    ...build.nsis,
    artifactName: 'Memory Vault Setup.${ext}',
    oneClick: true,
    runAfterFinish: true,
    allowToChangeInstallationDirectory: false,
    shortcutName: 'Memory Vault Private Beta',
    allowElevation: false,
    perMachine: false
  }
};
