// No third-party wallet extensions are bundled with this distribution.
const DEFAULT_WALLETS = Object.freeze([]);

function ensureDefaultWallets({vault, profileId, installWallet}) {
  const profile=vault.get(profileId);
  if(profile.template==='claude'||profile.defaultWallets===false)return [];
  const installed = [];
  for (const wallet of DEFAULT_WALLETS) {
    if (vault.get(profileId).extensions.some(extension => extension.provider === wallet.provider)) continue;
    installWallet(profileId, wallet.provider, wallet.enabled);
    installed.push(wallet.provider);
  }
  return installed;
}

function initializeWalletDefaults({vault, installWallet}) {
  const changed = [];
  const fill = profile => {
    if (profile.defaultWallets === false || profile.template === 'claude') return;
    const installed = ensureDefaultWallets({vault, profileId:profile.id, installWallet});
    if (installed.length) changed.push({profileId:profile.id, installed});
  };
  if (!vault.data.defaultWalletsV1) {
    vault.data.profiles.filter(profile => profile.template !== 'claude').forEach(fill);
    vault.data.defaultWalletsV1 = true;
    vault.persist();
  }
  return changed;
}

module.exports = {DEFAULT_WALLETS, ensureDefaultWallets, initializeWalletDefaults};
