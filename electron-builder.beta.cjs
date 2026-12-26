const { build } = require('./package.json');

module.exports = {
  ...build,
  appId: 'com.kcrandall.memoryvault.privatebeta',
  productName: 'Memory Vault Private Beta',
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
