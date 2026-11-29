# ADR 0006 — Le personal brain portable, prouvé par un chief of staff

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Yassine (Founder)
- **Scope:** positionnement, modèle de confiance, feuille de route — voir `docs/specs/personal-brain-vision.md` et `docs/specs/personal-brain-cdc.md`
- **Amende:** [ADR 0004](./0004-kebab-house-showcase.md) (ordre des priorités, clients visés). Le reste de l'ADR 0004 tient : vitrine open source, nom Kebab House, pas de produit hébergé.

## Context

Les quatre phases de l'ADR 0004 sont livrées. Trois constats de novembre 2026 changent l'ordre des priorités :

- Le cas d'usage visé est désormais un **chief of staff personnel** : un agent qui tourne en continu sur un serveur, joignable par messagerie, avec un jeton à lui. Le projet n'a jamais eu ce type de client : tous les clients précédents sont ouverts et surveillés par leur propriétaire.
- L'audit de novembre (`docs/audits/2026-11-audit-technique.md`) a montré un modèle d'autorisation pensé pour un jeton unique. Sa remédiation a fermé les contournements, mais le niveau `full` laisse encore exécuter sans validation tout outil d'écriture qui n'est pas un envoi de message.
- Sur l'instance de référence, le vault et les skills sont peu sollicités ; l'usage réel passe par les outils. Un brain qui ne se remplit pas n'est pas portable.

## Options

| Option | Ce qu'elle donne | Verdict |
| --- | --- | --- |
| Continuer « les skills d'abord » | Une bibliothèque de plus en plus complète pour des clients ouverts à la main | Ne répond pas au cas d'usage |
| Brancher l'agent autonome avec un jeton `full` | Un chief of staff tout de suite | Refusé : un contenu lu peut déclencher une action sans validation |
| Intégrer un runtime précis (Hermes, Claude Code) dans Kebab | Une expérience soignée pour un agent | Refusé : couple le brain à un runtime qui changera |
| **Un contrat de runtime et un modèle de confiance pour agent autonome** | N'importe quel agent permanent peut lire le brain et l'enrichir sans pouvoir le corrompre | **Retenu** |

## Decision

1. **Le chief of staff personnel est le cas d'usage qui arbitre.** Une exigence qui ne sert aucun de ses parcours est reportée.
2. **La confiance passe avant la mémoire, qui passe avant les skills.**
3. **Kebab reste passif.** Pas d'ordonnanceur, pas d'appel de modèle. Le runtime est le bras actif et il est remplaçable.
4. **Deux validations.** Ce qui sort (envois, déjà en place, étendu) et ce qui entre dans le brain (profil, faits, skills : file de propositions).
5. **On restreint les capacités d'un jeton d'agent, on ne cherche pas à détecter l'injection.** Niveau d'accès `assist`, nature de l'effet déclarée par outil, liste d'outils et zones du vault par jeton.
6. **Les standards plutôt que les contournements.** L'extension Skills de MCP est implémentée ; le relais reste pour les clients qui ne la gèrent pas.

## Consequences

- Cinq lots, décrits dans le cahier des charges : garde-fous de l'agent, file de propositions, mémoire factuelle, skills par le protocole, kit chief of staff.
- `read`, `memory` et `full` gardent leur comportement. Tout ce qui est ajouté est facultatif et sans migration.
- Sont reportés : exports Agent Plugins et plugin Claude, miroir Git des skills, recherche par le sens, adaptateurs de moteurs de mémoire, import des mémoires natives.
- Le risque d'exfiltration par un outil de lecture (une URL choisie par un contenu piégé) n'est pas supprimé par ce modèle. Il est réduit par la liste d'outils du jeton et tracé par l'audit ; il est documenté dans `docs/SECURITY.md`.
