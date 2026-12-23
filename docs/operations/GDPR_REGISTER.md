# Registre des activités de traitement (RGPD, article 30)

> **Statut : projet technique, à valider.** Ce registre décrit ce que fait le logiciel. Le responsable de traitement et son conseil juridique doivent valider les bases légales, les durées de conservation et la qualification des prestataires. Les durées marquées « proposée » ne sont pas des décisions juridiques. À tenir à jour à chaque évolution (revue à chaque jalon).

## Responsable de traitement

| | |
| --- | --- |
| Organisme | _à compléter (raison sociale, adresse, SIREN)_ |
| Représentant | _à compléter_ |
| Contact pour les données personnelles | _à compléter (adresse dédiée, par exemple `dpo@<domaine>`)_ |
| Délégué à la protection des données | _à décider (non obligatoire a priori ; à confirmer)_ |

## Traitements

### T1. Comptes et authentification

| | |
| --- | --- |
| Finalité | Créer et gérer le compte, authentifier, sécuriser l'accès |
| Base légale | Exécution du contrat (conditions d'utilisation) |
| Personnes | Apprenants, formateurs, administrateurs |
| Données | Prénom, nom, e-mail, mot de passe (empreinte Argon2id, jamais le mot de passe), fuseau horaire, préférences de communication ; facultatif : photo, biographie, localisation, centres d'intérêt. Sessions : adresse IP, navigateur, dates. Liens d'e-mail : empreinte du jeton, dates |
| Destinataires | Équipe d'administration (droits limités, consultations journalisées) |
| Conservation | Compte : tant qu'il est actif ; à la suppression, anonymisation immédiate. Sessions : 30 jours après expiration ou révocation. Liens d'e-mail : 7 jours après usage ou expiration (purge nocturne, durées proposées). Inactivité prolongée : durée à décider (proposée : 3 ans sans connexion, après avertissement par e-mail) |
| Tables | `users`, `sessions`, `email_tokens` |

### T2. Suivi pédagogique et certificats

| | |
| --- | --- |
| Finalité | Inscriptions aux cours, progression, quiz, temps d'apprentissage, certificats de réussite |
| Base légale | Exécution du contrat |
| Données | Inscriptions, leçons terminées, dernière leçon, minutes par jour (jour local), séries, résultats de quiz, certificats (nom du titulaire, cours, date, code) |
| Destinataires | L'apprenant ; le formateur du cours (progression de ses apprenants) ; toute personne disposant du code d'un certificat (page publique de vérification : nom, cours, date, validité) |
| Conservation | Tant que le compte existe. Minutes par jour : affichées sur les 6 derniers mois, conservées avec le compte (durée à décider). Certificats : conservés après anonymisation pour rester vérifiables, au nom de « Utilisateur supprimé » |
| Tables | `enrollments`, `lesson_progress`, `activity_daily`, `certificates` |

### T3. Communauté

| | |
| --- | --- |
| Finalité | Commentaires des leçons, avis et notes des cours |
| Base légale | Exécution du contrat ; intérêt légitime pour la modération |
| Données | Texte publié, note, date, auteur (nom affiché) |
| Destinataires | Utilisateurs de la plateforme (publication) ; administrateurs (modération) |
| Conservation | Tant que le contenu est en ligne ; à la suppression du compte, contenu conservé sous « Utilisateur supprimé » (à valider). Données d'identification des auteurs de contenus : durée légale à confirmer par le juriste (régime des hébergeurs, LCEN) |
| Tables | `comments`, `course_reviews` |

### T4. Paiements et facturation

| | |
| --- | --- |
| Finalité | Vente des cours payants, remboursements, comptabilité, reversement aux formateurs |
| Base légale | Exécution du contrat ; obligations légales (comptables et fiscales) |
| Données | Montant, TVA, devise, pays de facturation, statut, identifiants Stripe, date de renonciation au délai de rétractation. **Aucune donnée de carte** : saisie et conservée par Stripe |
| Destinataires | Stripe ; administrateurs ; expert-comptable |
| Conservation | 10 ans pour les pièces comptables (proposée, conforme à l'usage comptable ; à valider). Paiements non aboutis : supprimés après 48 heures |
| Tables | `payments` |

### T5. Communications

| | |
| --- | --- |
| Finalité | E-mails de service (vérification d'adresse, mot de passe, achats, certificat) ; notifications dans l'application ; rappels d'apprentissage ; à terme, actualités et promotions |
| Base légale | Exécution du contrat (e-mails de service) ; intérêt légitime avec opposition à tout moment dans les paramètres (rappels, nouveautés des cours suivis) ; consentement (promotions, lettre d'information : désactivées par défaut) |
| Données | E-mail, prénom, contenu du message ; file d'envoi chiffrée (`LH_OUTBOX_ENCRYPTION_KEY`), destinataire conservé sous forme d'empreinte |
| Destinataires | Resend (envoi) |
| Conservation | Notifications lues : 6 mois. File d'envoi : jusqu'à l'envoi, puis expiration. Rappels envoyés : historique technique avec le compte |
| Tables | `notifications`, `learning_reminders`, `notification_outbox` |

### T6. Sécurité, prévention des abus et journal d'audit

| | |
| --- | --- |
| Finalité | Limiter les abus (débit, robots), tracer les actions d'administration, enquêter sur un incident |
| Base légale | Intérêt légitime (sécurité du service) |
| Données | Empreintes des clés de limitation de débit (dérivées de l'adresse IP ou du compte), résultat du contrôle anti-robot (Friendly Captcha, sans cookie) ; journal d'audit : auteur, action, cible, valeurs avant et après |
| Conservation | Limitation de débit : quelques minutes à une heure. Journal d'audit : 12 mois (purge à mettre en place, § Écarts) |
| Tables | `rate_limit_buckets`, `audit_log` |

### T7. Supervision technique

| | |
| --- | --- |
| Finalité | Disponibilité, diagnostic des erreurs, performances |
| Base légale | Intérêt légitime |
| Données | Journaux techniques (chemin modèle de la route, statut, durée, identifiant de requête, sans adresse ni URL réelle) ; erreurs (Sentry, sans cookies, corps, utilisateur ni chaîne de requête) ; traces (OpenTelemetry, requêtes SQL sans valeurs) |
| Destinataires | Équipe technique ; Sentry et le collecteur de traces s'ils sont activés |
| Conservation | Journaux : 90 jours. Sentry et traces : rétention de l'offre souscrite (à fixer au plus à 90 jours) |

### T8. Accompagnement

| | |
| --- | --- |
| Finalité | Suivi d'un apprenant par le formateur d'un cours qu'il suit : objectif, devoirs, travaux rendus, retours, rendez-vous, messages et leur modération |
| Base légale | Exécution du contrat, après acceptation de l'accompagnement par l'élève (à valider) |
| Personnes | Apprenants adultes (majorité attestée à l'acceptation), formateurs |
| Données | Objectif, consignes, échéances, textes et liens rendus, corrections, rendez-vous (objet, horaire, lien de visioconférence externe), messages, signalements (motif et copie du message), dates de lecture. Le tuteur voit la progression dans ses propres cours seulement. Champs libres : ne pas y demander de données sensibles |
| Destinataires | Les deux personnes du lien ; le tuteur perd l'accès dès la fin. Un administrateur lit un message seulement s'il est signalé, et chaque lecture est inscrite au journal d'audit. Le back-office n'affiche que les états et les dates. Les e-mails de notification ne contiennent pas le texte des messages |
| Conservation | Accompagnement en cours, puis 12 mois après sa fin (purge nocturne). Suppression du compte de l'élève : effacement immédiat. Suppression de celui du tuteur : l'élève garde son travail et la conversation. Message supprimé par son auteur : texte effacé aussitôt, sauf la copie d'un message signalé, gardée aussi longtemps que l'accompagnement |
| Tables | `mentorships`, `assignments`, `assignment_submissions`, `appointments`, `mentoring_reminders`, `mentorship_messages`, `message_reports` |

## Sous-traitants

À chaque ligne : contrat de sous-traitance (DPA) à signer ou accepter, et garanties de transfert à vérifier pour toute société hors UE.

| Prestataire | Rôle | Données | Localisation | DPA | Transfert hors UE |
| --- | --- | --- | --- | --- | --- |
| Hetzner Online GmbH | Hébergement des serveurs (production) | Toutes | Allemagne ou Finlande (UE) | À signer | Non |
| Cloudflare | DNS ; stockage R2 des médias et des sauvegardes chiffrées | Fichiers déposés, sauvegardes (chiffrées avant l'envoi) | Compartiments en juridiction UE | À accepter | Société américaine : à vérifier (DPF, clauses contractuelles types) |
| Neon | Base de la recette et des aperçus | Données de test et de recette | AWS Francfort | À accepter | Société américaine : à vérifier |
| Stripe | Paiements | Paiement, coordonnées de facturation | UE (entité irlandaise) | Conditions Stripe | À vérifier. Stripe est responsable de traitement distinct pour une partie de ses traitements (lutte contre la fraude) |
| Resend | Envoi des e-mails | E-mail, prénom, contenu | À vérifier | À accepter | Société américaine : à vérifier |
| Friendly Captcha GmbH | Anti-robot à l'inscription | Signaux techniques du navigateur, sans cookie | Allemagne (UE) | À accepter | Non avec le point d'accès UE (`app_captcha_endpoint: eu`) |
| Sentry (facultatif) | Erreurs | Événements d'erreur expurgés | Région UE à choisir | À accepter | Société américaine : à vérifier |
| Collecteur de traces (facultatif) | Traces | Traces techniques | À choisir dans l'UE | À accepter | Selon le choix |
| Vercel | Front des aperçus de pull request | Aucune donnée réelle (données de démonstration) | Fonctions à Francfort | - | - |

## Droits des personnes

| Droit | Mise en œuvre |
| --- | --- |
| Accès, portabilité | « Télécharger mes données » dans les paramètres (`GET /me/export`, JSON complet) |
| Rectification | Profil et paramètres ; e-mail : par le support (à outiller) |
| Effacement | « Supprimer mon compte » (`DELETE /me`), anonymisation immédiate et irréversible, sessions révoquées |
| Opposition, retrait du consentement | Préférences de communication dans les paramètres ; lien de désinscription dans les e-mails non essentiels (à vérifier à l'arrivée des promotions) |
| Limitation | Suspension du compte par un administrateur |

Délai de réponse : un mois. Toute demande reçue par un autre canal est tracée par l'équipe (registre des demandes à tenir hors du dépôt).

## Cookies et traceurs

Un seul cookie, strictement nécessaire : la session (`lh_session`, HttpOnly, Secure). Le thème est gardé dans le stockage local du navigateur. Aucun outil de mesure d'audience ni de publicité. Le contrôle anti-robot et Sentry n'utilisent pas de cookie. Les vidéos YouTube passent par le domaine `youtube-nocookie.com` et ne se chargent qu'au clic. Pas de bandeau de consentement nécessaire en l'état (à revalider si un outil d'audience est ajouté).

## Sécurité

Voir `docs/SECURITY.md` (revue OWASP ASVS niveau 2) : chiffrement en transit, mots de passe Argon2id, sessions révocables, contrôle d'accès côté serveur, journal d'audit, sauvegardes chiffrées (`docs/operations/BACKUP_RESTORE_RUNBOOK.md`), supervision sans données personnelles (`docs/operations/MONITORING.md`).

## Écarts et actions

| Écart | Action | Statut |
| --- | --- | --- |
| Sessions et liens d'e-mail périmés jamais supprimés | Purge nocturne (30 et 7 jours) | Fait |
| Journal d'audit : 12 mois annoncés, aucune purge | Purge par le propriétaire de la base (le rôle applicatif ne peut pas supprimer) | À faire |
| Comptes inactifs | Décider d'une durée, avertir par e-mail, puis anonymiser | À décider |
| Accompagnements terminés | Purge nocturne 12 mois après la fin | Fait |
| Accompagnement de mineurs | Exclu (majorité déclarée, non vérifiée). Accord parental et cadre dédié requis avant toute ouverture | À décider |
| Minutes par jour | Décider d'une durée de conservation | À décider |
| Contrats de sous-traitance et transferts | Signer ou accepter les DPA, vérifier les garanties | À faire avant la production |
| Analyse d'impact (AIPD) | Probablement non requise (pas de traitement à grande échelle de données sensibles) : à confirmer | À confirmer |
| Mentions d'information | Politique de confidentialité publiée sur le site, renvoyant à ces traitements | À rédiger avec le juriste |
