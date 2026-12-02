// Le code partagé (géométrie, navigation, traductions, style de carte) vit dans ../web/src.
const path = require("path");
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
const shared = path.resolve(__dirname, "../web/src");
config.watchFolders = [shared];
config.resolver.nodeModulesPaths = [path.resolve(__dirname, "node_modules")];
module.exports = config;
