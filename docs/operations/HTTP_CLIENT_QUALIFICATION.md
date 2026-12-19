# Qualification du client HTTP réel - R009

## Garanties livrées

- Chaque appel du client HTTP réel expire après 15 secondes.
- Un timeout est distingué d'une panne réseau par le code stable `timeout`.
- Une réponse HTTP réussie sans données est refusée avec `unexpected_response`, sauf pour un statut `204`.
- Les réponses `401` expirant une session déclenchent les abonnés, tandis que `/me`, la connexion et l'inscription conservent leur comportement public attendu.
- Le jeton CSRF est ajouté aux écritures et jamais aux lectures.
- Les adaptateurs paginés sont testés sur plusieurs pages.
- Les champs nullables sont normalisés vers les types du domaine sans fabriquer de valeur métier.

## Seuil non régressif

`vitest.config.ts` applique une règle dédiée à `src/data/http/index.ts` :

| Mesure | Baseline avant R009 | Seuil bloquant | Résultat R009 |
| --- | ---: | ---: | ---: |
| Lignes | 58,19 % | 70 % | 79,50 % |
| Branches | 56,22 % | 65 % | 70,96 % |

Le seuil du fichier complète les seuils agrégés du projet. Une baisse sous 70 % des lignes ou 65 % des branches fait échouer `npm run test:coverage` et donc la CI.

## Cas directs

Les tests Vitest couvrent directement :

1. panne réseau et message utilisateur stable ;
2. expiration après 15 secondes et annulation de la requête ;
3. réponses 401 attendues ou invalidant une session ;
4. ajout du jeton CSRF aux mutations ;
5. pagination du catalogue, des comptes, des apprenants, des avis et de l'audit ;
6. normalisation des valeurs nulles ;
7. refus d'une réponse 2xx sans données quand le contrat en exige ;
8. actions de cours, actions groupées et résultats partiellement en échec ;
9. recherche Studio sans appel inutile pour un terme trop court.

Les parcours Playwright avec API réelle restent une preuve complémentaire. Ils ne remplacent pas ces tests directs.

## Qualification du build de release

Le candidat doit être construit avec :

```bash
VITE_API=http npm run build:release
```

`VITE_API=mock npm run build:release` doit échouer avant la compilation. La CI exécute les deux contrôles.

## Commandes de vérification

```bash
npm run format:check
npm run lint
npm run typecheck
npm run test:coverage
VITE_API=http npm run build:release
```
