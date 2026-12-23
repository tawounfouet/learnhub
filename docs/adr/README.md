# Décisions d'architecture (ADR)

Chaque décision d'architecture importante est consignée dans un fichier court et daté : le contexte, la décision, ses conséquences et les options écartées. Un ADR n'est jamais réécrit après acceptation : une décision qui change fait l'objet d'un nouvel ADR, qui **remplace** l'ancien (les deux se citent).

| N° | Décision | Statut | Date |
| --- | --- | --- | --- |
| [0001](./0001-consigner-les-decisions.md) | Consigner les décisions d'architecture dans des ADR | Accepté | 2026-12-08 |
| [0002](./0002-infrastructure-as-code-terraform-ansible.md) | Infrastructure entièrement en code : Terraform et Ansible (au lieu de Kamal) | Accepté | 2026-12-08 |
| [0003](./0003-vm-autogerees-multi-fournisseur.md) | VM gérées par nous, portables entre fournisseurs ; Cloudflare en couche commune | Accepté | 2026-12-08 |
| [0004](./0004-caddy-sans-repartiteur-de-charge.md) | Caddy sur la VM applicative, sans répartiteur de charge | Accepté | 2026-12-08 |
| [0005](./0005-sauvegardes-pgbackrest-vers-r2.md) | Sauvegardes pgBackRest chiffrées vers Cloudflare R2 (UE) | Accepté | 2026-12-08 |
| [0006](./0006-apercus-de-pr-sur-vercel.md) | Aperçus de pull request (`preview`) sur Vercel, recette sur VM | Accepté | 2026-12-08 |
| [0007](./0007-developpement-local-natif-et-docker.md) | Développement local : deux modes, une seule valeur `development` | Accepté | 2026-12-08 |
| [0008](./0008-pas-de-redis-ni-celery-en-v1.md) | Pas de Redis ni de Celery en v1 : file de tâches dans PostgreSQL | Accepté | 2026-12-08 |
| [0009](./0009-deploiement-systemd-sans-docker-en-option.md) | Déploiement systemd sans Docker, en option (Docker par défaut) | Accepté | 2026-12-08 |
| [0010](./0010-nginx-en-option-traefik-ecarte.md) | Nginx en option à côté de Caddy ; Traefik écarté | Accepté | 2026-12-08 |
| [0011](./0011-tuteur-formateur-existant.md) | Le tuteur est un formateur existant, sans rôle nouveau | Accepté | 2026-12-23 |

Statuts possibles : **Proposé**, **Accepté**, **Remplacé par NNNN**, **Abandonné**.

Pour une nouvelle décision : copier [`modele.md`](./modele.md) sous le numéro suivant, l'ouvrir dans une pull request, puis l'ajouter à ce tableau une fois acceptée.
