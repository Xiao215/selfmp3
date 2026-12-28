/**
 * Which signing tier a build gets, from the environment alone.
 *
 *   signed        CSC_KEYCHAIN (a keychain holding a Developer ID certificate,
 *                 e.g. set up by CI) or CSC_LINK + CSC_KEY_PASSWORD (.p12).
 *                 Notarised as well when either APPLE_ID +
 *                 APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID or the three
 *                 APPLE_API_* variables are set. The only tier whose builds may
 *                 replace themselves.
 *   development   CSC_NAME: a certificate already in this Mac's keychain — the
 *                 free "Apple Development" one Xcode makes. Not notarised, and
 *                 not for anyone else's Mac, but a stable identity: the keychain
 *                 recognises every build signed with it as the same app, so the
 *                 "self.mp3 Safe Storage" prompt stops coming back after a
 *                 reinstall.
 *   ad-hoc        neither. Every build is a stranger to the keychain.
 *
 * Pure, so the choice can be tested without a Mac or a certificate.
 */
export function signingTier(env) {
  const has = name => typeof env[name] === 'string' && env[name].trim() !== ''

  const hasAppleId = has('APPLE_ID') && has('APPLE_APP_SPECIFIC_PASSWORD') && has('APPLE_TEAM_ID')
  const hasApiKey = has('APPLE_API_KEY') && has('APPLE_API_KEY_ID') && has('APPLE_API_ISSUER')

  if (has('CSC_KEYCHAIN') || (has('CSC_LINK') && has('CSC_KEY_PASSWORD'))) {
    return {
      tier: 'signed',
      identity: null,
      notarising: hasAppleId || hasApiKey,
      // electron-updater applies an update only over a signature it can verify.
      canInstallUpdates: true,
    }
  }
  if (has('CSC_NAME')) {
    return {
      tier: 'development',
      identity: env['CSC_NAME'].trim(),
      notarising: false,
      // An update built on CI carries a Developer ID signature, which this build's
      // signature does not match, so replacing itself would fail.
      canInstallUpdates: false,
    }
  }
  return { tier: 'ad-hoc', identity: '-', notarising: false, canInstallUpdates: false }
}

/** Every variable the tier is read from, and that electron-builder reads too. */
export const SIGNING_VARIABLES = [
  'CSC_KEYCHAIN',
  'CSC_LINK',
  'CSC_KEY_PASSWORD',
  'CSC_NAME',
  'APPLE_ID',
  'APPLE_APP_SPECIFIC_PASSWORD',
  'APPLE_TEAM_ID',
  'APPLE_API_KEY',
  'APPLE_API_KEY_ID',
  'APPLE_API_ISSUER',
]

/**
 * The signing variables that are set to nothing.
 *
 * A workflow that writes `CSC_LINK: ${{ secrets.CSC_LINK }}` sets the variable
 * to an empty string when there is no such secret, and electron-builder takes
 * an empty CSC_LINK as a certificate path on purpose ("allow to specify as
 * empty string"): it resolved to the project folder and the first release
 * build on CI stopped at "apps/desktop not a file". The tier above already
 * reads blank as unset; these are the names to remove from electron-builder's
 * environment so it reads the same.
 */
export function blankSigningVariables(env) {
  return SIGNING_VARIABLES.filter(name => typeof env[name] === 'string' && env[name].trim() === '')
}
