import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { client, unwrap } from "@/data/http/client";
import { safeNext, useLiveAuth } from "@/session/LiveSession";
import { AuthField, AuthLayout, FormError } from "./AuthLayout";
import { applyApiError } from "./forms";

const schema = z.object({
  email: z.string().trim().email("Adresse e-mail invalide."),
  password: z.string().min(1, "Indiquez votre mot de passe."),
  rememberMe: z.boolean(),
});
type Values = z.infer<typeof schema>;

export default function Login() {
  const { signedIn } = useLiveAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [formError, setFormError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    setValue,
    watch,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { email: "", password: "", rememberMe: false },
  });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      const me = await unwrap(client.POST("/api/v1/auth/login", { body: values }));
      signedIn(me);
      const next = safeNext(params.get("next"));
      if (me.mfaRequired || me.mfaEnrollmentRequired) {
        navigate(`/mfa?next=${encodeURIComponent(next)}`, { replace: true });
        return;
      }
      // Back-office technique (servi par l'API, hors application) : chargement complet de la page.
      if (next.startsWith("/api/internal/")) window.location.assign(next);
      else navigate(next, { replace: true });
    } catch (error) {
      setFormError(applyApiError(error, setError, ["email", "password"]));
    }
  });

  return (
    <AuthLayout
      title="Connexion"
      description="Retrouvez vos cours et votre progression."
      footer={
        <>
          Pas encore de compte ?{" "}
          <Link to="/register" className="font-medium text-primary hover:underline">
            Créer un compte
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        {params.get("registered") === "1" && (
          <p className="rounded-lg bg-accent p-3 text-sm text-foreground">
            Si cette adresse peut être inscrite, un e-mail de confirmation vient d'être envoyé. Vous pouvez
            maintenant vous connecter.
          </p>
        )}
        <FormError message={formError} />
        <AuthField
          id="email"
          label="Adresse e-mail"
          type="email"
          autoComplete="email"
          error={errors.email?.message}
          {...register("email")}
        />
        <div>
          <AuthField
            id="password"
            label="Mot de passe"
            type="password"
            autoComplete="current-password"
            error={errors.password?.message}
            {...register("password")}
          />
          <Link to="/forgot-password" className="mt-1.5 inline-block text-sm text-primary hover:underline">
            Mot de passe oublié ?
          </Link>
        </div>
        <div className="flex items-center gap-2">
          <Checkbox
            id="rememberMe"
            checked={watch("rememberMe")}
            onCheckedChange={(checked) => setValue("rememberMe", checked === true)}
          />
          <Label htmlFor="rememberMe" className="font-normal">
            Rester connecté 30 jours
          </Label>
        </div>
        <Button type="submit" className="w-full" disabled={isSubmitting}>
          {isSubmitting && <Loader2 className="animate-spin" aria-hidden="true" />}
          Se connecter
        </Button>
      </form>
    </AuthLayout>
  );
}
