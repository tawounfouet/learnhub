# LearnHub - Infrastructure multi-fournisseur : spécifications v1

> Version du 8 décembre 2026 (environnements `development` natif et `preview` ajoutés). Décisions D1 à D7 validées. Plan détaillé : [`INFRA_PLAN.md`](./INFRA_PLAN.md). Complète [`STACK.md`](./STACK.md) (choix techniques) et [`infra/README.md`](../infra/README.md) (mode d'emploi). Les raisons des choix sont consignées dans les [ADR](./adr/README.md) 0002 à 0010. Remplace l'hypothèse « Hetzner uniquement » du commit `bde4013`.

## 1. Objectif

Pouvoir déplacer toute l'application (front, API, worker, base) d'un fournisseur de machines virtuelles à un autre, sans réécrire le code ni la configuration, et sans dépendre des services managés d'un fournisseur.

Fournisseurs de calcul couverts : **Hetzner Cloud**, **Microsoft Azure**, **Amazon Web Services (AWS)**, **Google Cloud (GCP)** et **DigitalOcean**. Ajouter un autre fournisseur (Scaleway, OVHcloud…) ne demande qu'un module Terraform respectant le contrat de la section 6.

**Cloudflare** a un rôle à part : c'est la couche *edge* (DNS, stockage R2, et à terme CDN et protection), commune à tous les fournisseurs de calcul. Il ne peut pas en être un lui-même : son offre de calcul (Workers, Containers) exécute des conteneurs éphémères pilotés par des Workers, sans VM gérée par nous ni disque persistant pour PostgreSQL, ce qui est contraire à P1.

## 2. Principes

| # | Principe | Conséquence |
| --- | --- | --- |
| P1 | **Des VM gérées par nous.** | Pas de base managée, de Container Apps ni de répartiteur de charge propre à un fournisseur. Ubuntu 24.04, Docker, PostgreSQL 16 installés par Ansible. Seule exception : les aperçus de pull request (section 3.2). |
| P2 | **Plus petit dénominateur commun.** | Un fournisseur ne doit fournir que : VM, adresse IP publique, réseau privé, pare-feu, disque de données, clé SSH. |
| P3 | **Les ancres restent hors du fournisseur de VM.** | DNS et stockage objet (Cloudflare R2, API S3), images (GHCR), e-mails (Resend), paiements (Stripe), état Terraform (R2), secrets (coffre Ansible dans Git). |
| P4 | **Un contrat unique entre Terraform et Ansible.** | Chaque module fournisseur produit le même inventaire. Ansible ne contient aucune condition sur le fournisseur. |
| P5 | **La sauvegarde est le chemin de migration.** | Changer de fournisseur = restaurer la dernière sauvegarde pgBackRest depuis R2. Une migration répétée vaut test de restauration. |
| P6 | **Le DNS désigne le fournisseur actif.** | La bascule finale est un seul changement de variable (`active_provider`), appliqué par Terraform. |

## 3. Environnements

| Environnement (`LH_ENVIRONMENT`) | Mode | Où | Base | E-mails | Durée de vie |
| --- | --- | --- | --- | --- | --- |
| `development` | **local natif** | Poste : `uv run`, `npm run` | PostgreSQL 16 installé sur le poste | Mailpit (binaire) | Locale |
| `development` | **local Docker** | Poste : `docker compose up` | PostgreSQL 16 en conteneur | Mailpit (conteneur) | Locale |
| `test` | - | Poste et CI (`pytest`) | Base `learnhub_test` | En mémoire | Le temps des tests |
| `preview` | - | Vercel, un déploiement par pull request | Une branche Neon par pull request | Redirigés vers une boîte de test | Supprimé à la fermeture de la PR |
| `staging` (recette) | - | VM, identique à la production | Neon | Resend | Permanent |
| `staging` (répétition `rehearsal`) | - | VM app et VM PostgreSQL, comme la production | PostgreSQL 16 sur VM | Redirigés vers une boîte de test | Le temps d'une répétition de bascule (section 8) |
| `production` | - | VM | PostgreSQL 16 sur VM | Resend | Permanent |

`LH_ENVIRONMENT` décrit le **comportement** de l'application (secrets exigés, cookies, e-mails), pas la façon de la lancer : les deux modes locaux partagent donc la même valeur, `development`, et ne diffèrent que par leur fichier `.env`.

### 3.1 Développement local

Deux modes au choix, interchangeables, avec le même code et les mêmes commandes de migration et de données de démonstration.

**Local Docker** (existant) : `docker compose up` lance PostgreSQL, Mailpit et l'API ; `npm run dev:api` lance le front.

**Local natif** (sans Docker) :

| Prérequis | macOS | Linux (Debian, Ubuntu) | Windows |
| --- | --- | --- | --- |
| Python 3.12 et `uv` | `brew install uv` | Script d'installation de `uv` | `winget install astral-sh.uv` |
| Node.js 22 | `brew install node@22` | Dépôt NodeSource ou `nvm` | `winget install OpenJS.NodeJS.LTS` |
| PostgreSQL 16 | `brew install postgresql@16` | Paquet `postgresql-16` (dépôt PGDG) | Installateur EDB |
| Mailpit | `brew install mailpit` | Binaire publié par le projet | Binaire publié par le projet |

Mise en place, une fois :

1. Créer le rôle `learnhub` et les bases `learnhub` et `learnhub_test` (propriétaire `learnhub`).
2. `cp backend/.env.example backend/.env` : les valeurs par défaut visent déjà `localhost:5432` et Mailpit sur `localhost:1025`.
3. `uv sync`, `uv run alembic upgrade head`, `uv run python -m app.scripts.seed` (dans `backend/`), `npm ci` (à la racine).

Au quotidien, **`make dev`** (ou `scripts/dev-native.sh`) :

- vérifie les prérequis (`pg_isready`, `uv`, `node`, `mailpit`) et indique ce qui manque ;
- applique les migrations en attente ;
- lance ensemble Mailpit, l'API (`uv run uvicorn app.main:app --reload`) et le front (`npm run dev:api`), avec des journaux préfixés ; Ctrl-C arrête les trois.

Les deux modes utilisent les mêmes ports (5432 pour PostgreSQL, 1025 et 8025 pour Mailpit, 8000 pour l'API) : on lance l'un ou l'autre, pas les deux. Les médias (photos, couvertures, ressources, vidéos) passent par l'API S3 : **s3rver** sur le port 9100 en local, lancé par `make dev` (`npx s3rver`, fichiers dans `.s3data/`, CORS ouvert : `scripts/s3rver-cors.xml`), Cloudflare R2 en recette et en production. Le navigateur envoie les fichiers directement au stockage par URL pré-signée ; l'URL doit donc être joignable depuis le navigateur sous le même nom que depuis l'API (la signature couvre l'hôte). Docker Compose ne lance pas de stockage : les dépôts y répondent `storage_unavailable` (503), sauf à lancer s3rver sur la machine hôte et à donner à l'API une adresse que le navigateur résout aussi. La CI d'intégration lance s3rver de la même façon. Les paiements, eux, sont simulés en local et en CI tant que `LH_STRIPE_SECRET_KEY` est vide : la page de paiement est une route de l'API qui valide l'achat aussitôt. Pour essayer Stripe en mode test, renseigner une clé `sk_test_…` et le secret affiché par `stripe listen --forward-to localhost:8000/api/v1/webhooks/stripe`.

Critère : la procédure du mode natif est vérifiée sur macOS et sur Ubuntu, de bout en bout (inscription, e-mail reçu dans Mailpit, connexion).

### 3.2 Aperçus de pull request (`preview`, Vercel)

**But** : chaque pull request obtient une adresse où l'on peut essayer le front et l'API ensemble, avec ses propres données, sans toucher à la recette.

**Exception assumée au principe P1** : Vercel est une plateforme managée. C'est acceptable parce que `preview` est éphémère et ne fait partie ni de la production ni du chemin de bascule. Ce qu'un aperçu ne teste pas (Caddy, Docker, Ansible, PostgreSQL sur VM) reste vérifié par la recette.

**Architecture**

- Un projet Vercel `learnhub-preview`, région des fonctions `fra1` (Francfort, proche de Neon `aws-eu-central-1`).
- Front et API dans le **même déploiement** : fichiers statiques du front, et l'app FastAPI exposée comme fonction Python sous `/api` (règles dans `vercel.json`). Même origine, donc le cookie de session fonctionne sans CORS.
- Un projet Neon `learnhub-preview`, distinct de celui de la recette. Sa branche principale contient les données de démonstration ; chaque PR en dérive une branche `preview/pr-<numéro>`.
- Les déploiements automatiques de Vercel depuis Git sont **désactivés** : c'est GitHub Actions qui déploie, pour appliquer les migrations avant le déploiement et injecter l'adresse de la branche Neon.
- Les aperçus sont protégés par l'authentification Vercel (pas d'accès public).

**Cycle de vie (workflow `preview.yml`)**

| Événement de la PR | Actions |
| --- | --- |
| Ouverture, nouveau commit | Créer ou réutiliser la branche Neon ; `alembic upgrade head` sur cette branche ; build du front (`npm run build:api`) ; `vercel deploy --prebuilt` avec `LH_DATABASE_URL` de la branche ; commentaire sur la PR avec l'adresse |
| Fermeture ou fusion | Supprimer la branche Neon et les déploiements Vercel de la PR |

Les PR venant de forks n'ont pas d'aperçu (pas d'accès aux secrets).

**Adaptations du code** (petites, sans effet sur les autres environnements)

| Sujet | Changement |
| --- | --- |
| Valeur d'environnement | Ajouter `preview` à `LH_ENVIRONMENT`, traité comme la recette : clé secrète obligatoire, cookie `Secure` |
| Point d'entrée | Fichier d'entrée Python reconnu par Vercel, qui importe l'app de `backend/` ; dépendances installées avec `uv` |
| Origines autorisées | En `preview`, ajouter automatiquement `https://$VERCEL_URL` et `https://$VERCEL_BRANCH_URL` aux origines acceptées |
| Connexions à la base | Passer par le pooler Neon ; nouveau réglage `LH_DATABASE_POOL=null` (pas de pool côté API) et cache des requêtes préparées d'asyncpg désactivé |
| E-mails | Nouveau réglage `LH_MAIL_REDIRECT_TO` : tous les e-mails partent vers une boîte de test, jamais vers de vraies adresses |
| Tâches de fond | Pas de worker permanent possible : mode `inline` (tâche exécutée pendant la requête) ou cron Vercel, à mettre en place avec procrastinate (jalon J2) |
| Limite de requêtes | Reste en mémoire, donc par instance : acceptable pour un aperçu |
| CAPTCHA | Désactivé (pas de clé) |

**Terraform** : racine `infra/terraform/stacks/preview/vercel/` (fournisseurs `vercel/vercel` et `kislerdm/neon`) : projet Vercel et ses réglages, variables partagées (`LH_ENVIRONMENT`, `LH_SECRET_KEY`, `LH_MAIL_REDIRECT_TO`, clé Resend, marquées sensibles), projet Neon `learnhub-preview`. Aucun dossier `infra/vercel` : il n'y a ni serveur ni configuration système, donc rien pour Ansible.

**Offre Vercel** : l'offre gratuite (Hobby) est réservée à un usage personnel non commercial ; LearnHub demande l'offre **Pro** (20 $ par développeur et par mois, avec 20 $ de consommation inclus).

Critère : une PR de test obtient un aperçu fonctionnel (inscription, e-mail redirigé, connexion, catalogue) en moins de 10 minutes, et sa fermeture supprime la branche Neon.

## 4. Vue d'ensemble

```mermaid
flowchart TB
    subgraph Ancres["Indépendant du fournisseur de VM"]
        DNS["Cloudflare DNS"]
        R2["Cloudflare R2<br/>médias, sauvegardes, état Terraform"]
        GHCR["GHCR<br/>image de l'API"]
        EXT["Resend, Stripe,<br/>YouTube, Bunny"]
    end
    subgraph A["Fournisseur actif (ex. Hetzner)"]
        APPA["VM app<br/>Caddy + API + worker"] --> DBA[("VM db<br/>PostgreSQL 16")]
    end
    subgraph B["Fournisseur de secours (ex. Azure)"]
        APPB["VM app"] --> DBB[("VM db")]
    end
    DNS -->|active_provider| APPA
    DNS -.->|après bascule| APPB
    DBA -->|pgBackRest| R2
    R2 -->|restauration| DBB
    GHCR --> APPA
    GHCR -.-> APPB
```

## 5. Organisation du code Terraform

```text
infra/terraform/
├── modules/
│   ├── compute-hetzner/     contrat de la section 6
│   ├── compute-azure/
│   ├── compute-aws/
│   ├── compute-gcp/
│   ├── compute-digitalocean/
│   └── edge/                Cloudflare : DNS, compartiments R2
└── stacks/
    ├── staging/
    │   ├── edge/            DNS, R2, projet Neon ; variable active_provider
    │   ├── hetzner/         VM de la recette chez Hetzner
    │   ├── azure/
    │   ├── aws/
    │   ├── gcp/
    │   └── digitalocean/
    ├── production/
    │   ├── edge/
    │   └── hetzner/ azure/ aws/ gcp/ digitalocean/
    ├── rehearsal/           répétitions de bascule, temporaire (section 8)
    │   └── hetzner/ azure/ aws/ gcp/ digitalocean/
    └── preview/
        └── vercel/          projet Vercel et projet Neon des aperçus (section 3.2)
```

- **Une racine Terraform par fournisseur et par environnement**, chacune avec son propre état (`<env>/<fournisseur>/terraform.tfstate` dans R2). Créer ou détruire un fournisseur n'a aucun effet sur les autres.
- **La racine `edge`** détient le DNS. Elle lit les adresses des racines fournisseurs par `terraform_remote_state` et pointe le nom de domaine vers celle désignée par `active_provider` (`hetzner`, `azure`, `aws`, `gcp` ou `digitalocean`).
- Un fournisseur sans VM (secours froid, section 9) a simplement une racine jamais appliquée, ou détruite.
- Toutes les racines gardent leur état dans R2 : l'état ne dépend d'aucun des fournisseurs de VM.

## 6. Contrat d'un module de calcul

### Entrées

| Variable | Type | Description |
| --- | --- | --- |
| `environment` | string | `staging` ou `production` |
| `location` | string | Région du fournisseur (`fsn1`, `francecentral`, `eu-west-3`…) |
| `ssh_public_key` | string | Clé de déploiement |
| `ssh_allowed_cidrs` | list(string) | Adresses autorisées en SSH |
| `app_size` | string | `small` (2 vCPU, 4 Go) ou `medium` (4 vCPU, 8 Go), traduit par le module |
| `create_db_server` | bool | VM PostgreSQL dédiée (production) |
| `db_size` | string | `small`, `medium` |
| `db_disk_gb` | number | Taille du disque de données PostgreSQL |
| `protect` | bool | Protection contre la suppression |

Les tailles sont **abstraites** (`small`, `medium`) : chaque module les traduit en types de son fournisseur. On peut changer de fournisseur sans changer les variables d'environnement.

### Sorties (identiques pour tous les modules)

| Sortie | Description |
| --- | --- |
| `provider` | `hetzner`, `azure`, `aws`, `gcp` ou `digitalocean` |
| `app_public_ipv4`, `app_public_ipv6` | Adresses publiques de la VM app (`ipv6` peut être nul) |
| `app_private_ip` | Adresse dans le réseau privé |
| `db_public_ipv4` | Accès SSH à la VM db, nul sans VM db |
| `db_private_ip` | Adresse PostgreSQL dans le réseau privé |
| `db_data_device` | Chemin stable du disque de données sur la VM db |
| `private_cidr` | Sous-réseau privé |
| `bootstrap_user` | Utilisateur du premier passage Ansible (`root`, `ubuntu` ou un administrateur créé par Terraform, selon le fournisseur) |
| `ansible_inventory` | Inventaire YAML complet, construit à partir des sorties ci-dessus |

### Correspondance par fournisseur

Toutes les VM sont en x86-64 (l'image de l'API est construite pour `amd64`), sous Ubuntu 24.04 LTS.

| Élément | Hetzner | Azure | AWS | GCP | DigitalOcean |
| --- | --- | --- | --- | --- | --- |
| Fournisseur Terraform | `hetznercloud/hcloud` | `hashicorp/azurerm` | `hashicorp/aws` | `hashicorp/google` | `digitalocean/digitalocean` |
| Région par défaut | `fsn1` (Falkenstein) | `francecentral` (Paris) | `eu-west-3` (Paris) | `europe-west9` (Paris) | `fra1` (Francfort) |
| VM | `hcloud_server` | `azurerm_linux_virtual_machine` | `aws_instance` | `google_compute_instance` | `digitalocean_droplet` |
| `small` (2 vCPU, 4 Go) | CX23 | Standard_B2als_v2 | t3a.medium | e2-medium | s-2vcpu-4gb |
| `medium` (4 vCPU, 8 Go) | CX33 | Standard_B4als_v2 | c6a.xlarge | e2-custom-4-8192 | s-4vcpu-8gb |
| Image Ubuntu 24.04 | `ubuntu-24.04` | Canonical `ubuntu-24_04-lts` / `server` | AMI Canonical (`data.aws_ami`, propriétaire 099720109477) | `ubuntu-os-cloud/ubuntu-2404-lts-amd64` | `ubuntu-24-04-x64` |
| Réseau privé | `hcloud_network` + sous-réseau | VNet + sous-réseau | VPC + sous-réseau public + passerelle Internet | Réseau VPC en mode personnalisé + sous-réseau | `digitalocean_vpc` |
| Pare-feu | `hcloud_firewall` | Groupe de sécurité réseau | Groupe de sécurité | Règles `google_compute_firewall` (par étiquette) | `digitalocean_firewall` |
| IP publique fixe | Incluse au serveur | `azurerm_public_ip` statique | `aws_eip` | `google_compute_address` | `digitalocean_reserved_ip` |
| IPv6 en v1 | Oui | Non | Non | Non | Oui |
| Disque de données | `hcloud_volume` | `azurerm_managed_disk`, LUN 0 | `aws_ebs_volume` (gp3) | `google_compute_disk` (pd-balanced) | `digitalocean_volume` |
| `db_data_device` | `/dev/disk/by-id/scsi-0HC_Volume_<id>` | Chemin par LUN des règles udev Azure (à confirmer sur l'image 24.04) | `/dev/disk/by-id/nvme-Amazon_Elastic_Block_Store_vol<id sans tiret>` | `/dev/disk/by-id/google-<nom du disque>` | `/dev/disk/by-id/scsi-0DO_Volume_<nom>` |
| Premier utilisateur SSH | `root` | `lhadmin` (créé par Terraform) | `ubuntu` | `lhadmin` (clé dans les métadonnées) | `root` |
| Regroupement | Étiquettes | Groupe de ressources `rg-learnhub-<env>` | Étiquettes | Projet GCP dédié | Projet DigitalOcean |
| Authentification Terraform en CI | `HCLOUD_TOKEN` | OIDC GitHub (identité fédérée) | OIDC GitHub (rôle IAM) | OIDC GitHub (Workload Identity Federation) | `DIGITALOCEAN_TOKEN` |
| Trafic sortant | Inclus dans un large forfait | Payant | Payant | Payant | Forfait par droplet |

Les types et chemins ci-dessus sont des valeurs par défaut, à vérifier au premier `apply` de chaque module : les gammes évoluent souvent. Ils restent modifiables dans chaque module sans toucher au contrat.

Les sauvegardes et instantanés propres aux fournisseurs (Hetzner Backups, Azure Backup) ne sont **pas** utilisés : pgBackRest vers R2 est la seule référence.

## 7. Ansible

- **Inventaires** : `inventories/<env>/hosts.<fournisseur>.yml`, générés par `make inventory ENV=<env> PROVIDER=<fournisseur>`. Les `group_vars` de l'environnement sont communs à tous les fournisseurs.
- **Inventaire** (contrat, produit par le module Terraform `inventory` commun à tous les modules de calcul) :
  - `all.vars` : `lh_environment`, `infra_env` ;
  - groupe du fournisseur (`hetzner`, `azure`…), avec `infra_provider`, `bootstrap_user`, `subnet_cidr`, `db_private_ip`, et ses sous-groupes `<fournisseur>_app` et `<fournisseur>_db` ;
  - groupes par rôle `app` et `db`, utilisés par les playbooks, qui contiennent les sous-groupes du fournisseur ;
  - hôtes nommés `<environnement>-<fournisseur>-<rôle>`, avec `ansible_host`, `private_ip`, `vm_name`, et `pg_data_device` pour la VM PostgreSQL.

  Les variables propres au fournisseur sont portées par son groupe : deux inventaires du même environnement peuvent être chargés ensemble sans s'écraser (bascule, `migrate.yml`). `pg_volume_id` disparaît au profit de `pg_data_device`.
- **Variables de la couche commune** : `app_domain`, `active_provider`, `r2_endpoint` et les compartiments R2, écrites dans `inventories/<env>/group_vars/all/edge.yml` par `make inventory` à partir des sorties de la racine `edge`.
- **Rôles** inchangés et sans condition sur le fournisseur. Seuls changements : `postgres` monte `pg_data_device` ; `bootstrap.yml` se connecte avec `bootstrap_user` puis devient root par sudo ; `common` désactive l'utilisateur administrateur initial s'il n'est pas `root`.
- **Dépôt pgBackRest par fournisseur** : `repo1-path=/pgbackrest/<env>/<fournisseur>`. Un serveur restauré lit le chemin de l'ancien fournisseur, puis archive dans le sien : deux serveurs n'écrivent jamais dans le même dépôt.
- **Mode maintenance** : variable `app_maintenance`. Caddy sert alors une page statique avec un code 503 pour toutes les routes, sauf `/api/v1/health`.
- **Nouveau playbook `migrate.yml`** (section 8).

### 7.1 Variantes d'exécution

Deux variables Ansible, réglables par environnement dans `group_vars`, choisissent comment l'application tourne sur la VM applicative. Elles ne changent ni Terraform, ni PostgreSQL, ni les sauvegardes, ni la procédure de bascule.

| Variable | Valeurs | Par défaut | ADR |
| --- | --- | --- | --- |
| `app_runtime` | `docker` (Docker Compose, image GHCR) ou `systemd` (environnement Python par version, services systemd) | `docker` | [0009](./adr/0009-deploiement-systemd-sans-docker-en-option.md) |
| `app_proxy` | `caddy` ou `nginx` (paquets nginx.org, module ACME) | `caddy` | [0004](./adr/0004-caddy-sans-repartiteur-de-charge.md), [0010](./adr/0010-nginx-en-option-traefik-ecarte.md) |

| Combinaison | Statut | Tests |
| --- | --- | --- |
| Docker + Caddy | **Par défaut** (recette et production) | À chaque pull request et à chaque déploiement |
| Docker + Nginx | Option | Test de fumée hebdomadaire sur une VM temporaire |
| systemd + Caddy | Option | Test de fumée hebdomadaire sur une VM temporaire |
| systemd + Nginx | Option | Test de fumée hebdomadaire sur une VM temporaire |

Organisation dans le rôle `app` : `tasks/docker.yml` et `tasks/systemd.yml`, `templates/Caddyfile.j2` et `templates/nginx.conf.j2`, `templates/systemd/learnhub-api.service.j2` et `learnhub-worker.service.j2`. Pas de dossier `infra/systemd` : les fichiers d'unité n'existent qu'en modèles Ansible.

Traefik est écarté : il ne sert pas de fichiers et n'apporte rien avec deux services à adresse fixe ([ADR 0010](./adr/0010-nginx-en-option-traefik-ecarte.md)).

## 8. Procédure de bascule

**Environnement de répétition `rehearsal`.** La recette utilise Neon (D3) et n'a pas de VM PostgreSQL : elle ne peut pas servir à répéter une bascule. Les répétitions se font sur `rehearsal`, un environnement temporaire de même topologie que la production (VM applicative et VM PostgreSQL), créé depuis les racines `stacks/rehearsal/<fournisseur>`, alimenté par les données de démonstration et détruit après la répétition. L'application y tourne avec `LH_ENVIRONMENT=staging`.

### Objectifs

| Mesure | Bascule planifiée | Reprise après perte du fournisseur actif |
| --- | --- | --- |
| Interruption (RTO) | 30 minutes au plus | 2 heures au plus |
| Données perdues (RPO) | Aucune (synchronisation pendant la maintenance) | 5 minutes au plus (`archive_timeout = 300`) |

### Étapes (bascule planifiée de A vers B)

1. **J-1** : TTL du DNS à 60 secondes (racine `edge`).
2. **Préparer B** : `apply` de la racine `<env>/B`, `make inventory`, `make bootstrap`, `make site`. PostgreSQL est installé sur B mais vide.
3. **Répétition** : restaurer sur B la dernière sauvegarde de A et déployer la même version. Contrôles automatiques sur B (santé de l'API, connexion d'un compte de test, nombre de lignes des tables principales comparé à A).
4. **Maintenance sur A** : `app_maintenance=true`, arrêt de l'API et du worker, `pg_switch_wal()` puis vérification que le dernier WAL est archivé.
5. **Restauration finale sur B** jusqu'à la fin de l'archive, promotion, création de la strophe pgBackRest de B.
6. **Déploiement** de la même version sur B, contrôles de l'étape 3.
7. **Bascule DNS** : `active_provider = "B"`, `apply` de la racine `edge`.
8. **Après** : A reste en lecture seule 7 jours, puis `destroy` de sa racine (production : retrait préalable de la protection).

`migrate.yml` automatise les étapes 3 à 6 en phases (`-e migrate_from=hetzner -e migrate_to=azure -e migrate_phase=…`) : `rehearse` (étape 3), `cutover` (4 à 6, arrêt si une table diffère), `finalize` (après l'étape 7), `abort` (annule un `cutover` avant la bascule DNS) et `recover` (perte de la source). Mode d'emploi : `infra/README.md`. Les étapes 1, 2, 7 et 8 restent des actions explicites, dans le workflow GitHub *Infra*.

En cas de perte de A, on part directement de l'étape 2, puis on restaure sur B la dernière sauvegarde disponible dans R2 (étape 5), sans maintenance ni synchronisation finale.

## 9. Modes d'exploitation

| Mode | Description | Statut |
| --- | --- | --- |
| **Secours froid** | Seul le fournisseur actif a des VM. B est créé à la demande depuis le code. Coût nul hors bascule. | **v1** |
| Secours tiède | VM de B allumées, PostgreSQL de B en réplica en continu de A (tunnel WireGuard). Bascule en quelques minutes. | Après la v1 |
| Actif-actif | Deux fournisseurs servent en même temps. | Hors périmètre (pas utile à l'échelle prévue) |

Fournisseur actif par défaut : **Hetzner** pour la recette et la production (moins cher à taille égale, trafic sortant inclus). Azure est le fournisseur de secours.

## 10. CI/CD

- **Workflow *Variantes*** (hebdomadaire) : crée une paire de VM temporaires par combinaison optionnelle de la section 7.1 (racine `stacks/smoke/hetzner`), la déploie, lance les contrôles de santé, puis détruit tout.
- **Workflow *Aperçu*** (`preview.yml`) : cycle de vie des aperçus de pull request sur Vercel et Neon (section 3.2). Interrupteur : variable de dépôt `PREVIEW_ENABLED=true`. Secrets : `VERCEL_TOKEN`, `NEON_API_KEY`, `PREVIEW_SEED_PASSWORD`, `VERCEL_AUTOMATION_BYPASS_SECRET` ; variables : `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`, `NEON_PREVIEW_PROJECT_ID`.
- **Workflow *Infra*** : contrôles (`fmt`, `validate` de toutes les racines, `ansible-lint`) ; `plan` / `apply` à la demande avec trois choix : environnement, racine (`edge`, `hetzner`, `azure`, `aws`, `gcp`, `digitalocean`, et `vercel` pour l'environnement `preview`), action.
- **Workflow *Déploiement*** : déploie sur le fournisseur actif, lu dans la variable GitHub `ACTIVE_PROVIDER` de l'environnement (même valeur que `active_provider` de la racine `edge`). Si la recette n'est pas provisionnée, le workflow échoue explicitement. Un succès exige ensuite une sonde de santé externe, la concordance du SHA servi par le front (`version.json`) et par l'API (`/api/v1/telemetry`), puis inscrit l'URL, le SHA et le digest de l'image dans le résumé d'exécution.
- **Identifiants par environnement GitHub** :

| Fournisseur | Secrets | Variables (OIDC, sans secret) |
| --- | --- | --- |
| Hetzner | `HCLOUD_TOKEN` | - |
| Azure | - | `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` |
| AWS | - | `AWS_ROLE_ARN` (rôle assumé par OIDC) |
| GCP | - | `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_SERVICE_ACCOUNT`, `GCP_PROJECT_ID` |
| DigitalOcean | `DIGITALOCEAN_TOKEN` | - |
| Cloudflare (edge) | `CLOUDFLARE_API_TOKEN` | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ZONE_ID` |

Les autres secrets (clé SSH, coffre Ansible, état Terraform) sont inchangés. Chaque fournisseur reste facultatif : un environnement GitHub n'a besoin que des identifiants des fournisseurs qu'il utilise.

## 11. Critères d'acceptation

1. `tofu validate` passe sur toutes les racines, `ansible-lint` en profil *production*.
2. Les cinq modules de calcul produisent des inventaires de même structure (test automatique de comparaison des clés).
3. L'environnement `rehearsal` est créé chez Hetzner, migré vers Azure avec `migrate.yml`, puis ramené chez Hetzner, sans perte de données et dans le RTO fixé.
4. AWS, GCP et DigitalOcean passent un test de fumée : environnement temporaire créé, `site.yml`, restauration d'une sauvegarde de `rehearsal`, contrôles de santé, puis `destroy`.
5. Aucun fichier de `infra/ansible/roles` ne mentionne un fournisseur.
6. Les critères des sections 3.1 (mode natif) et 3.2 (aperçus) sont remplis.
7. Les quatre combinaisons de la section 7.1 passent le test de fumée hebdomadaire.
8. La procédure de la section 8 est décrite pas à pas dans `infra/README.md`.

## 12. Hors périmètre v1

- Services managés (Azure Database for PostgreSQL, Container Apps, Key Vault, Blob Storage) : contraires à P1 et P3.
- IPv6 chez Azure.
- Secours tiède et actif-actif (section 9).
- Changer de fournisseur pour les ancres (Cloudflare, GHCR) : possible, car R2 parle l'API S3, mais pas outillé en v1.
- Cloudflare comme fournisseur de calcul (section 1).
- Vercel pour la recette ou la production : il ne testerait pas la pile sur VM qui part en production.
- Redis et Celery : file de tâches dans PostgreSQL ([ADR 0008](./adr/0008-pas-de-redis-ni-celery-en-v1.md)) ; Valkey le jour où un magasin clé-valeur devient nécessaire.
- Stockage objet propre à chaque fournisseur (S3, Blob Storage, Cloud Storage, Spaces) : R2 reste le seul stockage, quel que soit le fournisseur actif.

## 13. Décisions validées

| # | Question | Décision (validée le 8 décembre 2026) |
| --- | --- | --- |
| D1 | Fournisseur actif au lancement | Hetzner, Azure en secours froid |
| D2 | Région Azure | `francecentral` |
| D3 | Base de la recette | Neon (compatible avec P3). Les bascules se répètent sur l'environnement temporaire `rehearsal` (section 8) |
| D4 | Fréquence de répétition de la bascule | Une fois avant la mise en production, puis chaque trimestre |
| D5 | Ordre de réalisation des modules | Hetzner et Azure d'abord (bascule répétée), puis AWS, GCP et DigitalOcean (test de fumée) |
| D6 | Offre Vercel pour les aperçus | Pro (usage commercial) |
| D7 | Base des aperçus | Projet Neon `learnhub-preview`, distinct de la recette |

## 14. Plan de mise en œuvre

Détaillé, avec livrables, critères de fin et suivi, dans [`INFRA_PLAN.md`](./INFRA_PLAN.md).

1. Mode local natif : section « Local natif » du README, `make dev` et `scripts/dev-native.sh`.
2. Réorganiser `infra/terraform` en `modules/` et `stacks/` ; extraire `compute-hetzner` de l'actuel module `hetzner`.
3. Écrire `compute-azure` selon le contrat ; racines `stacks/<env>/azure`.
4. Écrire `compute-aws`, `compute-gcp` et `compute-digitalocean` ; leurs racines.
5. Racines `edge` avec `active_provider` et `terraform_remote_state`.
6. Ansible : `pg_data_device`, `bootstrap_user`, chemin pgBackRest par fournisseur, mode maintenance.
7. `migrate.yml` et sa procédure.
8. Workflows *Infra* et *Déploiement* adaptés.
9. Environnement `preview` : adaptations du code, racine `stacks/preview/vercel`, workflow `preview.yml`.
10. Variantes d'exécution (section 7.1) : mode `systemd`, puis proxy `nginx`, et workflow de test de fumée hebdomadaire.
11. Mise à jour de `STACK.md`, `ROADMAP.md` et `infra/README.md`.
