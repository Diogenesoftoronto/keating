module.exports = async context => {
  const { stageOffline } = await import("./stage-offline.mjs");
  const { stageOnnxRuntime } = await import("./stage-onnx-runtime.mjs");
  const { pruneNativePrebuilds } = await import("./prune-native-prebuilds.mjs");
  const { stageLinuxLibraries } = await import("./stage-linux-libraries.mjs");
  const { resolve } = require("node:path");
  const arch = ["ia32", "x64", "armv7l", "arm64", "universal"][context.arch];
  await stageOnnxRuntime({ appDirectory: context.packager.info.appDir, platform: context.electronPlatformName, arch });
  await pruneNativePrebuilds({
    directories: [context.packager.info.appDir, resolve(__dirname, "../dist/nitro")],
    platform: context.electronPlatformName,
    arch,
  });
  await stageLinuxLibraries({ platform: context.electronPlatformName, arch });
  await stageOffline(context.electronPlatformName, arch);
};
