import { useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { client, unwrap } from "@/data/http/client";
import { safeNext, useLiveAuth } from "@/session/LiveSession";
import { AuthField, AuthLayout, FormError } from "./AuthLayout";
import { errorMessage } from "@/lib/errors";

export default function Mfa() {
  const { me, signedIn } = useLiveAuth();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [code, setCode] = useState("");
  const [secret, setSecret] = useState<string | null>(null);
  const [uri, setUri] = useState<string | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const next = safeNext(params.get("next"));

  if (me === undefined) return null;
  if (!me) return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />;
  if (!me.mfaRequired && !me.mfaEnrollmentRequired && recoveryCodes.length === 0)
    return <Navigate to={next} replace />;

  const begin = async () => {
    setBusy(true);
    setError(null);
    try {
      const data = await unwrap(client.POST("/api/v1/auth/mfa/enroll"));
      setSecret(data.secret);
      setUri(data.provisioningUri);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (me.mfaEnrollmentRequired) {
        const data = await unwrap(client.POST("/api/v1/auth/mfa/enroll/confirm", { body: { code } }));
        signedIn(data.me);
        setRecoveryCodes(data.recoveryCodes);
      } else {
        const updated = await unwrap(client.POST("/api/v1/auth/mfa/verify", { body: { code } }));
        signedIn(updated);
        navigate(next, { replace: true });
      }
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  if (recoveryCodes.length) {
    return (
      <AuthLayout
        title="Codes de secours"
        description="Conservez ces codes dans un gestionnaire de mots de passe. Ils ne seront plus affichés."
      >
        <ul className="grid grid-cols-2 gap-2 rounded-lg bg-secondary p-4 font-mono text-sm">
          {recoveryCodes.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        <Button className="mt-5 w-full" onClick={() => navigate(next, { replace: true })}>
          J'ai sauvegardé mes codes
        </Button>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title={me.mfaEnrollmentRequired ? "Sécuriser le compte administrateur" : "Double authentification"}
      description={
        me.mfaEnrollmentRequired
          ? "Le second facteur est obligatoire avant tout accès administrateur."
          : "Saisissez le code de votre application ou un code de secours."
      }
    >
      <FormError message={error} />
      {me.mfaEnrollmentRequired && !secret ? (
        <Button className="w-full" onClick={() => void begin()} disabled={busy}>
          {busy && <Loader2 className="animate-spin" aria-hidden="true" />}
          Commencer la configuration
        </Button>
      ) : (
        <div className="space-y-4">
          {secret && (
            <div className="rounded-lg bg-secondary p-4 text-sm">
              <p>Ajoutez ce secret dans votre application d'authentification :</p>
              <code className="mt-2 block break-all font-mono font-semibold">{secret}</code>
              <details className="mt-3">
                <summary className="cursor-pointer">Adresse de configuration manuelle</summary>
                <code className="mt-2 block break-all text-xs">{uri}</code>
              </details>
            </div>
          )}
          <AuthField
            id="mfa-code"
            label={me.mfaEnrollmentRequired ? "Code à 6 chiffres" : "Code MFA ou de secours"}
            inputMode="numeric"
            autoComplete="one-time-code"
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
          <Button className="w-full" onClick={() => void submit()} disabled={busy || code.length < 6}>
            {busy && <Loader2 className="animate-spin" aria-hidden="true" />}
            Valider
          </Button>
        </div>
      )}
    </AuthLayout>
  );
}
