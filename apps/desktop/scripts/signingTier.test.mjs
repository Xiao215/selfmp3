import { describe, expect, it } from 'vitest'

import { blankSigningVariables, signingTier } from './signingTier.mjs'

/*
 * Which signature a build gets. Worth tests rather than a glance: the tier is
 * baked into the app and decides whether it may replace itself, and a build
 * that looks signed and is not is the failure the whole script exists to
 * prevent.
 */
describe('signingTier', () => {
  it('is ad-hoc when nothing is set', () => {
    expect(signingTier({})).toEqual({
      tier: 'ad-hoc',
      identity: '-',
      notarising: false,
      canInstallUpdates: false,
    })
  })

  it('signs with a certificate from this Mac’s keychain when CSC_NAME names one', () => {
    expect(signingTier({ CSC_NAME: '  Apple Development: me@example.com (2534D99VND)  ' })).toEqual(
      {
        tier: 'development',
        identity: 'Apple Development: me@example.com (2534D99VND)',
        notarising: false,
        canInstallUpdates: false,
      },
    )
  })

  it('lets a Developer ID certificate or keychain win over a keychain name', () => {
    const tier = signingTier({
      CSC_LINK: 'file:///cert.p12',
      CSC_KEY_PASSWORD: 'secret',
      CSC_NAME: 'Apple Development: me@example.com (2534D99VND)',
    })
    expect(tier.tier).toBe('signed')
    expect(tier.canInstallUpdates).toBe(true)

    const keychainTier = signingTier({
      CSC_KEYCHAIN: '/tmp/signing.keychain-db',
      CSC_NAME: 'Apple Development: me@example.com (2534D99VND)',
    })
    expect(keychainTier.tier).toBe('signed')
    expect(keychainTier.canInstallUpdates).toBe(true)
  })

  it('notarises only a Developer ID build with complete Apple ID or API key credentials', () => {
    const appleId = {
      APPLE_ID: 'me@example.com',
      APPLE_APP_SPECIFIC_PASSWORD: 'app-password',
      APPLE_TEAM_ID: 'TEAMID1234',
    }
    const api = { APPLE_API_KEY: 'k', APPLE_API_KEY_ID: 'i', APPLE_API_ISSUER: 's' }
    const p12 = { CSC_LINK: 'file:///cert.p12', CSC_KEY_PASSWORD: 'secret' }
    expect(signingTier({ ...p12, ...appleId }).notarising).toBe(true)
    expect(
      signingTier({ ...p12, APPLE_ID: 'me@example.com', APPLE_APP_SPECIFIC_PASSWORD: 'p' })
        .notarising,
    ).toBe(false)
    expect(signingTier({ CSC_NAME: 'Apple Development: me', ...appleId }).notarising).toBe(false)
    expect(signingTier({ CSC_KEYCHAIN: '/tmp/signing.keychain-db', ...appleId }).notarising).toBe(
      true,
    )
    expect(signingTier({ ...p12, ...api }).notarising).toBe(true)
    expect(signingTier({ ...p12, APPLE_API_KEY: 'k', APPLE_API_KEY_ID: 'i' }).notarising).toBe(
      false,
    )
    expect(signingTier({ CSC_NAME: 'Apple Development: me', ...api }).notarising).toBe(false)
  })

  it('takes a blank variable for an unset one', () => {
    expect(signingTier({ CSC_NAME: '   ' }).tier).toBe('ad-hoc')
    expect(signingTier({ CSC_LINK: 'file:///cert.p12', CSC_KEY_PASSWORD: '' }).tier).toBe('ad-hoc')
  })

  it('names the variables a workflow set to nothing, for removal before electron-builder', () => {
    // What a GitHub runner has when the signing secrets do not exist.
    const runner = {
      CI: 'true',
      CSC_KEYCHAIN: '',
      CSC_LINK: '',
      CSC_KEY_PASSWORD: '',
      APPLE_ID: '',
      APPLE_APP_SPECIFIC_PASSWORD: ' ',
      APPLE_TEAM_ID: '',
      APPLE_API_KEY: ' ',
    }
    expect(blankSigningVariables(runner)).toEqual([
      'CSC_KEYCHAIN',
      'CSC_LINK',
      'CSC_KEY_PASSWORD',
      'APPLE_ID',
      'APPLE_APP_SPECIFIC_PASSWORD',
      'APPLE_TEAM_ID',
      'APPLE_API_KEY',
    ])
    expect(signingTier(runner).tier).toBe('ad-hoc')
    expect(blankSigningVariables({})).toEqual([])
    expect(blankSigningVariables({ CSC_LINK: 'file:///cert.p12', CSC_KEY_PASSWORD: 'x' })).toEqual(
      [],
    )
  })
})
