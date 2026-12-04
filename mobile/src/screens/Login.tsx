import { useState } from "react";
import { Alert, KeyboardAvoidingView, Platform, Text, View } from "react-native";
import { api, session, type User } from "../api";
import { useApp } from "../AppContext";
import { Button, Field, H1, Muted, Sheet, styles } from "../components/ui";
import { server } from "../config";
import { C } from "../theme";

export default function Login({ onLogged }: { onLogged: (u: User) => void }) {
  const { t } = useApp();
  const [signup, setSignup] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState(server.url);

  const submit = async () => {
    setBusy(true);
    try {
      await server.set(url);
      const r = signup ? await api.register({ name, email, password }) : await api.login(email, password);
      await session.set(r.token);
      onLogged(r.user);
    } catch (e) {
      Alert.alert(t.error, (e as Error).message === "Network request failed" ? `Serveur injoignable : ${server.url}` : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1, justifyContent: "flex-end" }}>
      <Sheet style={{ position: "relative" }}>
        <Text style={{ color: C.text, fontWeight: "800", fontSize: 17 }}>{t.appName} <Text style={{ color: C.route }}>Moncton</Text></Text>
        <H1>{signup ? t.signup : t.login}</H1>
        <View style={{ gap: 8 }}>
          {signup && <Field placeholder={t.fullName} value={name} onChangeText={setName} autoComplete="name" />}
          <Field placeholder={t.email} value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoComplete="email" />
          <Field placeholder={t.password} value={password} onChangeText={setPassword} secureTextEntry autoComplete={signup ? "new-password" : "current-password"} />
          <Button kind="primary" title={signup ? t.signUpBtn : t.signIn} onPress={submit} disabled={busy || !email || password.length < 8 || !url.trim()} />
          <Button kind="ghost" small title={signup ? t.haveAccount : t.noAccount} onPress={() => setSignup(!signup)} />
          {signup && <Muted style={{ textAlign: "center" }}>{t.firstAccount}</Muted>}
          <Muted>Serveur / Server</Muted>
          <Field placeholder="https://votre-serveur.ca" value={url} onChangeText={setUrl} autoCapitalize="none" autoCorrect={false}
            keyboardType="url" style={styles.muted} />
        </View>
      </Sheet>
    </KeyboardAvoidingView>
  );
}
