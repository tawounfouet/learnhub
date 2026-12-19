import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { client, unwrap } from "@/data/http/client";
import { errorMessage } from "@/lib/errors";
import { useLiveAuth } from "@/session/LiveSession";

export function SecuritySettings() {
  const { me, signOut } = useLiveAuth();
  const qc = useQueryClient();
  const sessions = useQuery({
    queryKey: ["me", "sessions"],
    queryFn: () => unwrap(client.GET("/api/v1/me/sessions")),
  });
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [busy, setBusy] = useState(false);

  const changePassword = async () => {
    setBusy(true);
    try {
      await unwrap(client.PUT("/api/v1/me/password", { body: { currentPassword, newPassword } }));
      setCurrentPassword("");
      setNewPassword("");
      await qc.invalidateQueries({ queryKey: ["me", "sessions"] });
      toast.success("Mot de passe modifié", { description: "Les autres sessions ont été fermées." });
    } catch (reason) {
      toast.error("Modification impossible", { description: errorMessage(reason) });
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    try {
      await unwrap(
        client.DELETE("/api/v1/me/sessions/{session_id}", { params: { path: { session_id: id } } }),
      );
      await qc.invalidateQueries({ queryKey: ["me", "sessions"] });
      toast.success("Session révoquée");
    } catch (reason) {
      toast.error("Révocation impossible", { description: errorMessage(reason) });
    }
  };

  const revokeOthers = async () => {
    try {
      await unwrap(client.DELETE("/api/v1/me/sessions"));
      await qc.invalidateQueries({ queryKey: ["me", "sessions"] });
      toast.success("Autres sessions révoquées");
    } catch (reason) {
      toast.error("Révocation impossible", { description: errorMessage(reason) });
    }
  };

  return (
    <div className="space-y-7">
      {me?.role === "admin" && (
        <div className="rounded-lg bg-accent p-4 text-sm">
          Authentification multifacteur administrateur :{" "}
          <strong>{me.mfaEnabled ? "active" : "requise"}</strong>
        </div>
      )}

      <div>
        <h3 className="font-medium">Modifier le mot de passe</h3>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="current-password">Mot de passe actuel</Label>
            <Input
              id="current-password"
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="new-password">Nouveau mot de passe</Label>
            <Input
              id="new-password"
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
            />
          </div>
        </div>
        <Button
          className="mt-3"
          onClick={() => void changePassword()}
          disabled={busy || newPassword.length < 12}
        >
          Enregistrer le mot de passe
        </Button>
      </div>

      <div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-medium">Appareils connectés</h3>
          <Button variant="outline" size="sm" onClick={() => void revokeOthers()}>
            Fermer les autres sessions
          </Button>
        </div>
        {sessions.isPending && (
          <p className="mt-3 text-sm text-muted-foreground">Chargement des sessions...</p>
        )}
        {sessions.isError && <p className="mt-3 text-sm text-destructive-strong">Sessions indisponibles.</p>}
        <ul className="mt-3 space-y-2">
          {sessions.data?.map((session) => (
            <li
              key={session.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3"
            >
              <div className="min-w-0 text-sm">
                <p className="truncate font-medium">{session.userAgent || "Appareil non identifié"}</p>
                <p className="text-muted-foreground">
                  {session.ip || "IP inconnue"} - activité{" "}
                  {new Date(session.lastSeenAt).toLocaleString("fr-FR")}
                </p>
              </div>
              {session.current ? (
                <Button variant="outline" size="sm" onClick={() => void signOut()}>
                  Se déconnecter
                </Button>
              ) : (
                <Button variant="outline" size="sm" onClick={() => void revoke(session.id)}>
                  Révoquer
                </Button>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
