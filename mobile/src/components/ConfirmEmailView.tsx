import Ionicons from "@expo/vector-icons/Ionicons";
import { useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import {
  VERIFICATION_CODE_LENGTH,
  formatCountdown,
  normalizeVerificationCode,
  plausibleEmail,
  secondsUntil,
  type ConfirmEmailState,
} from "@keating/learner-contracts";
import { Button } from "@/components/Buttons";
import { radii, spacing, useKeatingTheme } from "@/constants/theme";

export interface ConfirmEmailViewProps {
  state: ConfirmEmailState;
  now: number;
  checking?: boolean;
  continuing?: boolean;
  resumeError?: string | null;
  onCode(code: string): void;
  onSubmit(code?: string): void;
  onResend(): void;
  onChangeStart(): void;
  onChangeCancel(): void;
  onChangeSubmit(email: string): void;
  onOpenPortal(): void;
  onCheckAgain(): void;
  onContinue(): void;
  onDismiss(): void;
}

/**
 * One native text field drawn as six cells: OS one-time-code autofill, paste and
 * screen readers all see a single "Confirmation code" input, while typing fills
 * the cells left to right and the sixth digit submits.
 */
export function CodeCells({ value, onChange, onComplete, disabled, invalid }: { value: string; onChange(code: string): void; onComplete(code: string): void; disabled?: boolean; invalid?: boolean }) {
  const theme = useKeatingTheme();
  const styles = createStyles(theme);
  const input = useRef<TextInput>(null);
  const [focused, setFocused] = useState(false);
  return (
    <Pressable accessible={false} onPress={() => input.current?.focus()} style={styles.cellsRow}>
      {Array.from({ length: VERIFICATION_CODE_LENGTH }, (_, index) => {
        const active = focused && index === Math.min(value.length, VERIFICATION_CODE_LENGTH - 1);
        return (
          <View key={index} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden
            style={[styles.cell, active && styles.cellActive, invalid && styles.cellInvalid, disabled && styles.cellDisabled]}>
            <Text style={styles.cellText}>{value[index] ?? ""}</Text>
          </View>
        );
      })}
      <TextInput
        ref={input}
        value={value}
        autoFocus
        editable={!disabled}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChangeText={(text) => {
          const code = normalizeVerificationCode(text);
          onChange(code);
          if (code.length === VERIFICATION_CODE_LENGTH) onComplete(code);
        }}
        keyboardType="number-pad"
        textContentType="oneTimeCode"
        autoComplete="one-time-code"
        maxLength={VERIFICATION_CODE_LENGTH}
        caretHidden
        accessibilityLabel={`Confirmation code, ${VERIFICATION_CODE_LENGTH} digits`}
        accessibilityHint={invalid ? "The last code didn’t match" : undefined}
        style={styles.hiddenInput}
      />
    </Pressable>
  );
}

export function ConfirmEmailView(props: ConfirmEmailViewProps) {
  const { state, now } = props;
  const theme = useKeatingTheme();
  const styles = createStyles(theme);
  const { colors } = theme;
  const [email, setEmail] = useState("");
  const wait = secondsUntil(state.resendAvailableAt, now);
  const busy = state.phase === "submitting" || state.phase === "saving";

  if (state.phase === "confirmed") {
    return (
      <View style={styles.card}>
        <View accessibilityRole="summary" accessibilityLiveRegion="polite" style={styles.success}>
          <View style={styles.successIcon}><Ionicons name="checkmark" size={26} color={colors.primaryInk} /></View>
          <Text style={styles.heading}>Email confirmed</Text>
          <Text style={styles.muted}>{props.continuing ? "Picking up where you left off…" : "You’re all set."}</Text>
        </View>
        {props.resumeError ? <Text accessibilityRole="alert" style={styles.error}>{props.resumeError}</Text> : null}
        <Button loading={props.continuing} onPress={props.onContinue}>Continue</Button>
      </View>
    );
  }

  if (state.phase === "changing" || state.phase === "saving") {
    const valid = plausibleEmail(email);
    return (
      <View style={styles.card}>
        <Text style={styles.body}>We’ll send a new code to this address. Your account email changes once you confirm it.</Text>
        <TextInput value={email} onChangeText={setEmail} autoFocus editable={!busy} keyboardType="email-address" autoCapitalize="none" autoCorrect={false}
          autoComplete="email" textContentType="emailAddress" accessibilityLabel="Email address" placeholder="you@example.com"
          placeholderTextColor={colors.textFaint} style={styles.field} onSubmitEditing={() => valid && props.onChangeSubmit(email.trim())} />
        {state.error ? <Text accessibilityRole="alert" style={styles.error}>{state.error}</Text> : null}
        <View style={styles.actions}>
          <Button variant="primary" loading={state.phase === "saving"} disabled={!valid} onPress={() => props.onChangeSubmit(email.trim())}>Send code</Button>
          <Button variant="quiet" disabled={busy} onPress={props.onChangeCancel}>Cancel</Button>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.card}>
      <Text style={styles.body}>{state.canUseCode ? "Enter the 6-digit code we emailed you." : "Open the confirmation email from Not Organic and follow its link."}</Text>
      {state.emailHint ? (
        <View style={styles.address} accessible accessibilityLabel={`Unconfirmed address ${state.emailHint}`}>
          <View style={styles.warnDot} />
          <Text style={styles.addressText}>{state.emailHint}</Text>
        </View>
      ) : null}
      {state.canUseCode ? <CodeCells value={state.code} disabled={busy} invalid={state.errorKind === "invalid"} onChange={props.onCode} onComplete={props.onSubmit} /> : null}
      {state.phase === "submitting" ? <Text accessibilityLiveRegion="polite" style={styles.muted}>Checking code…</Text> : null}
      {state.error ? (
        <Text accessibilityRole="alert" style={styles.error}>{state.error}{state.supportId ? ` Reference: ${state.supportId}` : ""}</Text>
      ) : state.notice ? <Text accessibilityLiveRegion="polite" style={styles.muted}>{state.notice}</Text> : null}
      {state.canUseCode ? (
        <View style={styles.linkRow}>
          <Button compact variant="quiet" disabled={wait > 0 || busy} loading={state.resending} onPress={props.onResend}>
            {wait > 0 ? `Resend in ${formatCountdown(wait)}` : "Resend code"}
          </Button>
          <Button compact variant="quiet" disabled={busy} onPress={props.onChangeStart}>Change address</Button>
        </View>
      ) : null}
      <View style={styles.actions}>
        {state.canUseCode ? (
          <Button loading={state.phase === "submitting"} disabled={state.code.length !== VERIFICATION_CODE_LENGTH} onPress={() => props.onSubmit()}>Confirm</Button>
        ) : (
          <Button loading={props.checking || props.continuing} onPress={props.onCheckAgain}>I’ve confirmed, continue</Button>
        )}
        {state.portalUrl ? <Button variant="secondary" onPress={props.onOpenPortal}>Open confirmation page</Button> : null}
        {state.canUseCode ? <Button variant="quiet" loading={props.checking} disabled={busy} onPress={props.onCheckAgain}>I’ve confirmed</Button> : null}
        <Button variant="quiet" onPress={props.onDismiss}>Not now</Button>
      </View>
      {props.resumeError ? <Text accessibilityRole="alert" style={styles.error}>{props.resumeError}</Text> : null}
    </View>
  );
}

function createStyles(theme: ReturnType<typeof useKeatingTheme>) {
  const { colors, type } = theme;
  return StyleSheet.create({
    card: { gap: spacing.lg, padding: spacing.lg, borderRadius: radii.lg, borderWidth: 1, borderColor: colors.borderStrong, backgroundColor: colors.surfaceRaised },
    body: { ...type.body, color: colors.text },
    heading: { ...type.heading, color: colors.text },
    muted: { ...type.caption, color: colors.textMuted, textAlign: "center" },
    error: { ...type.body, color: colors.error },
    address: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
    warnDot: { width: 8, height: 8, backgroundColor: colors.warning, transform: [{ rotate: "45deg" }] },
    addressText: { ...type.monoBold, color: colors.text, flexShrink: 1 },
    cellsRow: { flexDirection: "row", justifyContent: "center", gap: spacing.sm },
    cell: { width: 44, height: 54, alignItems: "center", justifyContent: "center", borderRadius: radii.md, borderWidth: 1, borderColor: colors.borderStrong, backgroundColor: colors.surface },
    cellActive: { borderColor: colors.primaryText, borderWidth: 2 },
    cellInvalid: { borderColor: colors.error, borderWidth: 2 },
    cellDisabled: { opacity: 0.6 },
    cellText: { ...type.monoBold, fontSize: 22, color: colors.text },
    hiddenInput: { position: "absolute", width: 1, height: 1, opacity: 0 },
    linkRow: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: spacing.sm },
    actions: { gap: spacing.sm },
    field: { ...type.body, minHeight: 44, paddingHorizontal: spacing.md, borderRadius: radii.md, borderWidth: 1, borderColor: colors.borderStrong, backgroundColor: colors.surface, color: colors.text },
    success: { alignItems: "center", gap: spacing.sm, paddingVertical: spacing.md },
    successIcon: { width: 48, height: 48, borderRadius: 24, alignItems: "center", justifyContent: "center", backgroundColor: colors.primary },
  });
}
