# LearnHub - Infrastructure (IaC)

Toute l'infrastructure est décrite dans ce dossier. Spécifications : [`docs/INFRA.md`](../docs/INFRA.md) ; plan : [`docs/INFRA_PLAN.md`](../docs/INFRA_PLAN.md) ; raisons des choix : [ADR](../docs/adr/README.md).

| Outil | Rôle |
| --- | --- |
| **Terraform** (`terraform/`, compatible OpenTofu ≥ 1.10) | Crée les ressources. Un module de calcul par fournisseur, au **contrat commun** (mêmes entrées, même inventaire Ansible) ; une couche commune Cloudflare (`edge` : DNS, R2, et Neon pour la recette). |
| **Ansible** (`ansible/`) | Configure les VM (durcissement, Docker, PostgreSQL, pgBackRest) et déploie chaque version (API, front, migrations, retour arrière automatique). Aucun rôle ne mentionne un fournisseur. |
| **GitHub Actions** (`.github/workflows/infra.yml`, `deploy.yml`) | Contrôles et tests de contrat ; `plan` / `apply` / `destroy` à la demande ; déploiement de la recette à chaque fusion sur `main` (une fois la variable de dépôt `STAGING_PROVISIONED=true` définie ; avant, le workflow signale « recette non provisionnée » sans rien déployer) et de la production sur étiquette `v*`. |

Fournisseurs de calcul : **Hetzner** (`fsn1`), **Azure** (`francecentral`), **AWS** (`eu-west-3`), **GCP** (`europe-west9`) et **DigitalOcean** (`fra1`), tous au même contrat. Hetzner est le fournisseur actif (D1), Azure le secours ; AWS, GCP et DigitalOcean sont prêts à l'emploi.

## Environnements

| | Recette (`staging`) | Production (`production`) | Répétition (`rehearsal`) |
| --- | --- | --- | --- |
| Adresse | `recette.<domaine>` | `app.<domaine>` | `repetition.<domaine>` |
| VM applicative | `small` : Caddy et API | `small` | `small` |
| Base | Neon (racine `edge`) | VM PostgreSQL `medium`, disque de 40 Go | Comme la production |
| Sauvegardes | Historique Neon (6 h) | pgBackRest chiffré vers R2 | pgBackRest chiffré vers R2 |
| Durée de vie | Permanent | Permanent | Le temps d'une répétition de bascule, puis `destroy` |

Tailles abstraites (traduites par chaque module) : `small` = 2 vCPU, 4 Go ; `medium` = 4 vCPU, 8 Go. Hetzner : CX23 et CX33 ; Azure : Standard_B2als_v2 et Standard_B4als_v2 ; AWS : t3a.medium et c6a.xlarge ; GCP : e2-medium et e2-custom-4-8192 ; DigitalOcean : s-2vcpu-4gb et s-4vcpu-8gb.

## Arborescence

```text
infra/
├── Makefile                          raccourcis (make help)
├── terraform/
│   ├── backend.hcl.example           état Terraform dans R2, partagé par toutes les racines
│   ├── modules/
│   │   ├── compute-hetzner/          contrat commun ; tests/contract.tftest.hcl
│   │   ├── compute-azure/            idem
│   │   ├── compute-aws/              idem
│   │   ├── compute-gcp/              idem
│   │   ├── compute-digitalocean/     idem
│   │   ├── inventory/                inventaire Ansible du contrat (utilisé par chaque module de calcul)
│   │   └── edge/                     DNS Cloudflare, compartiments R2 ; tests/
│   ├── stacks/<env>/<racine>/        racines : staging, production, rehearsal × hetzner, azure, aws, gcp, digitalocean, edge
│   ├── stacks/smoke/hetzner/         VM temporaires du workflow Variantes
│   ├── stacks/preview/vercel/        projets Vercel et Neon des aperçus de pull request
│   └── tests/check_contract.py       entrées et sorties identiques pour tous les modules de calcul
└── ansible/
    ├── playbooks/
    │   ├── bootstrap.yml             premier passage, avec l'utilisateur initial du fournisseur
    │   ├── site.yml                  configuration complète (idempotente)
    │   ├── deploy.yml                déploiement d'une version
    │   └── migrate.yml               bascule entre fournisseurs
    ├── roles/{common,docker,postgres,app}/
    ├── tests/render.yml              rendu des gabarits du rôle app, pour chaque variante
    └── inventories/<env>/
        ├── hosts.<fournisseur>.yml   VM (généré par Terraform)
        ├── group_vars/all/edge.yml   domaine, compartiments, fournisseur actif (généré par Terraform)
        ├── group_vars/all/main.yml   réglages de l'environnement
        ├── group_vars/all/vault.yml  secrets, chiffrés (ansible-vault)
        └── vault.example.yml         modèle du coffre
```

Chaque racine a son propre état (`<env>/<racine>/terraform.tfstate` dans R2). La racine `edge` lit les adresses de la racine du fournisseur désigné par `active_provider` et y fait pointer le domaine : **appliquer d'abord le fournisseur, puis `edge`**.

## Première mise en place

### 1. Comptes et jetons

| Service | Ce qu'il faut créer |
| --- | --- |
| Hetzner Cloud | Un projet par environnement (conseillé) et un jeton API en lecture-écriture dans chacun. |
| Cloudflare | Le domaine dans une zone Cloudflare. Un jeton API avec les droits *Zone › DNS › Edit* (sur la zone) et *Account › Workers R2 Storage › Edit*. |
| Cloudflare R2 | Le compartiment d'état `learnhub-tfstate`, créé à la main en juridiction UE, et un jeton R2 *Object Read & Write* limité à ce compartiment (identifiant et secret S3). |
| Neon | Une clé API (recette uniquement). |
| Azure | Un abonnement, et une identité pour Terraform (voir ci-dessous). |
| AWS (facultatif) | Un compte, et un rôle IAM assumable par GitHub (OIDC : fournisseur d'identité `token.actions.githubusercontent.com`, condition sur `repo:tawounfouet/learnhub:environment:<env>`). En local : un profil (`AWS_PROFILE`). |
| GCP (facultatif) | Un projet par environnement, un compte de service et un fournisseur Workload Identity Federation pour GitHub (OIDC). En local : `gcloud auth application-default login`. |
| DigitalOcean (facultatif) | Un jeton API personnel en lecture-écriture. |
| SSH | Une paire de clés dédiée au déploiement : `ssh-keygen -t ed25519 -f learnhub-deploy -C deploy@learnhub`. |

#### Identité Azure pour Terraform

En CI, Terraform se connecte à Azure par **OIDC** (identité fédérée GitHub) : aucun secret n'est stocké. Une seule fois, avec `az` :

```bash
az ad app create --display-name learnhub-terraform            # noter appId
az ad sp create --id <appId>
# Une identité fédérée par environnement GitHub (staging, production, rehearsal) :
az ad app federated-credential create --id <appId> --parameters '{
  "name": "github-staging",
  "issuer": "https://token.actions.githubusercontent.com",
  "subject": "repo:tawounfouet/learnhub:environment:staging",
  "audiences": ["api://AzureADTokenExchange"]
}'
az role assignment create --assignee <appId> --role Contributor --scope /subscriptions/<abonnement>
```

`protect = true` (production) pose un verrou *CanNotDelete* sur le groupe de ressources : il faut en plus le droit `Microsoft.Authorization/locks/*` (rôle personnalisé, ou *Owner* sur un abonnement dédié). En local : `az login`, puis `export ARM_SUBSCRIPTION_ID=<abonnement>`.

### 2. Créer les ressources (Terraform)

```bash
cd infra
cp terraform/backend.hcl.example terraform/backend.hcl              # puis renseigner (dont les clés R2 de l'état)
cp terraform/stacks/staging/hetzner/terraform.tfvars.example terraform/stacks/staging/hetzner/terraform.tfvars
cp terraform/stacks/staging/edge/terraform.tfvars.example terraform/stacks/staging/edge/terraform.tfvars
export HCLOUD_TOKEN=… CLOUDFLARE_API_TOKEN=… NEON_API_KEY=…
# Clés R2 de l'état : dans backend.hcl et dans terraform.tfvars de la racine edge
# (state_access_key, state_secret_key), jamais dans AWS_* (réservé à la racine aws).

make init ENV=staging ROOT=hetzner && make plan ENV=staging ROOT=hetzner && make apply ENV=staging ROOT=hetzner
make init ENV=staging ROOT=edge && make plan ENV=staging ROOT=edge && make apply ENV=staging ROOT=edge
make inventory ENV=staging PROVIDER=hetzner                          # hosts.hetzner.yml et edge.yml, à committer
```

Les fichiers `terraform.tfvars` et `backend.hcl` sont ignorés par Git ; les variables `TF_VAR_<nom>` fonctionnent aussi. Avec Terraform plutôt qu'OpenTofu : ajouter `TF=terraform`.

### 3. Secrets de l'application (coffre Ansible)

```bash
make galaxy
cd ansible && ansible-vault create inventories/staging/group_vars/all/vault.yml   # clés : vault.example.yml
```

Le coffre est committé **chiffré** ; la CI refuse un coffre en clair. Pour la recette, la chaîne de connexion vient de `tofu -chdir=terraform/stacks/staging/edge output -raw database_url`.

En recette, en répétition et en production, l'API refuse de démarrer sans clés Friendly Captcha (`vault_captcha_api_key`, `vault_captcha_sitekey` ; le domaine du site doit être déclaré dans l'application Friendly Captcha, et `app_captcha_endpoint: eu` choisit le point d'accès européen) et sans clé de chiffrement de la file des e-mails (`vault_outbox_encryption_key`, au moins 32 caractères, distincte de `vault_secret_key`). Elle exige aussi le stockage des médias : compartiment R2 `media` et règle CORS créés par Terraform (couche edge, envois directs depuis le site), jeton R2 « Object Read & Write » limité à ce compartiment dans `vault_r2_media_access_key_id` et `vault_r2_media_secret_access_key`. Les aperçus Vercel s'en passent : les dépôts y répondent `storage_unavailable`. Enfin, les paiements : clé secrète Stripe (`vault_stripe_secret_key`, une clé de test en recette ; une clé de production y est refusée au démarrage) et secret de signature du webhook (`vault_stripe_webhook_secret`). Le point de terminaison `https://<domaine>/api/v1/webhooks/stripe` se déclare dans le tableau de bord Stripe, avec les événements `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired` et `charge.refunded` ; Stripe Tax doit y être activé (adresse d'origine et enregistrements de TVA).

En production et en répétition, il faut aussi un jeton R2 *Object Read & Write* limité au compartiment `learnhub-<env>-backups` (pour pgBackRest) et une phrase de chiffrement des sauvegardes, **à conserver hors des serveurs** : sans elle, aucune restauration n'est possible.

### 4. Configurer les VM (Ansible)

```bash
export ANSIBLE_VAULT_PASSWORD_FILE=~/.learnhub-vault-staging
make bootstrap ENV=staging PROVIDER=hetzner   # une fois : utilisateur deploy, SSH réservé à deploy
make site ENV=staging PROVIDER=hetzner        # système, Docker, PostgreSQL, application
```

`bootstrap` se connecte avec l'utilisateur initial du fournisseur (`bootstrap_user` dans l'inventaire : `root` chez Hetzner et DigitalOcean, `ubuntu` chez AWS, `lhadmin` chez Azure et GCP), reprend sa clé pour l'utilisateur `deploy` et ferme SSH aux autres comptes. Le passage suivant de `site` verrouille l'utilisateur initial s'il n'est pas `root`.

### 5. Activer le déploiement continu

Dans GitHub, *Settings › Environments*, créer `staging`, `production` (relecteurs obligatoires) et `rehearsal` :

| Type | Nom | Valeur |
| --- | --- | --- |
| Secret | `DEPLOY_SSH_KEY` | Clé privée de déploiement |
| Secret | `ANSIBLE_VAULT_PASSWORD` | Mot de passe du coffre de l'environnement |
| Secret | `HCLOUD_TOKEN`, `CLOUDFLARE_API_TOKEN`, `NEON_API_KEY` (recette) | Jetons des fournisseurs (workflow *Infra*) |
| Variable | `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` | Identité Azure (OIDC, pas de secret) |
| Variable | `AWS_ROLE_ARN` | Rôle IAM assumé par OIDC (racine `aws`) |
| Variable | `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_SERVICE_ACCOUNT`, `GCP_PROJECT_ID` | Identité GCP (OIDC) et projet (racine `gcp`) |
| Secret | `DIGITALOCEAN_TOKEN` | Jeton DigitalOcean (racine `digitalocean`) |
| Secret | `TF_STATE_ACCESS_KEY_ID`, `TF_STATE_SECRET_ACCESS_KEY` | Jeton R2 du compartiment d'état |
| Variable | `DOMAIN`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ZONE_ID`, `DEPLOY_SSH_PUBLIC_KEY` | Valeurs des `terraform.tfvars` |
| Variable | `ACTIVE_PROVIDER` | Fournisseur actif (`hetzner` par défaut) ; même valeur que `active_provider` de la racine `edge` |
| Variable | `SSH_ALLOWED_CIDRS` (facultatif) | Ex. `["203.0.113.10/32"]` |
| Variable | `ACME_EMAIL` (`rehearsal`) | Adresse Let's Encrypt du workflow *Variantes* |

Si le paquet GHCR de l'image est privé, ajouter au coffre `vault_registry_username` et `vault_registry_token` (jeton `read:packages`).

## Déployer

- **Recette** : automatique après chaque CI verte sur `main`.
- **Production** : `git tag v1.0.0 && git push origin v1.0.0`, puis approbation dans GitHub.
- **À la main** : workflow *Déploiement* (bouton *Run workflow*), ou `make deploy ENV=staging PROVIDER=hetzner VERSION=<sha> FRONT=front.tar.gz`.

Une version est l'image `ghcr.io/tawounfouet/learnhub-api:<sha>` et l'archive du front construite avec `npm run build:release` (mode API réelle imposé), qui contient `version.json`. Le workflow refuse un commit absent de `main` ou sans CI verte, et échoue si l'environnement n'est pas provisionné. Le playbook télécharge l'image, applique les migrations (`alembic upgrade head`), redémarre l'API et le worker de la file des e-mails, publie le front, puis contrôle `https://<domaine>/api/v1/health`, la page d'accueil et le SHA servi par `version.json`. En cas d'échec, l'image et le front précédents sont remis en service. Les migrations ne sont pas annulées : chaque migration doit rester compatible avec la version précédente du code.

## Modifier l'infrastructure

Workflow *Infra* (bouton *Run workflow*) : environnement, racine (`hetzner`, `azure`, `aws`, `gcp`, `digitalocean` ou `edge`), action (`plan`, `apply`, ou `destroy` pour `rehearsal` uniquement). Après un `apply`, si un fichier généré change (nouvelle adresse), lancer `make inventory` et le committer.

Tests locaux, sans identifiants (fournisseurs simulés) : `make test` ; lint et syntaxe : `make check`.

## Mode maintenance

```bash
cd ansible && ansible-playbook -i inventories/<env>/hosts.<fournisseur>.yml playbooks/site.yml -e app_maintenance=true
```

Le proxy (Caddy ou Nginx) sert alors une page 503 pour tout le site, sauf `/api/v1/health`. Relancer avec `-e app_maintenance=false` pour revenir à la normale. Il sert pendant une bascule de fournisseur (`docs/INFRA.md`, section 8).

## Back-office technique

Le back-office en lecture seule (`docs/BACKOFFICE.md`) est désactivé par défaut. Pour l'ouvrir dans un environnement, dans ses `group_vars` :

```yaml
app_backoffice_enabled: true
app_backoffice_allowed_cidrs:
  - 203.0.113.7/32 # adresse fixe de l'administrateur
```

Le proxy (Caddy ou Nginx) répond 404 sur `/api/internal/*` à toute autre adresse, même avec une session admin ; liste vide : injoignable. L'API, elle, n'ouvre le back-office qu'aux comptes admin (session de l'application) et jamais dans les aperçus Vercel. Adresse : `https://<domaine>/api/internal/db/`.

## Variantes d'exécution (facultatives)

Par défaut, l'API tourne dans Docker Compose derrière Caddy. Deux réglages, dans `group_vars/all/main.yml` de l'environnement, changent le moteur et le proxy ([ADR 0009](../docs/adr/0009-deploiement-systemd-sans-docker-en-option.md), [ADR 0010](../docs/adr/0010-nginx-en-option-traefik-ecarte.md)) :

| `app_runtime` | `app_proxy` | Fonctionnement |
| --- | --- | --- |
| `docker` (défaut) | `caddy` (défaut) | API et Caddy dans Docker Compose |
| `docker` | `nginx` | API dans Docker (publiée sur `127.0.0.1:8000`), Nginx installé sur la VM |
| `systemd` | `caddy` | API en service systemd (`learnhub-api`), Caddy installé sur la VM ; pas de Docker |
| `systemd` | `nginx` | API en service systemd, Nginx installé sur la VM ; pas de Docker |

- **systemd** : chaque version est un dossier `/srv/learnhub/releases/<sha>` (code de `backend/`, environnement Python créé par `uv sync --frozen`) ; le lien `current` désigne la version en service. Le workflow *Déploiement* fournit l'archive du code (`git archive`) ; à la main : `-e app_backend_archive=<chemin>`.
- **Nginx** : paquets de nginx.org (branche *mainline*) et module ACME officiel pour les certificats Let's Encrypt ; mêmes en-têtes, même repli SPA, même cache et même page de maintenance que le Caddyfile.
- **Changer de variante** : modifier les deux réglages puis `make site` ; le rôle arrête l'ancien moteur ou l'ancien proxy. Le déploiement suivant remet la version en service avec le nouveau moteur.
- **Worker** (`python -m app.scripts.worker`) : file des e-mails et tâches planifiées de procrastinate (rappels d'apprentissage, nettoyage nocturne). Service `outbox-worker` de Compose en mode docker, service `learnhub-worker` en mode systemd ; arrêté et relancé avec l'API par `migrate.yml`. Un seul worker suffit ; en lancer deux ne double pas les tâches planifiées (verrous de procrastinate).
- **Fichier `VERSION`** : `/srv/learnhub/VERSION` contient la version en service, quelle que soit la variante (lu par `deploy.yml` pour le retour arrière et par `migrate.yml`).

Contrôles : la CI rend les gabarits de chaque variante (`tests/render.yml`) et valide les Caddyfile et fichiers Compose obtenus. Chaque lundi, le workflow *Variantes* crée chez Hetzner une paire de VM par variante facultative, enchaîne `bootstrap`, `site`, mode maintenance et second déploiement, contrôle HTTPS, en-têtes et redirection, puis détruit tout. Il utilise l'environnement GitHub `rehearsal` (`HCLOUD_TOKEN`, jeton R2 de l'état, `CLOUDFLARE_ACCOUNT_ID`) et une variable `ACME_EMAIL` ; le domaine est `<ip>.sslip.io` et les secrets de l'application sont tirés au hasard. Une VM restée après un échec de runner se détruit avec `tofu destroy` dans `stacks/smoke/hetzner`, initialisée avec `-backend-config=key=smoke/<variante>/hetzner/terraform.tfstate`.

## Aperçus de pull request (Vercel)

Chaque PR du dépôt (hors forks) reçoit un aperçu : front et API dans un même déploiement Vercel, base sur une branche Neon `preview/pr-<n>` ([INFRA.md, 3.2](../docs/INFRA.md)). Le workflow *Aperçu* applique les migrations et les données de démonstration, déploie, commente la PR avec l'adresse, puis supprime branche et déploiements à la fermeture.

Mise en place, une fois :

1. Équipe Vercel (offre Pro) et jeton ; clé API Neon ; clé Resend d'envoi.
2. Environnement GitHub `preview` : secrets `VERCEL_TOKEN`, `NEON_API_KEY`, `PREVIEW_RESEND_API_KEY`, `PREVIEW_SEED_PASSWORD` ; variables `VERCEL_ORG_ID` (identifiant de l'équipe), `PREVIEW_MAIL_FROM`, `PREVIEW_MAIL_REDIRECT_TO` (boîte de test), plus les clés R2 de l'état comme les autres environnements.
3. Workflow *Infra* : environnement `preview`, racine `vercel`, action `apply`. Reporter ensuite `tofu output` dans l'environnement `preview` : `VERCEL_PROJECT_ID`, `NEON_PREVIEW_PROJECT_ID` (variables) et `VERCEL_AUTOMATION_BYPASS_SECRET` (secret, `tofu output -raw automation_bypass_secret`).
4. Variable de **dépôt** `PREVIEW_ENABLED=true` : sans elle, le workflow ne fait rien.

Dans un aperçu : `LH_ENVIRONMENT=preview` (traité comme la recette, sauf le CAPTCHA, exigé seulement en recette et en production : les aperçus sont réservés à l'équipe), aucune connexion gardée entre deux requêtes (`LH_DATABASE_POOL=null`, pooler de Neon), e-mails redirigés vers la boîte de test (`LH_MAIL_REDIRECT_TO`), file des e-mails vidée avant la réponse faute de worker permanent (`LH_TASKS_MODE=inline` ; un envoi en échec n'est pas retenté), origines et liens déduits de l'adresse Vercel. Accès réservé à l'équipe Vercel.

## Sauvegardes (production, répétition)

Dépôt pgBackRest : `/pgbackrest/<env>/<fournisseur>` dans le compartiment `learnhub-<env>-backups`. Un serveur restauré chez un autre fournisseur lit l'ancien chemin et archive dans le sien.

```bash
ssh deploy@<ip de la VM PostgreSQL>
sudo -u postgres pgbackrest --stanza=learnhub info            # sauvegardes disponibles
sudo systemctl start pgbackrest-full.service                  # sauvegarde complète immédiate
systemctl list-timers 'pgbackrest-*'                          # prochaines exécutions
```

Restauration (serveur arrêté) : `sudo systemctl stop postgresql`, vider `/var/lib/postgresql/16/main`, puis `sudo -u postgres pgbackrest --stanza=learnhub --delta restore` (ajouter `--type=time --target="AAAA-MM-JJ HH:MM:SS+00"` pour un point précis), et `sudo systemctl start postgresql`.

## Bascule entre fournisseurs

Les deux fournisseurs partagent le coffre de l'environnement : la clé `vault_outbox_encryption_key` doit rester la même, sinon les e-mails encore en file dans la sauvegarde ne pourraient pas être déchiffrés par la cible.

Procédure de `docs/INFRA.md` (section 8), ici de Hetzner (`hetzner`) vers Azure (`azure`). Objectifs : 30 minutes d'interruption au plus, aucune donnée perdue. **À répéter d'abord sur `rehearsal`** (décision D4) ; les commandes sont les mêmes avec `ENV=production`.

| Étape | Commande | Effet |
| --- | --- | --- |
| 1. La veille | `dns_ttl = 60` dans `stacks/<env>/edge/terraform.tfvars`, puis `make plan apply ENV=<env> ROOT=edge` | Le changement de DNS se propagera en une minute |
| 2. Préparer la cible | `make init plan apply ENV=<env> ROOT=azure`, `make inventory ENV=<env> PROVIDER=azure`, `make bootstrap` et `make site` avec `PROVIDER=azure` | VM, PostgreSQL vide, application configurée chez Azure |
| 3. Répéter | `make migrate ENV=<env> FROM=hetzner TO=azure PHASE=rehearse` | Dernière sauvegarde de la source restaurée sur la cible, même version déployée, tables comparées. La source continue de servir |
| 4 à 6. Basculer les données | `make migrate ENV=<env> FROM=hetzner TO=azure PHASE=cutover` | Source en maintenance, API arrêtée, base en lecture seule, dernier journal archivé ; restauration finale sur la cible, sauvegarde complète dans son dépôt, déploiement ; **arrêt si une table diffère** |
| 7. Basculer le DNS | `active_provider = "azure"` dans `stacks/<env>/edge/terraform.tfvars`, puis `make plan apply ENV=<env> ROOT=edge` ; variable GitHub `ACTIVE_PROVIDER` à `azure` | Le domaine pointe vers Azure |
| Finaliser | `make migrate ENV=<env> FROM=hetzner TO=azure PHASE=finalize` | Certificat TLS obtenu par la cible, contrôles par le domaine |
| 8. Sept jours plus tard | Remettre `dns_ttl = 1` (racine `edge`) ; détruire la racine de la source (`make destroy ENV=<env> ROOT=hetzner`, après `protect = false` en production) | Fin de la bascule |

**Annuler** un `cutover` tant que le DNS n'a pas basculé : `make migrate ENV=<env> FROM=hetzner TO=azure PHASE=abort` remet la base de la source en écriture, quitte la maintenance et redémarre l'API.

Points d'attention :

- Le dépôt pgBackRest de la cible est remis à zéro pendant le `cutover` (il peut contenir l'historique d'un passage précédent chez ce fournisseur) ; la cible fait aussitôt une sauvegarde complète. Les sauvegardes de la source restent dans son propre dépôt.
- Tant que le DNS pointe vers la source, la cible ne peut pas obtenir son certificat TLS : `finalize` redémarre Caddy pour qu'il le demande aussitôt.
- Les migrations Alembic ne sont pas rejouées : la cible reçoit exactement la version et le schéma de la source.
- **Perte du fournisseur actif** (source injoignable) : étape 2, puis `PHASE=recover` avec la version à remettre en service (`cd ansible && ansible-playbook -i … -i … playbooks/migrate.yml -e migrate_from=hetzner -e migrate_to=azure -e migrate_phase=recover -e app_version=<sha> -e app_front_archive=<archive>`) : la cible restaure la dernière sauvegarde disponible dans R2 et devient la base principale. Puis étape 7 et `finalize`. Perte de données de 5 minutes au plus (`archive_timeout`).

## Choix et limites

Les raisons détaillées sont dans les ADR : Terraform et Ansible ([0002](../docs/adr/0002-infrastructure-as-code-terraform-ansible.md)), VM portables entre fournisseurs ([0003](../docs/adr/0003-vm-autogerees-multi-fournisseur.md)), Caddy sans répartiteur de charge ([0004](../docs/adr/0004-caddy-sans-repartiteur-de-charge.md)), sauvegardes vers R2 ([0005](../docs/adr/0005-sauvegardes-pgbackrest-vers-r2.md)).

- **Proxy Cloudflare désactivé** : Caddy gère lui-même le TLS. Pour l'activer, `proxied = true` dans le module `edge` et chiffrement SSL de la zone en *Full (strict)*.
- **Fichiers de verrouillage des fournisseurs** : après le premier `make init`, lancer `tofu providers lock -platform=linux_amd64 -platform=darwin_arm64` dans chaque racine et committer `.terraform.lock.hcl`.


## Verrous de fournisseurs et provenance

Chaque racine exécutable sous `infra/terraform/stacks/<environnement>/<racine>` possède un `.terraform.lock.hcl` versionné. Les verrous couvrent Linux et macOS sur architectures AMD64 et ARM64. La CI lance `tofu init -lockfile=readonly`: une résolution implicite ou un verrou absent bloque le contrôle.

Les collections Ansible sont fixées à une version exacte dans `infra/ansible/requirements.yml`. Ansible Core, ansible-lint et OpenTofu sont également installés avec une version exacte dans les workflows.

Les images d'infrastructure critiques sont référencées par digest. Pour une mise à jour, il faut changer ensemble le tag lisible, le digest, la documentation de preuve et laisser passer `scripts/check_supply_chain_pins.py`.
