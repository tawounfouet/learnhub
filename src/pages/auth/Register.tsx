import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { client, unwrap } from "@/data/http/client";
import { AuthField, AuthLayout, FormError, PASSWORD_HINT } from "./AuthLayout";
import { CaptchaWidget, type CaptchaWidgetHandle } from "./CaptchaWidget";
import { applyApiError } from "./forms";

const schema = z.object({
  firstName: z.string().trim().min(1, "Indiquez votre prénom.").max(80, "80 caractères maximum."),
  lastName: z.string().trim().min(1, "Indiquez votre nom.").max(80, "80 caractères maximum."),
  email: z.string().trim().email("Adresse e-mail invalide."),
  password: z.string().min(12, "12 caractères minimum.").max(128, "128 caractères maximum."),
});
type Values = z.infer<typeof schema>;

function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Paris";
  } catch {
    return "Europe/Paris";
  }
}

export default function Register() {
  const navigate = useNavigate();
  const [formError, setFormError] = useState<string | null>(null);
  // Contrôle anti-robot : exigé par l'API en recette et en production (clé de site fournie par l'API).
  const captcha = useQuery({
    queryKey: ["auth", "captcha"],
    queryFn: () => unwrap(client.GET("/api/v1/auth/captcha")),
    staleTime: Infinity,
    retry: 1,
  });
  const sitekey = captcha.data?.sitekey ?? null;
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const captchaRef = useRef<CaptchaWidgetHandle>(null);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { firstName: "", lastName: "", email: "", password: "" },
  });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    if (sitekey && !captchaToken) {
      setFormError("Patientez quelques secondes : le contrôle anti-robot n'est pas encore terminé.");
      return;
    }
    try {
      await unwrap(
        client.POST("/api/v1/auth/register", {
          body: { ...values, timezone: browserTimezone(), captchaToken },
        }),
      );
      navigate("/login?registered=1", { replace: true });
    } catch (error) {
      // Le jeton a été consommé par la vérification : il faut refaire le contrôle.
      captchaRef.current?.reset();
      setFormError(applyApiError(error, setError, ["firstName", "lastName", "email", "password"]));
    }
  });

  return (
    <AuthLayout
      title="Créer un compte"
      description="Gratuit. Vous recevrez un e-mail pour confirmer votre adresse."
      footer={
        <>
          Déjà inscrit ?{" "}
          <Link to="/login" className="font-medium text-primary hover:underline">
            Se connecter
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <FormError message={formError} />
        <div className="grid gap-4 sm:grid-cols-2">
          <AuthField
            id="firstName"
            label="Prénom"
            autoComplete="given-name"
            error={errors.firstName?.message}
            {...register("firstName")}
          />
          <AuthField
            id="lastName"
            label="Nom"
            autoComplete="family-name"
            error={errors.lastName?.message}
            {...register("lastName")}
          />
        </div>
        <AuthField
          id="email"
          label="Adresse e-mail"
          type="email"
          autoComplete="email"
          error={errors.email?.message}
          {...register("email")}
        />
        <AuthField
          id="password"
          label="Mot de passe"
          type="password"
          autoComplete="new-password"
          hint={PASSWORD_HINT}
          error={errors.password?.message}
          {...register("password")}
        />
        {sitekey && captcha.data && (
          <CaptchaWidget
            ref={captchaRef}
            sitekey={sitekey}
            endpoint={captcha.data.endpoint}
            onToken={setCaptchaToken}
          />
        )}
        <Button type="submit" className="w-full" disabled={isSubmitting || captcha.isPending}>
          {isSubmitting && <Loader2 className="animate-spin" aria-hidden="true" />}
          Créer mon compte
        </Button>
      </form>
    </AuthLayout>
  );
}
