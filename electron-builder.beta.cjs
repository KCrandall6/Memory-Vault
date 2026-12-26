const { build } = require('./package.json');

module.exports = {
  ...build,
  appId: 'com.kcrandall.memoryvault.privatebeta',
  productName: 'Memory Vault Private Beta',
  nsis: {
    ...build.nsis,
    artifactName: 'Memory-Vault-Private-Beta-Setup.${ext}',
    shortcutName: 'Memory Vault Private Beta',
    allowElevation: false,
    perMachine: false
  }
};
