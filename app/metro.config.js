const path = require('path')
const { getDefaultConfig } = require('expo/metro-config')
const { withNativeWind } = require('nativewind/metro')

const config = getDefaultConfig(__dirname)
// ../shared holds the TypeScript shared with the web UI (types, SSE parser, pairing links, texts).
// ../server/src/plugins (the plugin core) and ../server/plugins (bundled plugins): demo mode only runs them
// in-process (src/lib/demo-plugins.ts); with a backend the app renders the views it receives.
config.watchFolders = [...(config.watchFolders || []), path.resolve(__dirname, '../shared'), path.resolve(__dirname, '../server/src/plugins'), path.resolve(__dirname, '../server/plugins')]

module.exports = withNativeWind(config, { input: './src/global.css' })
