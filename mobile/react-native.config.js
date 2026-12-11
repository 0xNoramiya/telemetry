const fs = require('node:fs')

// Firebase is linked into the APK only when a google-services.json is supplied
// at build time. Without it the native modules are left out altogether, so a
// keyless build has nothing half-configured in it.
const hasFirebase = fs.existsSync(process.env.GOOGLE_SERVICES_JSON ?? './google-services.json')
const skip = { platforms: { android: null, ios: null } }

module.exports = {
  dependencies: hasFirebase ? {} : { '@react-native-firebase/app': skip, '@react-native-firebase/messaging': skip },
}
