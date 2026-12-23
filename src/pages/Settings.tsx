import { useState } from "react";
import { Link } from "react-router";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import { Bell, Database, Globe, Palette, ShieldAlert, ShieldCheck, User } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PageHeader } from "@/components/common/PageHeader";
import { QueryState } from "@/components/common/QueryState";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ResetDemoDialog, resetDemoAndReload } from "@/components/layout/ResetDemoDialog";
import { DeleteAccountDialog } from "@/components/layout/DeleteAccountDialog";
import { client, unwrap } from "@/data/http/client";
import { isLiveApi } from "@/lib/runtime";
import { useCurrentUser, useUpdatePreferences } from "@/hooks/queries";
import type { NotificationPreferences, User as UserT } from "@/domain/types";
import { errorMessage } from "@/lib/errors";
import { SecuritySettings } from "@/components/settings/SecuritySettings";

const SECTIONS = [
  { id: "compte", label: "Compte", icon: User },
  ...(isLiveApi ? [{ id: "securite", label: "Sécurité", icon: ShieldCheck }] : []),
  { id: "notifications", label: "Notifications", icon: Bell },
  { id: "apparence", label: "Apparence", icon: Palette },
  { id: "langue", label: "Langue et région", icon: Globe },
  // Avec l'API réelle, il n'y a pas de données de démonstration à réinitialiser.
  ...(isLiveApi ? [] : [{ id: "donnees", label: "Données de démonstration", icon: Database }]),
  { id: "danger", label: "Zone de danger", icon: ShieldAlert },
];

const PREFS: { key: keyof NotificationPreferences; title: string; description: string }[] = [
  {
    key: "courseUpdates",
    title: "Mises à jour des cours",
    description: "Nouveaux contenus dans les cours que vous suivez.",
  },
  {
    key: "learningReminders",
    title: "Rappels d'apprentissage",
    description: "Un rappel quotidien pour garder votre série.",
  },
  {
    key: "mentoring",
    title: "Accompagnement",
    description: "Propositions d'accompagnement, devoirs et corrections.",
  },
  { key: "promotions", title: "Offres et promotions", description: "Réductions sur les cours payants." },
  {
    key: "newsletter",
    title: "Lettre d'information",
    description: "Actualités et articles de la plateforme, une fois par mois.",
  },
];

function Section({
  id,
  title,
  icon: Icon,
  children,
  tone,
}: {
  id: string;
  title: string;
  icon: typeof User;
  children: React.ReactNode;
  tone?: "danger";
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className={
        tone === "danger"
          ? "card-flat scroll-mt-24 border-destructive/40 p-5 sm:p-6"
          : "card-flat scroll-mt-24 p-5 sm:p-6"
      }
    >
      <h2
        id={`${id}-title`}
        className={
          tone === "danger"
            ? "mb-4 flex items-center gap-2 font-semibold text-destructive-strong"
            : "mb-4 flex items-center gap-2 font-semibold text-foreground"
        }
      >
        <Icon className="h-5 w-5" aria-hidden="true" />
        {title}
      </h2>
      {children}
    </section>
  );
}

function NotificationSettings({ user }: { user: UserT }) {
  const update = useUpdatePreferences();
  const prefs = user.preferences;
  const toggle = (key: keyof NotificationPreferences, value: boolean) =>
    update.mutate(
      { ...prefs, [key]: value },
      {
        onSuccess: () => toast.success("Préférence enregistrée"),
        onError: (e) => toast.error("Enregistrement impossible", { description: errorMessage(e) }),
      },
    );
  return (
    <ul className="space-y-3">
      {PREFS.map((p) => (
        <li key={p.key} className="flex items-center justify-between gap-4 rounded-lg bg-secondary/50 p-4">
          <div>
            <Label htmlFor={`pref-${p.key}`} className="font-medium">
              {p.title}
            </Label>
            <p id={`pref-${p.key}-desc`} className="text-sm text-muted-foreground">
              {p.description}
            </p>
          </div>
          <Switch
            id={`pref-${p.key}`}
            aria-describedby={`pref-${p.key}-desc`}
            checked={prefs[p.key]}
            disabled={update.isPending}
            onCheckedChange={(v) => toggle(p.key, v)}
          />
        </li>
      ))}
    </ul>
  );
}

/** Droit d'accès (RGPD) : l'export de l'API, enregistré comme fichier JSON. */
async function downloadMyData() {
  try {
    const data = await unwrap(client.GET("/api/v1/me/export"));
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `learnhub-mes-donnees-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  } catch (e) {
    toast.error("Téléchargement impossible", { description: errorMessage(e) });
  }
}

export default function Settings() {
  const user = useCurrentUser();
  const { theme, setTheme } = useTheme();
  const [resetOpen, setResetOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [simulateErrors, setSimulateErrors] = useState(() => {
    try {
      return sessionStorage.getItem("learnhub-demo:simulate-errors") === "1";
    } catch {
      return false;
    }
  });

  const toggleErrors = (value: boolean) => {
    setSimulateErrors(value);
    try {
      if (value) sessionStorage.setItem("learnhub-demo:simulate-errors", "1");
      else sessionStorage.removeItem("learnhub-demo:simulate-errors");
    } catch {
      // ignoré
    }
    toast.info(value ? "Erreurs simulées activées pour cet onglet" : "Erreurs simulées désactivées");
  };

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader
        title="Paramètres"
        description={
          isLiveApi
            ? "Gérez votre compte et vos préférences."
            : "Gérez vos préférences et les options de la démo."
        }
      />

      <nav aria-label="Sections des paramètres" className="mb-6">
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {SECTIONS.map((s) => (
            <li key={s.id}>
              <a
                href={`#${s.id}`}
                className="flex items-center gap-2 rounded-lg border border-border bg-card p-3 text-sm font-medium text-foreground hover:border-primary/50 hover:text-primary focus-ring"
              >
                <s.icon className="h-4 w-4 text-primary" aria-hidden="true" />
                {s.label}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <div className="space-y-6">
        <Section id="compte" title="Compte" icon={User}>
          <p className="text-sm text-muted-foreground">
            Votre nom, votre photo et vos centres d'intérêt se modifient depuis votre profil.
          </p>
          <Button asChild variant="outline" className="mt-4">
            <Link to="/profile">Modifier mon profil</Link>
          </Button>
        </Section>

        {isLiveApi && (
          <Section id="securite" title="Sécurité" icon={ShieldCheck}>
            <SecuritySettings />
          </Section>
        )}

        <Section id="notifications" title="Notifications" icon={Bell}>
          <QueryState query={user}>{(u) => <NotificationSettings user={u} />}</QueryState>
        </Section>

        <Section id="apparence" title="Apparence" icon={Palette}>
          <RadioGroup
            value={theme ?? "system"}
            onValueChange={setTheme}
            aria-label="Thème de l'interface"
            className="grid gap-3 sm:grid-cols-3"
          >
            {[
              ["light", "Clair"],
              ["dark", "Sombre"],
              ["system", "Système"],
            ].map(([value, label]) => (
              <Label
                key={value}
                htmlFor={`theme-${value}`}
                className="flex cursor-pointer items-center gap-3 rounded-lg border border-border p-4 font-normal has-[:checked]:border-primary has-[:checked]:bg-accent/50"
              >
                <RadioGroupItem id={`theme-${value}`} value={value} />
                {label}
              </Label>
            ))}
          </RadioGroup>
          <p className="mt-3 text-sm text-muted-foreground">
            « Système » suit le réglage clair ou sombre de votre appareil.
          </p>
        </Section>

        <Section id="langue" title="Langue et région" icon={Globe}>
          <Label htmlFor="language">Langue de l'interface</Label>
          <Select value="fr" disabled>
            <SelectTrigger id="language" className="mt-1.5 w-full sm:w-64" aria-describedby="language-hint">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="fr">Français</SelectItem>
            </SelectContent>
          </Select>
          <p id="language-hint" className="mt-2 text-sm text-muted-foreground">
            D'autres langues seront disponibles dans la version complète.
          </p>
        </Section>

        {isLiveApi && (
          <Section id="mes-donnees" title="Mes données" icon={Database}>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm text-muted-foreground">
                Téléchargez une copie de vos données{"\u00a0"}: profil, préférences, inscriptions,
                progression, certificats, avis, commentaires, accompagnements et notifications (fichier JSON).
              </p>
              <Button variant="outline" onClick={() => void downloadMyData()}>
                Télécharger mes données
              </Button>
            </div>
          </Section>
        )}

        {!isLiveApi && (
          <Section id="donnees" title="Données de démonstration" icon={Database}>
            <div className="flex items-center justify-between gap-4 rounded-lg bg-secondary/50 p-4">
              <div>
                <Label htmlFor="simulate-errors" className="font-medium">
                  Simuler des erreurs réseau
                </Label>
                <p id="simulate-errors-desc" className="text-sm text-muted-foreground">
                  Une requête sur deux échoue, pour tester les écrans d'erreur. Limité à cet onglet.
                </p>
              </div>
              <Switch
                id="simulate-errors"
                aria-describedby="simulate-errors-desc"
                checked={simulateErrors}
                onCheckedChange={toggleErrors}
              />
            </div>
            <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm text-muted-foreground">
                Remet tous les cours, inscriptions et comptes dans leur état initial.
              </p>
              <Button variant="outline" onClick={() => setResetOpen(true)}>
                Réinitialiser la démo
              </Button>
            </div>
          </Section>
        )}

        <Section id="danger" title="Zone de danger" icon={ShieldAlert} tone="danger">
          <p className="mb-4 text-sm text-muted-foreground">
            {isLiveApi
              ? "Vos informations personnelles seront effacées. Les paiements restent conservés 10 ans, comme la loi l'exige."
              : "Dans la démo, supprimer le compte efface vos données locales et vous ramène au début."}
          </p>
          <Button variant="destructive" onClick={() => setDeleteOpen(true)}>
            Supprimer mon compte
          </Button>
        </Section>
      </div>

      {isLiveApi ? (
        <DeleteAccountDialog open={deleteOpen} onOpenChange={setDeleteOpen} />
      ) : (
        <>
          <ResetDemoDialog open={resetOpen} onOpenChange={setResetOpen} />
          <ConfirmDialog
            open={deleteOpen}
            onOpenChange={setDeleteOpen}
            title="Supprimer votre compte ?"
            description="Cette action est irréversible. Dans la démo, toutes les données enregistrées dans ce navigateur seront effacées."
            confirmLabel="Supprimer définitivement"
            destructive
            onConfirm={resetDemoAndReload}
          />
        </>
      )}
    </div>
  );
}
