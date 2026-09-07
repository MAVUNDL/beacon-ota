/**
 * Standard RN entry point. `configureBeaconUpdater()` runs before `registerComponent` so the SDK
 * is ready the instant any component mounts — see `src/beaconConfig.ts`.
 */
import { AppRegistry } from "react-native";
import App from "./App";
import { name as appName } from "./app.json";
import { configureBeaconUpdater } from "./src/beaconConfig";

configureBeaconUpdater();

AppRegistry.registerComponent(appName, () => App);
