import createClient, { type Middleware } from "openapi-fetch";
import type { components, paths } from "@/api/schema";
import { NotFoundError, ValidationError } from "@/data/api";
import { UnauthenticatedError } from "@/lib/errors";

export type Schemas = components["schemas"];

/** Corps d'erreur RFC 9457 renvoyé par l'API. */
export interface Problem {
  code: string;
  status: number;
  title?: string;
  detail?: string;
  errors?: { field: string; message: string }[];
}

/** Erreur HTTP de l'API, avec le code stable et le détail par champ. */
export class ApiProblemError extends Error {
  constructor(readonly problem: Problem) {
    super(problem.detail ?? problem.title ?? "La requête a échoué.");
    this.name = "ApiProblemError";
  }

  /** Message du premier champ en erreur, pour l'afficher sous le bon champ d'un formulaire. */
  fieldError(field: string): string | undefined {
    return this.problem.errors?.find((e) => e.field === field)?.message;
  }
}

// ---------- Jeton CSRF ----------

let csrfToken: string | null = null;

/** Mémorise le jeton CSRF renvoyé par /me et /auth/login. */
export function setCsrfToken(token: string | null) {
  csrfToken = token;
}

const csrf: Middleware = {
  onRequest({ request }) {
    if (csrfToken && !["GET", "HEAD", "OPTIONS"].includes(request.method)) {
      request.headers.set("X-CSRF-Token", csrfToken);
    }
    return request;
  },
};

// ---------- Session expirée ----------

const unauthenticatedListeners = new Set<() => void>();

/** Appelé à chaque 401 sur une route qui exige une session (la session locale est alors effacée). */
export function onUnauthenticated(listener: () => void) {
  unauthenticatedListeners.add(listener);
  return () => {
    unauthenticatedListeners.delete(listener);
  };
}

// Un 401 fait partie du parcours normal ici : identifiants incorrects, ou visiteur pas encore connecté.
function isExpected401(request: Request) {
  const path = new URL(request.url).pathname;
  return (
    path.endsWith("/auth/login") ||
    path.endsWith("/auth/register") ||
    (request.method === "GET" && path.endsWith("/me"))
  );
}

const sessionWatcher: Middleware = {
  onResponse({ request, response }) {
    if (response.status === 401 && !isExpected401(request)) {
      unauthenticatedListeners.forEach((listener) => listener());
    }
    return response;
  },
};

const API_TIMEOUT_MS = 15_000;

/**
 * Donne une borne à chaque appel réel, tout en propageant une éventuelle annulation initiée par
 * l'appelant. Le motif TimeoutError permet à `unwrap` de distinguer un serveur lent d'une panne
 * réseau générique.
 */
async function fetchWithTimeout(request: Request): Promise<Response> {
  const controller = new AbortController();
  const abortFromRequest = () => controller.abort(request.signal.reason);
  if (request.signal.aborted) abortFromRequest();
  else request.signal.addEventListener("abort", abortFromRequest, { once: true });
  const timeout = globalThis.setTimeout(
    () => controller.abort(new DOMException("API request timed out", "TimeoutError")),
    API_TIMEOUT_MS,
  );
  try {
    return await globalThis.fetch(new Request(request, { signal: controller.signal }));
  } finally {
    globalThis.clearTimeout(timeout);
    request.signal.removeEventListener("abort", abortFromRequest);
  }
}

export const client = createClient<paths>({
  // Même origine que le front par défaut (proxy /api de Vite, ou reverse proxy en production).
  baseUrl: import.meta.env.VITE_API_URL ?? globalThis.location?.origin ?? "",
  credentials: "include",
  // Résolu à chaque appel : les tests peuvent remplacer `fetch`.
  fetch: fetchWithTimeout,
});
client.use(csrf, sessionWatcher);

// ---------- Erreurs ----------

function asProblem(error: unknown, status: number): Problem {
  if (error && typeof error === "object" && "code" in error) return error as Problem;
  return { code: "internal_error", status, detail: "Le serveur est momentanément indisponible." };
}

/** Convertit une erreur de l'API en erreur du domaine (celles que les écrans savent afficher). */
export function toError(error: unknown, response: Response): Error {
  const problem = asProblem(error, response.status);
  if (problem.status === 404 || problem.code === "not_found") return new NotFoundError();
  if (problem.status === 401) return new UnauthenticatedError(problem.detail);
  if (problem.status === 422 && !problem.errors?.length && problem.detail)
    return new ValidationError(problem.detail);
  return new ApiProblemError(problem);
}

/** Déballe une réponse openapi-fetch : renvoie les données ou lève l'erreur traduite. */
export async function unwrap<T>(
  call: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  let result: { data?: T; error?: unknown; response: Response };
  try {
    result = await call;
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new ApiProblemError({
        code: "timeout",
        status: 0,
        detail: "Le serveur met trop de temps à répondre. Réessayez dans quelques instants.",
      });
    }
    throw new ApiProblemError({
      code: "network_error",
      status: 0,
      detail: "Impossible de joindre le serveur. Vérifiez votre connexion.",
    });
  }
  if (result.error !== undefined || !result.response.ok) throw toError(result.error, result.response);
  if (result.data === undefined && result.response.status !== 204) {
    throw new ApiProblemError({
      code: "unexpected_response",
      status: result.response.status,
      detail: "La réponse du serveur ne respecte pas le contrat attendu.",
    });
  }
  return result.data as T;
}
