import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let vite
let appCheck

before(async () => {
  vite = await createServer({
    configFile: false,
    envDir: false,
    root: fileURLToPath(new URL('..', import.meta.url)),
    logLevel: 'silent',
    server: { middlewareMode: true },
    appType: 'custom',
  })
  appCheck = await vite.ssrLoadModule('/src/firebase/appCheck.ts')
})

after(async () => {
  await vite?.close()
})

test('production requires a configured Enterprise site key; missing key is reported, not bypassed', () => {
  assert.equal(appCheck.resolveAppCheckMode({ siteKey: undefined, development: false }), 'inactive')
  assert.equal(appCheck.resolveAppCheckMode({ siteKey: '', development: false }), 'inactive')
  assert.equal(appCheck.resolveAppCheckMode({ siteKey: '   ', development: false }), 'inactive')
  assert.equal(appCheck.resolveAppCheckMode({ siteKey: 'public-site-key', development: false }), 'enterprise')
})

test('development uses the App Check debug provider, never a committed token', () => {
  assert.equal(appCheck.resolveAppCheckMode({ development: true }), 'debug')
  assert.equal(appCheck.resolveAppCheckMode({ siteKey: undefined, development: true }), 'debug')
  // Emulators never activate App Check at all.
  assert.equal(appCheck.resolveAppCheckMode({ development: true, useEmulators: true }), 'inactive')
  assert.equal(appCheck.resolveAppCheckMode({ siteKey: 'public-site-key', useEmulators: true }), 'inactive')

  const previous = globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN
  try {
    delete globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN
    appCheck.activateDebugProvider()
    // `true` makes the SDK generate a token at runtime; a string would be a
    // committed secret and is never set by this app.
    assert.equal(globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN, true)
    appCheck.activateDebugProvider()
    assert.equal(globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN, true)
  } finally {
    if (previous === undefined) delete globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN
    else globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN = previous
  }
})

test('App Check uses reCAPTCHA Enterprise in production and the debug provider only in development', async () => {
  const client = await readFile(new URL('../src/firebase/client.ts', import.meta.url), 'utf8')
  const source = await readFile(new URL('../src/firebase/appCheck.ts', import.meta.url), 'utf8')

  // Environment-driven, non-secret site key.
  assert.match(client, /VITE_FIREBASE_APPCHECK_RECAPTCHA_ENTERPRISE_SITE_KEY/)
  assert.match(client, /import\.meta\.env\.DEV/)
  assert.match(client, /initializeAppCheckIfConfigured/)

  assert.match(source, /ReCaptchaEnterpriseProvider/)
  assert.doesNotMatch(source, /ReCaptchaV3Provider/)
  assert.match(source, /isTokenAutoRefreshEnabled:\s*true/)
  assert.match(source, /FIREBASE_APPCHECK_DEBUG_TOKEN/)

  // Never ship debug tokens or private keys: the debug token global is only
  // ever assigned the boolean `true` (SDK-generated), never a string.
  assert.doesNotMatch(source, /FIREBASE_APPCHECK_DEBUG_TOKEN\s*=\s*['"`]/)
  assert.doesNotMatch(source + client, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
  // No hardcoded secret literal: the only apiKey reference is fed from resolved
  // configuration (the public Firebase web config), never a literal value.
  assert.doesNotMatch(source + client, /(apiKey|client_secret|private_key)\s*[:=]\s*['"`]/)
  assert.match(client, /apiKey:\s*configuration\.apiKey/)

  // Does not weaken enforcement.
  assert.doesNotMatch(source + client, /isTokenAutoRefreshEnabled:\s*false/)
  assert.doesNotMatch(client, /appCheck.*disable|disableAppCheck/i)
})

test('setup documentation describes Enterprise production and development debug provider', async () => {
  const doc = await readFile(new URL('../FIREBASE_SETUP.md', import.meta.url), 'utf8')
  assert.match(doc, /reCAPTCHA Enterprise/i)
  assert.match(doc, /VITE_FIREBASE_APPCHECK_RECAPTCHA_ENTERPRISE_SITE_KEY/)
  assert.match(doc, /debug provider/i)
  assert.doesNotMatch(doc, /VITE_FIREBASE_APPCHECK_RECAPTCHA_V3_SITE_KEY/)
})
