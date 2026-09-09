/**
 * `<BeaconQaSwitcherModal>` — a ready-made in-app QA version switcher. Wire it up behind whatever
 * internal-only affordance your app already has (a hidden long-press, a debug menu entry, a
 * build-flavor check) and a tester can see every release they've been invited to preview, pull the
 * exact bytes regardless of that release's rolloutPercentage, and report a pass/fail verdict —
 * without an operator ever needing to bump a percentage or ship a separate build just for them.
 *
 * THE MECHANISM (see `packages/server/src/routes/qaPreview.ts`'s doc comment for the full story):
 * an operator invites a specific device to test a specific release from the dashboard's Test Lab
 * tab (or `POST /releases/:id/qa-sessions`), which also allowlists that device for it. This modal
 * only ever shows releases with a real invitation like that — there is no "browse every release"
 * capability anywhere in Beacon's device-facing API, by design (see `BeaconUpdater.listQaPreviews`).
 *
 * WHY "PREVIEW" AND "REPORT RESULT" ARE SEPARATE STEPS, NOT ONE: `applyUpdate({ installMode:
 * "immediate" })` restarts the app process to boot the previewed build — there is no "after
 * applying" moment left in that same session to show a pass/fail prompt. The tester previews a
 * build (this modal downloads, applies, and the app restarts running it), actually uses the app to
 * judge it, then reopens this same modal — now running on the previewed build — and taps "Report
 * result" for that session to record their verdict. Deliberately not auto-detected ("is the app
 * currently running this exact release?") — `BeaconUpdater.getCurrentVersion()` only exposes a
 * per-channel label, not a releaseId, and a QA preview may not even be on this device's configured
 * channel at all, so any such heuristic would be guessing. Letting the tester say so explicitly is
 * simpler and cannot be wrong.
 *
 * Deliberately NOT wired into `<BeaconUpdaterProvider>`/`useBeaconUpdate()` — this is an opt-in,
 * internal-only surface most app users should never see, not part of the normal update flow.
 *
 * HONESTY NOTE: built against `BeaconUpdater`'s real, already-verified `downloadUpdate`/
 * `applyUpdate` methods and typechecked against this package's real `react-native` devDependency —
 * like `BeaconUpdaterProvider`, this specific orchestration (the modal UI and its state machine)
 * has not been exercised inside a real linked app or on a real device in this environment. See the
 * package README's "What's verified" section.
 */
import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, FlatList, Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { BeaconUpdater } from "./BeaconUpdater";
import type { DownloadProgress, QaPreviewSession, UpdateInfo } from "./types";

type Stage =
  | { kind: "list" }
  | { kind: "downloading"; session: QaPreviewSession; progress: DownloadProgress | null }
  | { kind: "applying"; session: QaPreviewSession }
  | { kind: "feedback"; session: QaPreviewSession }
  | { kind: "submitting"; session: QaPreviewSession }
  | { kind: "submitted"; session: QaPreviewSession };

export interface BeaconQaSwitcherModalProps {
  visible: boolean;
  onClose: () => void;
  /** Fired right after a preview build has been downloaded and applied — before the app restarts
   *  to boot it (see this file's doc comment for why there's no "after restart" moment to fire it
   *  from instead). Optional; the modal itself doesn't need it for anything. */
  onPreviewApplied?: (update: UpdateInfo) => void;
}

function statusLabel(status: QaPreviewSession["status"]): string {
  if (status === "passed") return "✓ Passed";
  if (status === "failed") return "✗ Failed";
  return "Pending";
}

export function BeaconQaSwitcherModal({ visible, onClose, onPreviewApplied }: BeaconQaSwitcherModalProps): React.JSX.Element {
  const [sessions, setSessions] = useState<QaPreviewSession[] | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [stage, setStage] = useState<Stage>({ kind: "list" });
  const [feedbackText, setFeedbackText] = useState("");

  const loadSessions = useCallback(async () => {
    setError(null);
    try {
      setSessions(await BeaconUpdater.listQaPreviews());
    } catch (err) {
      setError(err instanceof Error ? err : new Error(String(err)));
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    setStage({ kind: "list" });
    setFeedbackText("");
    setSessions(null);
    void loadSessions();
  }, [visible, loadSessions]);

  const previewSession = useCallback(
    async (session: QaPreviewSession) => {
      setError(null);
      setStage({ kind: "downloading", session, progress: null });
      try {
        const update = await BeaconUpdater.fetchQaPreview(session.releaseId);
        const downloaded = await BeaconUpdater.downloadUpdate(update, (progress) => {
          setStage((prev) => (prev.kind === "downloading" ? { ...prev, progress } : prev));
        });
        setStage({ kind: "applying", session });
        await BeaconUpdater.applyUpdate(downloaded, { installMode: "immediate" });
        onPreviewApplied?.(update);
        // "immediate" tears the process down to restart on its own (see applyUpdate's doc comment)
        // — nothing rendered after this point will be seen for long, so `stage` is deliberately
        // left as "applying" rather than racing to show something else first.
      } catch (err) {
        setError(err instanceof Error ? err : new Error(String(err)));
        setStage({ kind: "list" });
      }
    },
    [onPreviewApplied],
  );

  const submitFeedback = useCallback(
    async (session: QaPreviewSession, status: "passed" | "failed") => {
      setError(null);
      setStage({ kind: "submitting", session });
      try {
        await BeaconUpdater.submitQaFeedback(session.sessionId, status, feedbackText.trim() || undefined);
        setStage({ kind: "submitted", session });
        void loadSessions();
      } catch (err) {
        setError(err instanceof Error ? err : new Error(String(err)));
        setStage({ kind: "feedback", session });
      }
    },
    [feedbackText, loadSessions],
  );

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text style={styles.title}>QA preview builds</Text>
            <Pressable onPress={onClose} hitSlop={12}>
              <Text style={styles.closeLabel}>Close</Text>
            </Pressable>
          </View>

          {error && <Text style={styles.errorText}>{error.message}</Text>}

          {stage.kind === "list" && (
            <>
              {sessions === null && !error && <ActivityIndicator style={styles.spinner} />}
              {sessions !== null && sessions.length === 0 && (
                <Text style={styles.emptyText}>
                  No preview builds yet. An operator invites this device to test a release from the dashboard&apos;s Test
                  Lab tab.
                </Text>
              )}
              {sessions !== null && sessions.length > 0 && (
                <FlatList
                  data={sessions}
                  keyExtractor={(item) => item.sessionId}
                  renderItem={({ item }) => (
                    <View style={styles.row}>
                      <Text style={styles.rowTitle}>
                        #{item.label} · {item.channelName}
                        {item.isMandatory ? " · mandatory" : ""}
                      </Text>
                      {item.description && <Text style={styles.rowSubtitle}>{item.description}</Text>}
                      <Text style={item.status === "failed" ? styles.rowStatusFailed : styles.rowStatus}>
                        {statusLabel(item.status)}
                        {item.feedback ? ` — ${item.feedback}` : ""}
                      </Text>
                      <View style={styles.rowActions}>
                        <Pressable style={styles.actionButton} onPress={() => void previewSession(item)}>
                          <Text style={styles.actionButtonLabel}>Preview this build</Text>
                        </Pressable>
                        <Pressable
                          style={styles.actionButtonSecondary}
                          onPress={() => setStage({ kind: "feedback", session: item })}
                        >
                          <Text style={styles.actionButtonSecondaryLabel}>Report result</Text>
                        </Pressable>
                      </View>
                    </View>
                  )}
                />
              )}
            </>
          )}

          {(stage.kind === "downloading" || stage.kind === "applying") && (
            <View style={styles.centerBlock}>
              <ActivityIndicator />
              <Text style={styles.progressText}>
                {stage.kind === "downloading"
                  ? stage.progress && stage.progress.fraction >= 0
                    ? `Downloading… ${Math.round(stage.progress.fraction * 100)}%`
                    : "Downloading…"
                  : "Applying — the app will restart momentarily…"}
              </Text>
            </View>
          )}

          {stage.kind === "feedback" && (
            <View style={styles.centerBlock}>
              <Text style={styles.rowTitle}>Report result for #{stage.session.label}</Text>
              <TextInput
                style={styles.textInput}
                placeholder="Optional notes — what did you see?"
                placeholderTextColor="#8b8b96"
                multiline
                value={feedbackText}
                onChangeText={setFeedbackText}
              />
              <View style={styles.rowActions}>
                <Pressable style={styles.actionButtonPass} onPress={() => void submitFeedback(stage.session, "passed")}>
                  <Text style={styles.actionButtonLabel}>Looks good</Text>
                </Pressable>
                <Pressable style={styles.actionButtonFail} onPress={() => void submitFeedback(stage.session, "failed")}>
                  <Text style={styles.actionButtonLabel}>Found an issue</Text>
                </Pressable>
              </View>
              <Pressable onPress={() => setStage({ kind: "list" })}>
                <Text style={styles.closeLabel}>Back</Text>
              </Pressable>
            </View>
          )}

          {stage.kind === "submitting" && (
            <View style={styles.centerBlock}>
              <ActivityIndicator />
            </View>
          )}

          {stage.kind === "submitted" && (
            <View style={styles.centerBlock}>
              <Text style={styles.rowSubtitle}>Thanks — recorded for release #{stage.session.label}.</Text>
              <Pressable style={styles.actionButton} onPress={() => setStage({ kind: "list" })}>
                <Text style={styles.actionButtonLabel}>Back to list</Text>
              </Pressable>
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(0,0,0,0.5)",
  },
  sheet: {
    maxHeight: "80%",
    backgroundColor: "#17171c",
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    padding: 16,
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 12,
  },
  title: {
    color: "#fff",
    fontSize: 18,
    fontWeight: "600",
  },
  closeLabel: {
    color: "#8b8bf5",
    fontSize: 15,
  },
  errorText: {
    color: "#f97066",
    marginBottom: 8,
  },
  emptyText: {
    color: "#b0b0bb",
    fontSize: 14,
    paddingVertical: 24,
    textAlign: "center",
  },
  spinner: {
    marginVertical: 24,
  },
  row: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#2c2c34",
    paddingVertical: 12,
    gap: 4,
  },
  rowTitle: {
    color: "#fff",
    fontSize: 15,
    fontWeight: "600",
  },
  rowSubtitle: {
    color: "#b0b0bb",
    fontSize: 13,
  },
  rowStatus: {
    color: "#7ee787",
    fontSize: 12,
  },
  rowStatusFailed: {
    color: "#f97066",
    fontSize: 12,
  },
  rowActions: {
    flexDirection: "row",
    gap: 8,
    marginTop: 8,
  },
  actionButton: {
    backgroundColor: "#5865f2",
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 14,
  },
  actionButtonSecondary: {
    borderColor: "#5865f2",
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 14,
  },
  actionButtonPass: {
    backgroundColor: "#2ea043",
    borderRadius: 8,
    paddingVertical: 10,
    paddingHorizontal: 16,
  },
  actionButtonFail: {
    backgroundColor: "#da3633",
    borderRadius: 8,
    paddingVertical: 10,
    paddingHorizontal: 16,
  },
  actionButtonLabel: {
    color: "#fff",
    fontSize: 13,
    fontWeight: "600",
  },
  actionButtonSecondaryLabel: {
    color: "#8b8bf5",
    fontSize: 13,
    fontWeight: "600",
  },
  centerBlock: {
    paddingVertical: 24,
    gap: 12,
  },
  progressText: {
    color: "#b0b0bb",
    textAlign: "center",
  },
  textInput: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#2c2c34",
    borderRadius: 8,
    padding: 10,
    color: "#fff",
    minHeight: 60,
    textAlignVertical: "top",
  },
});
