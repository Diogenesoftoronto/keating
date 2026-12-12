import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { Screen } from "@/components/Screen";
import { useKeatingTheme } from "@/constants/theme";
import { NOTORGANIC_MOBILE_REDIRECT_URI } from "@/lib/notorganic-account/contracts";
import { useNotOrganicAccount } from "@/state/NotOrganicAccountProvider";
import { NotOrganicEmailNotVerifiedError } from "@/lib/notorganic-account/verification";

export default function NotOrganicCallbackScreen() {
  const params = useLocalSearchParams<Record<string, string | string[]>>();
  const router = useRouter();
  const theme = useKeatingTheme();
  const { completeLogin, error } = useNotOrganicAccount();
  const callbackUrl = useMemo(() => {
    const url = new URL(NOTORGANIC_MOBILE_REDIRECT_URI);
    for (const [key, raw] of Object.entries(params)) {
      const value = Array.isArray(raw) ? raw[0] : raw;
      if (value !== undefined) url.searchParams.set(key, value);
    }
    return url.toString();
  }, [params]);

  useEffect(() => {
    const search = new URL(callbackUrl).searchParams;
    // The hosted confirmation page deep-links back with confirmed=1 or confirmation_error.
    if (search.has("confirmed") || search.has("confirmation_error")) {
      router.replace({ pathname: "/confirm-email", params: Object.fromEntries(search) } as never);
      return;
    }
    void completeLogin(callbackUrl).then(() => router.replace("/account" as never)).catch((cause: unknown) => {
      if (cause instanceof NotOrganicEmailNotVerifiedError) router.replace("/confirm-email" as never);
    });
  }, [callbackUrl, completeLogin, router]);

  return (
    <Screen title="Completing sign-in" subtitle="Returning securely from Not Organic">
      <View style={styles.center}>
        <ActivityIndicator color={theme.colors.primaryText} />
        {error ? <Text style={[styles.error, { color: theme.colors.error }]}>{error}</Text> : null}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({ center: { alignItems: "center", gap: 16, paddingTop: 48 }, error: { textAlign: "center" } });
