# 0011. Le tuteur est un formateur existant, sans rôle nouveau

- **Statut** : Accepté
- **Date** : 2026-12-23
- **Liens** : [`API.md`](../API.md) (section 6), [`DATA_MODEL.md`](../DATA_MODEL.md) (section « Accompagnement »), [`GDPR_REGISTER.md`](../operations/GDPR_REGISTER.md) (T8)

## Contexte

LearnHub ajoute un accompagnement individuel : un tuteur suit un élève et lui confie des devoirs. La plateforme connaît trois rôles exclusifs (`learner`, `instructor`, `admin`), et un formateur voit déjà les apprenants inscrits à ses cours. Il faut décider qui peut être tuteur, et de qui.

## Décision

Le tuteur est un formateur (ou un administrateur qui enseigne). Il propose l'accompagnement à un apprenant inscrit à l'un de ses cours ; rien ne commence sans l'accord de l'élève, qui atteste être majeur. Le lien est une donnée (`mentorships`), pas un rôle.

## Conséquences

- Ni rôle ni écran d'administration en plus ; les contrôles d'accès existants (`InstructorAuth`) s'appliquent.
- Le tuteur n'accède à aucune donnée qu'il ne voyait déjà, hormis les devoirs du lien.
- Un bénévole qui n'enseigne aucun cours ne peut pas être tuteur.
- Un changement de rôle ferme les accompagnements ouverts.
- La majorité est déclarée, pas vérifiée.

## Options écartées

- **Rôle `tutor`** : les rôles sont exclusifs, un formateur ne pourrait pas être tuteur sans passer à des rôles multiples ; il faudrait aussi recruter, vérifier et administrer ces comptes.
- **Tuteur choisi librement parmi les comptes** : expose l'annuaire des utilisateurs et ouvre la porte aux sollicitations non voulues.
- **Mineurs dès la première version** : demande l'accord parental et un cadre de protection dédié.

## Réviser cette décision si…

- des bénévoles sans cours doivent accompagner des élèves ;
- l'accompagnement s'ouvre aux mineurs ;
- un élève doit pouvoir demander lui-même un tuteur.
