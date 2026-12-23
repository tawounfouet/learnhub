# Plan actif de remediation hybride LearnHub

Date d'activation: 19 decembre 2026

Baseline de depart: `1644ef161cfa8cf6d2abd7e486198165533212fe`

Baseline courante a l'ouverture de R011/R012: `c0477eab82e9444620c0ec3557fdb382dde43a49`

Statut de release: **NO-GO production tant que G4 et G5 ne sont pas valides**

## 1. Autorite

Ce document est le plan de remediation actif. Les statuts normatifs sont tenus uniquement dans
[`HYBRID_STATUS_REGISTER.md`](./HYBRID_STATUS_REGISTER.md).

Les documents racine `CODEBASE_ANALYSIS.md`, `ANALYSE_CRITIQUE.md` et
`RECOMMANDATIONS.md` sont des analyses datees. Ils conservent leur valeur historique, mais ne
definissent ni le statut courant d'un constat, ni une autorisation de release.

## 2. Gates

| Gate | Objet | Condition |
|---|---|---|
| G0 | Baseline et gouvernance | Baseline, registre, issues et protection de `main` reconcilies |
| G1 | CI et contrats | CI verte, OpenAPI et types controles, release mock refusee |
| G2 | Reproductibilite | Actions, outils, images, providers, SBOM et provenance verrouilles |
| G3 | Securite | MFA admin, sessions et authentification durcis, controles runtime qualifies |
| G4 | Recette reelle | Meme candidat deploye et exerce avec integrations, restauration et rollback |
| G5 | Decision humaine | Dossier complet et decision GO, GO CONDITIONNEL ou NO-GO datee |

Un gate ne peut pas etre contourne par un score ou un succes partiel.

## 3. Lots actifs

| Lot | Actions | Finalite |
|---|---|---|
| 0 | R000 | Baseline et pilotage |
| 1 | R001-R002 | Verite de la CI et du deploiement |
| 2 | R003-R005, R016 | Supply chain et reproductibilite |
| 3 | R006-R008 | Securite avant production |
| 4 | R009-R012 | Tests, documentation, issues et dette ciblee |
| 5 | R013-R014 | Recette reelle et qualification operationnelle |
| 6 | R015 | Decision humaine de release |

## 4. Regles de cloture

Une action est terminee uniquement si:

- le correctif est fusionne;
- ses tests pertinents sont verts;
- la CI est verte sur le SHA fusionne;
- sa preuve est liee dans le registre;
- les documents normatifs sont alignes;
- aucun secret n'apparait dans les preuves;
- toute validation humaine requise est datee.

Une CI verte ne constitue pas une preuve de deploiement. Une topologie declaree ne constitue pas une
recette provisionnee. Le GO production reste une decision humaine apres validation de G4.
