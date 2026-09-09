import React, { useCallback, useState } from "react";
import { ActivityIndicator, Alert, Button, StyleSheet, Text, View } from "react-native";
import { BeaconQaSwitcherModal, BeaconUpdater, type UpdateInfo } from "@beacon/sdk-react-native";

interface Props {
  /** Hands the found update off to the parent, which switches to <UpdateScreen>. */
  onUpdateFound: (update: UpdateInfo) => void;
}

export function HomeScreen({ onUpdateFound }: Props) {
  const [checking, setChecking] = useState(false);
  // Real internal-only affordances would gate this behind a debug menu / hidden gesture / build
  // flavor check — a plain visible button here is just this demo app's way of exercising it.
  const [qaSwitcherVisible, setQaSwitcherVisible] = useState(false);
  const version = BeaconUpdater.getCurrentVersion();

  const handleCheckForUpdate = useCallback(async () => {
    setChecking(true);
    try {
      const update = await BeaconUpdater.checkForUpdate();
      if (update) {
        onUpdateFound(update);
      } else {
        Alert.alert("Beacon", "You're already on the latest release for this channel.");
      }
    } catch (err) {
      Alert.alert("Beacon", `check-for-update failed: ${String(err)}`);
    } finally {
      setChecking(false);
    }
  }, [onUpdateFound]);

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Beacon Example App</Text>
      <Text style={styles.meta}>App version: {version.appVersion}</Text>
      <Text style={styles.meta}>Running bundle label: {version.label}</Text>

      <View style={styles.spacer} />

      {checking ? (
        <ActivityIndicator size="large" />
      ) : (
        <Button title="Check for update" onPress={handleCheckForUpdate} />
      )}

      <View style={styles.spacer} />
      <Button title="QA preview builds" onPress={() => setQaSwitcherVisible(true)} />

      <BeaconQaSwitcherModal visible={qaSwitcherVisible} onClose={() => setQaSwitcherVisible(false)} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  title: { fontSize: 20, fontWeight: "600", marginBottom: 16 },
  meta: { fontSize: 14, color: "#555", marginBottom: 4 },
  spacer: { height: 24 },
});
