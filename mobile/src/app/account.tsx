import Ionicons from "@expo/vector-icons/Ionicons";
import { useRouter } from "expo-router";
import { useEffect, useRef } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Button } from "@/components/Buttons";
import { Screen } from "@/components/Screen";
import { radii, spacing, useKeatingTheme } from "@/constants/theme";
import { useNotOrganicAccount } from "@/state/NotOrganicAccountProvider";
import { MobileKnowledgeSources } from "@/components/MobileKnowledgeSources";
import { MobileEvolutionJobs } from "@/components/MobileEvolutionJobs";

export default function AccountScreen() {
  const router = useRouter();
  const theme = useKeatingTheme();
  const styles = createStyles(theme);
  const { status, session, account, error, verification, login, logout, refresh } = useNotOrganicAccount();
  const signedIn = status === "signed-in";
  const unconfirmed = !!verification || status === "unconfirmed";
  // A fresh email_not_verified refusal opens the confirm-email screen once.
  const shownFor = useRef<number | null>(null);
  useEffect(() => {
    if (!verification || shownFor.current === verification.createdAt) return;
    shownFor.current = verification.createdAt;
    router.push("/confirm-email" as never);
  }, [verification, router]);
  const identity = account?.handle ?? account?.display_name ?? account?.did ?? account?.id ?? session?.accountId;

  return (
    <Screen
      title="Not Organic account"
      subtitle="One account for hosted inference and shared learning evolution"
      action={<Button compact variant="quiet" onPress={() => router.back()}>Done</Button>}
    >
      <View style={styles.card}>
        <View style={styles.statusRow}>
          <View style={[styles.icon, signedIn && styles.iconActive]}>
            <Ionicons name={signedIn ? "checkmark" : "person-outline"} size={22} color={signedIn ? theme.colors.primaryInk : theme.colors.textMuted} />
          </View>
          <View style={styles.copy}>
            <Text style={styles.heading}>{unconfirmed ? "Confirm your email" : signedIn ? "Signed in" : status === "authorizing" ? "Signing in…" : "Not signed in"}</Text>
            <Text style={styles.detail}>{identity ? String(identity) : "Connect mobile to the same Not Organic account you use in the browser."}</Text>
          </View>
        </View>
        {session ? <Text style={styles.scope}>Access: {session.scope.split(" ").join(" · ")}</Text> : null}
        {error && !unconfirmed ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        {unconfirmed ? (
          <View style={styles.confirm}>
            <View style={styles.warnDot} />
            <Text style={styles.confirmText}>
              {verification?.verification?.emailHint
                ? `Not Organic sent a code to ${verification.verification.emailHint}. Confirm it to use your account.`
                : "Not Organic needs you to confirm your email before Keating can use your account."}
            </Text>
          </View>
        ) : null}
        {unconfirmed ? <Button onPress={() => router.push("/confirm-email" as never)}>Confirm email</Button> : null}
        {signedIn ? (
          <View style={styles.actions}>
            <Button variant="secondary" onPress={() => void refresh()}>Refresh account</Button>
            <Button variant="danger" onPress={() => void logout()}>Sign out</Button>
          </View>
        ) : unconfirmed ? null : (
          <Button loading={status === "authorizing" || status === "loading"} onPress={() => void login()}>Sign in with Not Organic</Button>
        )}
      </View>

      <MobileKnowledgeSources />
      {signedIn && session?.accountId && session.scope.split(/\s+/).includes("evolution:read") ? (
        <MobileEvolutionJobs key={session.accountId} accountId={session.accountId}
          canExecute={session.scope.split(/\s+/).includes("evolution:execute")} canSubmitEvidence={session.scope.split(/\s+/).includes("evolution:write")} />
      ) : null}
      <View style={styles.note}>
        <Text style={styles.noteTitle}>What connects</Text>
        <Text style={styles.noteBody}>Your wallet, hosted model access, account sync key, and learning jobs use this account. The signing key stays on this device.</Text>
      </View>
    </Screen>
  );
}

function createStyles(theme: ReturnType<typeof useKeatingTheme>) {
  const { colors, type } = theme;
  return StyleSheet.create({
    card: { gap: spacing.lg, padding: spacing.lg, borderRadius: radii.lg, borderWidth: 1, borderColor: colors.borderStrong, backgroundColor: colors.surfaceRaised },
    statusRow: { flexDirection: "row", alignItems: "center", gap: spacing.md },
    icon: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: colors.surfacePressed },
    iconActive: { backgroundColor: colors.primary },
    copy: { flex: 1, minWidth: 0 },
    heading: { ...type.heading, color: colors.text },
    detail: { ...type.body, marginTop: spacing.xs, color: colors.textMuted },
    scope: { ...type.caption, ...type.mono, color: colors.textMuted },
    error: { ...type.body, color: colors.error },
    confirm: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm },
    warnDot: { width: 8, height: 8, marginTop: 7, backgroundColor: colors.warning, transform: [{ rotate: "45deg" }] },
    confirmText: { ...type.body, flex: 1, color: colors.text },
    actions: { gap: spacing.sm },
    note: { marginTop: spacing.xl, gap: spacing.sm },
    noteTitle: { ...type.label, color: colors.text },
    noteBody: { ...type.body, color: colors.textMuted },
  });
}
