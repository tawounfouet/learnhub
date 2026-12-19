# Politique de protection de la branche main

Date de definition: 19 decembre 2026

Branche cible: `main`

Statut: **EN ATTENTE D'ACTIVATION - suivi dans #97**

## Regles

- toute modification passe par une pull request;
- les pushes forces et la suppression de `main` sont interdits;
- la branche de la pull request doit etre a jour avant fusion;
- toutes les conversations doivent etre resolues;
- les controles critiques doivent reussir;
- aucun contournement administrateur permanent n'est autorise.

## Controles requis

- `Verrous de la chaine de livraison`;
- `Lint, types, tests unitaires, build`;
- `Backend (lint, types, tests, migrations)`;
- `Tests de bout en bout et accessibilite`;
- `Integration (front + API reelle)`.

Les noms affiches ici sont normalises en ASCII. GitHub conserve les accents exacts dans les noms de
checks configures.

## Politique de review pour un depot personnel

Une approbation externe n'est pas obligatoire, car le depot est maintenu par une seule personne. La
pull request, les checks requis, la mise a jour de branche et la resolution des conversations restent
obligatoires. Une auto-approbation ne remplace aucun check.

## Exception d'urgence

La politique normale ne prevoit aucun push direct. Si une indisponibilite GitHub empeche une
correction de securite urgente, l'exception doit etre temporaire, datee et documentee dans une issue
avant modification de la regle. La protection est retablie immediatement apres la correction, avec
un lien vers le commit et la revue retrospective.

## Preuve

La configuration active est suivie dans l'issue #97. Toute evolution de la regle doit mettre a jour
ce document et cette issue dans la meme sequence de changement.
