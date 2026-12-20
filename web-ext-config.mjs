export default {
  // Development and publishing files that shouldn't be part of the packaged
  // extension. amo.json is only read by `web-ext sign --amo-metadata`.
  ignoreFiles: ["amo.json", "test", "web-ext-config.mjs"],
};
