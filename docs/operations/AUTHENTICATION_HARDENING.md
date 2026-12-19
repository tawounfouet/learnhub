# Durcissement de l'authentification - R006 à R008

## Garanties livrées

- Tout compte `admin` doit enrôler puis valider un TOTP avant que les dépendances d'autorisation acceptent son rôle.
- La session pré-MFA expire côté serveur après 10 minutes et n'ouvre que `GET /me`, la déconnexion et les routes MFA.
- Les secrets TOTP sont chiffrés par PostgreSQL `pgcrypto` avec `LH_MFA_ENCRYPTION_KEY`.
- Dix codes de secours sont remis une seule fois. Chaque code est stocké haché et consommé atomiquement à son premier usage.
- La liste de compte ne montre que les sessions actives. Une session peut être révoquée à distance et la révocation de la session courante déconnecte immédiatement.
- Le changement de mot de passe connecté conserve la session courante, révoque les autres et envoie une notification.
- L'inscription répond toujours `202 {"accepted": true}` et ne pose pas de cookie, que l'adresse soit nouvelle ou connue.
- Les environnements exposés utilisent `__Host-lh_session`. Le démarrage refuse un cookie non sécurisé ou un attribut `Domain`.
- `X-Forwarded-For` est ignoré sauf si le pair direct appartient à `LH_TRUSTED_PROXY_CIDRS`.

## Variables obligatoires

| Variable | Règle |
| --- | --- |
| `LH_MFA_ENCRYPTION_KEY` | Secret aléatoire de 32 caractères minimum, distinct des autres clés |
| `LH_TRUSTED_PROXY_CIDRS` | Réseaux des reverse proxies qui nettoient et reconstruisent `X-Forwarded-For` |
| `LH_COOKIE_SECURE` | `true` dans tout environnement exposé |
| `LH_COOKIE_DOMAIN` | Absent dans tout environnement exposé |

Pour les déploiements Ansible, Caddy ou Nginx communique avec l'API depuis la boucle locale. Les inventaires qualifient donc `127.0.0.0/8` et `::1/128`. Toute autre topologie doit être testée avec ses adresses réelles avant ouverture publique.

## Recette de qualification

1. Se connecter avec un administrateur sans MFA et vérifier que toute route `/admin/*` répond `403 mfa_enrollment_required`.
2. Enrôler une application TOTP, refuser un mauvais code, puis accepter le bon code.
3. Sauvegarder les codes de secours, se reconnecter avec l'un d'eux et vérifier que son rejeu est refusé.
4. Ouvrir deux navigateurs, révoquer le premier depuis le second et confirmer que le cookie volé ne donne plus accès.
5. Modifier le mot de passe, vérifier que la session courante reste active et que toutes les autres sont fermées.
6. Contrôler le nom `__Host-lh_session`, `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/` et l'absence de `Domain`.
7. Depuis la cible réelle, injecter un faux `X-Forwarded-For` directement puis via le proxy. Seul le proxy de confiance doit pouvoir définir l'IP client utilisée par les limites de débit.
8. Vérifier qu'un environnement exposé sans clés Stripe refuse la passerelle simulée et que `/api/v1/dev/checkout/*` répond 404.

## Rotation et incident

- Compromission d'un code de secours : valider un TOTP sur `POST /auth/mfa/recovery-codes`. Tous les anciens codes sont invalidés.
- Compromission d'une session : révoquer son identifiant ou toutes les autres sessions depuis les paramètres.
- Perte de l'application et de tous les codes : procédure de récupération hors ligne avec vérification humaine renforcée. Aucun contournement MFA automatique n'est fourni.
- Rotation de `LH_MFA_ENCRYPTION_KEY` : ne jamais remplacer la clé directement. Rechiffrer les secrets dans une migration contrôlée ou imposer un nouvel enrôlement.
