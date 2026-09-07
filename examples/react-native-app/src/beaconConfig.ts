/**
 * Central `BeaconUpdater.configure()` call — imported once from `index.js`, before
 * `AppRegistry.registerComponent`, so the SDK is ready (device id resolvable, pending-crash-
 * report flush kicked off) before any screen tries to use it.
 *
 * Replace every placeholder value below with your own app's real values (from the Beacon
 * dashboard: Settings -> API Keys for `apiKey`, the app's page for `appId`, and `beacon keygen` /
 * your app's `signingPublicKey` for `publicKeyPem`).
 */
import { BeaconUpdater } from "@beacon/sdk-react-native";

export function configureBeaconUpdater(): void {
  BeaconUpdater.configure({
    apiUrl: "https://ota.example.com/api/v1",
    apiKey: "REPLACE_WITH_YOUR_DEVICE_API_KEY",
    appId: "00000000-0000-0000-0000-000000000000",
    channel: "production",
    publicKeyPem: `-----BEGIN PUBLIC KEY-----
REPLACE_WITH_YOUR_APP_SIGNING_PUBLIC_KEY
-----END PUBLIC KEY-----`,
    onLogEvent: (message, meta) => {
      // eslint-disable-next-line no-console
      console.log(`[BeaconUpdater] ${message}`, meta ?? "");
    },
  });
}
