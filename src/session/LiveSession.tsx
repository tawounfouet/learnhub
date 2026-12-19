import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { Navigate, useLocation, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { ErrorState } from "@/components/common/ErrorState";
import { client, onUnauthenticated, setCsrfToken, unwrap, type Schemas } from "@/data/http/client";
import { fetchMe } from "@/data/http";
import { UnauthenticatedError } from "@/lib/errors";
import { DemoSessionContext, type DemoSessionValue } from "./DemoSession";

// Session réelle (VITE_API=http) : le compte vient de GET /me, le rôle n'est plus choisi librement.

export type Me = Schemas["MeOut"];

interface LiveAuthValue {
  /** `undefined` pendant le premier chargement, `null` si personne n'est connecté. */
  me: Me | null | undefined;
  /** Enregistre le compte renvoyé par la connexion ou l'inscription. */
  signedIn: (me: Me) => void;
  signOut: () => Promise<void>;
  refresh: () => Promise<unknown>;
  /** Vrai juste après une déconnexion volontaire : pas de retour automatique à la page quittée. */
  signedOut: boolean;
}

const LiveAuthContext = createContext<LiveAuthValue | null>(null);
export const ME_KEY = ["me"] as const;

async function loadMe(): Promise<Me | null> {
  try {
    return await fetchMe();
  } catch (error) {
    if (error instanceof UnauthenticatedError) return null;
    throw error;
  }
}

export function LiveAuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const meQuery = useQuery({ queryKey: ME_KEY, queryFn: loadMe, retry: false, staleTime: Infinity });
  const signedOut = useRef(false);

  const forget = useCallback(() => {
    setCsrfToken(null);
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== ME_KEY[0] });
    qc.setQueryData(ME_KEY, null);
  }, [qc]);

  // Session expirée ou révoquée pendant la navigation : retour à l'écran de connexion. Un visiteur
  // (leçon publique) n'a pas de session à effacer : un 401 ne doit pas vider le cache de la page.
  useEffect(
    () =>
      onUnauthenticated(() => {
        if (qc.getQueryData(ME_KEY)) forget();
      }),
    [forget, qc],
  );

  const value = useMemo<LiveAuthValue>(
    () => ({
      me: meQuery.isError ? null : meQuery.data,
      signedOut: signedOut.current,
      signedIn: (me) => {
        signedOut.current = false;
        setCsrfToken(me.csrfToken);
        qc.removeQueries({ predicate: (q) => q.queryKey[0] !== ME_KEY[0] });
        qc.setQueryData(ME_KEY, me);
      },
      signOut: async () => {
        try {
          await unwrap(client.POST("/api/v1/auth/logout"));
        } finally {
          signedOut.current = true;
          forget();
        }
      },
      refresh: () => qc.invalidateQueries({ queryKey: ME_KEY }),
    }),
    [meQuery.data, meQuery.isError, qc, forget],
  );

  if (meQuery.isError) {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <ErrorState
          className="w-full max-w-md"
          title="LearnHub est momentanément indisponible"
          error={meQuery.error}
          onRetry={() => meQuery.refetch()}
        />
      </div>
    );
  }
  return <LiveAuthContext.Provider value={value}>{children}</LiveAuthContext.Provider>;
}

export function useLiveAuth(): LiveAuthValue {
  const ctx = useContext(LiveAuthContext);
  if (!ctx) throw new Error("useLiveAuth doit être utilisé dans <LiveAuthProvider>.");
  return ctx;
}

/** Variante sans erreur, pour les composants partagés entre la démo et l'API réelle. */
export function useOptionalLiveAuth(): LiveAuthValue | null {
  return useContext(LiveAuthContext);
}

export function FullPageSpinner() {
  return (
    <div className="flex min-h-screen items-center justify-center" role="status" aria-live="polite">
      <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-hidden="true" />
      <span className="sr-only">Chargement…</span>
    </div>
  );
}

const noop = () => undefined;

/** Protège les pages de l'application : connexion obligatoire, puis session exposée aux écrans. */
export function AuthGate({ children }: { children: ReactNode }) {
  const { me, signedOut } = useLiveAuth();
  const location = useLocation();
  const session = useMemo<DemoSessionValue | null>(
    () => (me ? { mode: "live", role: me.role, userId: me.id, setRole: noop } : null),
    [me],
  );
  if (me === undefined) return <FullPageSpinner />;
  if (me?.mfaRequired || me?.mfaEnrollmentRequired) {
    const next = location.pathname + location.search;
    return <Navigate to={`/mfa?next=${encodeURIComponent(next)}`} replace />;
  }
  if (!session) {
    if (signedOut) return <Navigate to="/login" replace />;
    const next = location.pathname + location.search;
    return <Navigate to={next === "/" ? "/login" : `/login?next=${encodeURIComponent(next)}`} replace />;
  }
  return <DemoSessionContext.Provider value={session}>{children}</DemoSessionContext.Provider>;
}

const VISITOR: DemoSessionValue = { mode: "live", role: "learner", userId: "", setRole: noop, visitor: true };

/** Pages ouvertes aux visiteurs (leçons publiques) : la session du compte s'il y en a un, sinon un
 * visiteur. La page décide elle-même de renvoyer vers la connexion. */
export function VisitorAllowed({ children }: { children: ReactNode }) {
  const { me } = useLiveAuth();
  const session = useMemo<DemoSessionValue>(
    () => (me ? { mode: "live", role: me.role, userId: me.id, setRole: noop } : VISITOR),
    [me],
  );
  if (me === undefined) return <FullPageSpinner />;
  return <DemoSessionContext.Provider value={session}>{children}</DemoSessionContext.Provider>;
}

/** Destination de connexion qui ramène à la page courante. */
export function loginPath(next: string, page: "/login" | "/register" = "/login"): string {
  return `${page}?next=${encodeURIComponent(next)}`;
}

/** Pages d'authentification : un visiteur déjà connecté est renvoyé vers l'application. */
export function GuestOnly({ children }: { children: ReactNode }) {
  const { me } = useLiveAuth();
  const [params] = useSearchParams();
  if (me === undefined) return <FullPageSpinner />;
  if (me?.mfaRequired || me?.mfaEnrollmentRequired)
    return <Navigate to={`/mfa?next=${encodeURIComponent(safeNext(params.get("next")))}`} replace />;
  if (me) return <Navigate to={safeNext(params.get("next"))} replace />;
  return <>{children}</>;
}

/** Destination après connexion : uniquement un chemin interne, jamais une autre origine. */
export function safeNext(next: string | null | undefined): string {
  if (next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\")) return next;
  return "/catalog";
}
