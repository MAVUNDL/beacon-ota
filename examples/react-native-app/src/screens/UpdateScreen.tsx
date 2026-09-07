import React, { useCallback, useState } from "react";
import { Alert, Button, StyleSheet, Text, View } from "react-native";
import { BeaconUpdater, type DownloadedUpdate, type DownloadProgress, type UpdateInfo } from "@beacon/sdk-react-native";

interface Props {
  update: UpdateInfo;
  onDone: () => void;
}

type Stage = "idle" | "downloading" | "downloaded" | "applying" | "applied" | "error";

export function UpdateScreen({ update, onDone }: Props) {
  const [stage, setStage] = useState<Stage>("idle");
  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  const [downloaded, setDownloaded] = useState<DownloadedUpdate | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleDownload = useCallback(async () => {
    setStage("downloading");
    setError(null);
    try {
      const result = await BeaconUpdater.downloadUpdate(update, setProgress);
      setDownloaded(result);
      setStage("downloaded");
    } catch (err) {
      setError(String(err));
      setStage("error");
    }
  }, [update]);

  const handleApply = useCallback(async () => {
    if (!downloaded) return;
    setStage("applying");
    setError(null);
    try {
      // "immediate" reloads the app right away once the signature is verified and the bundle is
      // swapped in. Use "on_next_restart" or "on_next_resume" for a less disruptive rollout.
      await BeaconUpdater.applyUpdate(downloaded, { installMode: "immediate" });
      setStage("applied");
    } catch (err) {
      setError(String(err));
      setStage("error");
      Alert.alert(
        "Beacon",
        `Update was rejected (${String(err)}). The previous bundle is untouched and still running.`,
      );
    }
  }, [downloaded]);

  const fractionLabel =
    progress && progress.fraction >= 0 ? `${Math.round(progress.fraction * 100)}%` : "…";

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Update available</Text>
      <Text style={styles.meta}>Label: {update.label}</Text>
      <Text style={styles.meta}>Size: {(update.size / 1024).toFixed(1)} KB</Text>
      <Text style={styles.meta}>Delivery: {update.isDiff ? "binary diff patch" : "full bundle"}</Text>
      {update.isMandatory ? <Text style={styles.mandatory}>This update is mandatory.</Text> : null}

      <View style={styles.spacer} />

      {stage === "idle" && <Button title="Download update" onPress={handleDownload} />}

      {stage === "downloading" && (
        <View style={styles.progressBox}>
          <Text>Downloading… {fractionLabel}</Text>
          <View style={styles.progressTrack}>
            <View
              style={[
                styles.progressFill,
                { width: progress && progress.fraction >= 0 ? `${progress.fraction * 100}%` : "10%" },
              ]}
            />
          </View>
        </View>
      )}

      {stage === "downloaded" && <Button title="Apply update" onPress={handleApply} />}

      {stage === "applying" && <Text>Verifying signature and applying…</Text>}

      {stage === "applied" && (
        <Text>
          Applied. With installMode "immediate" the app reloads on its own — you shouldn't
          normally see this screen again after that reload.
        </Text>
      )}

      {stage === "error" && error && <Text style={styles.error}>{error}</Text>}

      <View style={styles.spacer} />
      <Button title="Back" onPress={onDone} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  title: { fontSize: 20, fontWeight: "600", marginBottom: 16 },
  meta: { fontSize: 14, color: "#555", marginBottom: 4 },
  mandatory: { fontSize: 14, color: "#b00020", marginTop: 8, fontWeight: "600" },
  spacer: { height: 24 },
  progressBox: { width: "100%", alignItems: "center" },
  progressTrack: {
    width: "100%",
    height: 8,
    borderRadius: 4,
    backgroundColor: "#e0e0e0",
    marginTop: 8,
    overflow: "hidden",
  },
  progressFill: { height: "100%", backgroundColor: "#2f6fed" },
  error: { color: "#b00020", textAlign: "center" },
});
