// Expo config plugin: sign the release APK with the dApp Store keystore.
//
// Prebuild wires the release build to the *debug* keystore, and rewrites
// build.gradle every time it runs, so a hand edit does not last. This plugin
// re-applies the signing config on every prebuild.
//
// The keystore never lives in this repository. Gradle is told where it is by
// properties in ~/.gradle/gradle.properties (the one in your home directory)
// or by the environment:
//
//   dappKeystorePath | DAPP_KEYSTORE_PATH   absolute path to the keystore
//   dappKeystorePwd  | DAPP_KEYSTORE_PWD    keystore password
//   dappKeyPwd       | DAPP_KEY_PWD         key password
//   dappKeyAlias     | DAPP_KEY_ALIAS       key alias (default: telemetry)
//
// With no keystore configured the release APK is signed with the debug key and
// the build says so. That APK installs and runs, which is what a test build
// needs, but it must not be published: check `apksigner verify --print-certs`
// and refuse anything that prints CN=Android Debug.
const { withAppBuildGradle } = require('expo/config-plugins')

const MARK = '// with-release-signing'

const KEYSTORE = "(findProperty('dappKeystorePath') ?: System.getenv('DAPP_KEYSTORE_PATH'))"

const SIGNING_CONFIG = `
        ${MARK}
        dappStore {
            def dappKeystore = ${KEYSTORE}
            if (dappKeystore) {
                storeFile file(dappKeystore)
                storePassword findProperty('dappKeystorePwd') ?: System.getenv('DAPP_KEYSTORE_PWD')
                keyAlias findProperty('dappKeyAlias') ?: System.getenv('DAPP_KEY_ALIAS') ?: 'telemetry'
                keyPassword findProperty('dappKeyPwd') ?: System.getenv('DAPP_KEY_PWD')
            } else if (gradle.startParameter.taskNames.any { it.toLowerCase().contains('release') }) {
                logger.warn('Telemetry: no release keystore configured (DAPP_KEYSTORE_PATH). The release APK will be signed with the DEBUG key. Do not publish it.')
            }
        }`

function patch(gradle) {
  if (gradle.includes(MARK)) return gradle

  const configs = /signingConfigs\s*\{/
  if (!configs.test(gradle)) throw new Error('with-release-signing: no signingConfigs block in app/build.gradle')
  let out = gradle.replace(configs, (match) => `${match}${SIGNING_CONFIG}`)

  // The release build type's own line, not the debug one above it.
  const release = /(buildTypes\s*\{[\s\S]*?release\s*\{[\s\S]*?)signingConfig signingConfigs\.debug/
  if (!release.test(out)) throw new Error('with-release-signing: release signingConfig not found in app/build.gradle')
  out = out.replace(release, `$1signingConfig(${KEYSTORE} ? signingConfigs.dappStore : signingConfigs.debug)`)
  return out
}

module.exports = function withReleaseSigning(config) {
  return withAppBuildGradle(config, (cfg) => {
    if (cfg.modResults.language !== 'groovy') {
      throw new Error('with-release-signing: expected a Groovy app/build.gradle')
    }
    cfg.modResults.contents = patch(cfg.modResults.contents)
    return cfg
  })
}

module.exports.patch = patch
