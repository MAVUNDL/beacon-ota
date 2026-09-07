import React, { useEffect, useState } from "react";
import { SafeAreaView, StatusBar, StyleSheet } from "react-native";
import { BeaconUpdater, type UpdateInfo } from "@beacon/sdk-react-native";
import { HomeScreen } from "./src/screens/HomeScreen";
import { UpdateScreen } from "./src/screens/UpdateScreen";

/**
 * Root component. `notifyAppReady()` is called exactly once here, in a mount effect — this is
 * the JS half of the crash-aware-rollback contract (see the SDK README): it tells the native
 * side "this boot rendered healthily", which — after `bootAckDelayMs` — clears the boot-failure
 * counter that would otherwise eventually trigger an automatic revert to the last-known-good
 * bundle. Call it as early as your root component can reasonably claim to be "up", but only
 * once real UI has committed (not from a top-level module scope, and not before this component
 * has actually mounted).
 */
export default function App() {
  const [activeUpdate, setActiveUpdate] = useState<UpdateInfo | null>(null);

  useEffect(() => {
    void BeaconUpdater.notifyAppReady();
  }, []);

  return (
    <SafeAreaView style={styles.root}>
      <StatusBar barStyle="dark-content" />
      {activeUpdate ? (
        <UpdateScreen update={activeUpdate} onDone={() => setActiveUpdate(null)} />
      ) : (
        <HomeScreen onUpdateFound={setActiveUpdate} />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#fff" },
});
