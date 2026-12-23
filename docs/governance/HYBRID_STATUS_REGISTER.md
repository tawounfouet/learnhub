# Registre normatif hybride LearnHub

Date de reconciliation: 19 decembre 2026

Baseline controlee avant R011/R012: `c0477eab82e9444620c0ec3557fdb382dde43a49`

Plan actif: [`HYBRID_REMEDIATION_PLAN.md`](./HYBRID_REMEDIATION_PLAN.md)

Ce fichier est l'unique source de verite pour le statut des constats et actions hybrides. Les
analyses datees ne doivent pas etre utilisees pour inferer un statut courant.

## 1. Vocabulaire

| Statut | Sens |
|---|---|
| `CLOTURE VERIFIE` | Correctif fusionne, tests et preuve disponibles |
| `PARTIEL` | Correctif code present, preuve runtime ou externe manquante |
| `OUVERT` | Ecart actuel non corrige |
| `BLOQUE` | Depend d'un gate ou d'une cible externe non disponible |

## 2. Constats normatifs

| Constat | Statut | Action | Preuve ou reste a faire |
|---|---|---|---|
| LH-HYB-F001 | CLOTURE VERIFIE | R001 | OpenAPI et `schema.d.ts` regeneres et controles dans la CI |
| LH-HYB-F002 | CLOTURE VERIFIE | R002 | Faux succes sans cible refuse, SHA et digest controles |
| LH-HYB-F003 | OUVERT | R013, R015 | Recette reelle non provisionnee, issues #16 et #21 |
| LH-HYB-F004 | CLOTURE VERIFIE | R006 | MFA administrateur obligatoire |
| LH-HYB-F005 | OUVERT | R014, R015 | Qualification operationnelle et decision humaine absentes |
| LH-HYB-F006 | CLOTURE VERIFIE | R003-R005 | Pins, lockfiles, SBOM, checksums et provenance |
| LH-HYB-F007 | CLOTURE VERIFIE | R009 | Couverture HTTP 79,50 % lignes et 70,96 % branches |
| LH-HYB-F008 | CLOTURE VERIFIE | R000, R011 | Baselines et autorite documentaire explicites |
| LH-HYB-F009 | PARTIEL | R000, R012 | Issues requalifiees, activation de la protection suivie par #97 |
| LH-HYB-F010 | CLOTURE VERIFIE | R007 | Sessions par appareil implementees et testees |
| LH-HYB-F011 | PARTIEL | R008, R014 | Code durci, qualification Friendly Captcha reelle suivie par #13 |
| LH-HYB-F012 | CLOTURE VERIFIE | R008 | Cookie, changement de mot de passe et route dev durcis |
| LH-HYB-F013 | CLOTURE VERIFIE | R011 | Source de verite et controles documentaires installes |
| LH-HYB-F014 | OUVERT | R010 | Commentaire et compatibilite des certificats a traiter |
| LH-HYB-F015 | OUVERT | R016 | Wheel k6 a retirer sans reecriture implicite d'historique |
| LH-HYB-F016 | OUVERT | R010 | Globs Tailwind inactifs a retirer |
| LH-HYB-F017 | OUVERT | R010 | Invalidation de cache a cibler progressivement |
| LH-HYB-F022 | CLOTURE VERIFIE | R008 | Proxy et rate limits durcis et testes |

## 3. Actions

| Action | Statut | Preuve principale |
|---|---|---|
| R000 | PARTIEL | #96, protection de branche encore suivie par #97 |
| R001-R002 | CLOTURE VERIFIE | #96 et `docs/evidence/2026-12-19_hybrid_r000_r002.md` |
| R003-R005 | CLOTURE VERIFIE | #99 et #100 |
| R006-R008 | CLOTURE VERIFIE | #101 |
| R009 | CLOTURE VERIFIE | #102 et `docs/operations/HTTP_CLIENT_QUALIFICATION.md` |
| R010 | OUVERT | Dette ciblee non bloquante |
| R011 | CLOTURE VERIFIE | PR de reconciliation documentaire |
| R012 | PARTIEL | Issues reconciliees, protection de `main` encore a activer dans #97 |
| R013-R014 | BLOQUE | Recette reelle a provisionner et qualifier |
| R015 | BLOQUE | Depend de G4 |
| R016 | OUVERT | Retrait du wheel k6 a planifier |

## 4. Gates

| Gate | Statut | Motif |
|---|---|---|
| G0 | PARTIEL | Baseline, registre et issues reconcilies, protection de branche en attente |
| G1 | VALIDE | CI, contrats et build release reels controles |
| G2 | VALIDE | Supply chain reproductible et attestee |
| G3 | PARTIEL | Qualification Friendly Captcha reelle encore attendue |
| G4 | NON VALIDE | Aucune recette reelle qualifiee sur un candidat unique |
| G5 | NON EVALUE | Decision humaine impossible avant G4 |

## 5. Issues ouvertes apres reconciliation

| Issue | Ecart actuel |
|---|---|
| #13 | Qualification Friendly Captcha sur recette reelle |
| #16 | Chemin positif de deploiement sur recette avec concordance URL, SHA et digest |
| #21 | Gate G4: integrations, restauration, rollback, alertes et RTO/RPO |

La production reste interdite tant que G4 puis G5 ne sont pas valides.
