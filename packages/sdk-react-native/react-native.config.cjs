/**
 * Autolinking config so `npx react-native config` / CocoaPods / Gradle discover the native code
 * in `ios/` and `android/` without the host app wiring anything by hand (standard for any RN
 * "community module" package). No custom `dependency.platforms` overrides are needed since both
 * platforms' native sources sit at the conventional `ios/`/`android/` paths this package ships.
 */
module.exports = {
  dependency: {
    platforms: {
      ios: {},
      android: {},
    },
  },
};
