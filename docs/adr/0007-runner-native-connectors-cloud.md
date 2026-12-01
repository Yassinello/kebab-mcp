# ADR 0007 — Ton assistant partout : le Runner, les connecteurs natifs, un cloud où le cerveau reste chez toi

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Yassine (Founder)
- **Scope:** public visé, packaging du chief of staff, connecteurs du runtime, offre hébergée — voir [`docs/specs/runner-brief.md`](../specs/runner-brief.md)
- **Amende:** [ADR 0004](./0004-kebab-house-showcase.md) (point 1 : « pas de produit hébergé, pas de support non-dev ») et [ADR 0006](./0006-personal-brain-chief-of-staff.md) (option « intégrer un runtime », kit chief of staff). S'appuie sur **Profiles v3**, livré en v0.1.24 ([`profiles-cdc.md`](../specs/profiles-cdc.md)).

## Context

- **Deux implémentations du chief of staff ont divergé.** Le kit du lot E (`docs/examples/chief-of-staff/`) et le déploiement réel du propriétaire (repo privé `Yassinello/captain`, sur Railway) font la même chose. Chacun est en avance sur l'autre : le kit a la projection `CLAUDE.md`, les rituels en skills et l'appareil `assist` ; Captain a la supervision avec alerte, le vocal, le changement de modèle, la continuité et le savoir d'exploitation. Un kit qu'on copie ne reçoit ni les corrections de l'utilisateur ni les évolutions de Kebab.
- **Le public visé change.** On vise des bricoleurs qui ont un abonnement Claude (et souvent ChatGPT), mais ni GitHub ni Vercel. Pour eux, Hermes avec OpenRouter est trop lourd ; Claude est la marche la plus basse.
- **Le connecteur Google de Kebab demande un client OAuth dans Google Cloud Console** (`content/docs/connectors.md`). Pour ce public, c'est une étape qui fait abandonner. Les connecteurs Gmail et Agenda de claude.ai sont déjà branchés chez eux. Captain prouve qu'un Claude Code connecté par `/login` sur un serveur les utilise.
- **Profiles v3 fait de Captain un rôle, pas un logiciel.** Le profil est l'objet central : il porte les instructions, les apps, les comptes et une permission par outil, et son mode (Acts directly, Asks first, Notes only, Read only) en est le point de départ. Chaque client choisit un profil. Le processus toujours allumé n'est donc qu'un client de plus, sur un profil en **Asks first** qui partage les instructions du profil Captain.
- **Une offre hébergée freemium est envisagée un jour**, sans que le propriétaire veuille stocker les données personnelles de ses utilisateurs.

## Decision

1. **Le Runner.** La brique serveur optionnelle s'appelle **Doggybrain Runner** : elle garde ton assistant allumé, joignable sur Telegram, et fait tourner ses rituels (brief, revue). Captain reste le nom par défaut du profil assistant, renommable. Le Runner utilise un second profil, « Captain · Telegram », en Asks first, qui sert les mêmes documents d'instructions et écrit dans le dossier de travail `Captain/`. Dans le cockpit, l'utilisateur voit l'endroit où vit son assistant (« Captain · Telegram ● en ligne »), pas un produit de plus.
2. **Une image publiée, aucun repo chez l'utilisateur.** Le Runner est publié comme image. Il tourne soit dans la même image que Kebab (un service, un volume), soit seul, à côté d'une instance Vercel. Le code est le même ; seule l'adresse de Kebab change. Le contrat ne change pas : le Runner parle à Kebab en MCP avec sa propre clé, rattachée à son profil Asks first (parcours « Connect a client → bot » de Profiles v3). Le runtime reste donc remplaçable (principe 3 de la vision), même s'il est livré dans la même boîte.
3. **Le cockpit pilote le Runner.** Connexion de Claude, appairage Telegram, rituels, modèle, état et journaux se font dans le dashboard, sans terminal. Kebab reste passif : il ne lance aucun modèle de sa propre initiative ; le propriétaire agit depuis sa session admin.
4. **Les connecteurs natifs claude.ai sont le défaut du Runner.** Le garde-fou est celui de Captain, fixé dans l'image : brouillon permis, envoi, suppression et publication refusés en `dontAsk`. Les connecteurs Kebab (Needs approval dans l'Inbox, audit, comptes et permissions par profil) restent l'option avancée. Cible : que le Runner puisse **envoyer** par un connecteur Kebab, ce qui fait passer l'envoi par ta validation dans l'Inbox au lieu de s'arrêter au brouillon.
5. **Le connecteur Kebab de claude.ai est toujours refusé au Runner.** Connecté par `/login`, le Runner hérite des connecteurs du compte, dont Kebab avec la confiance de la connexion claude.ai. Il n'atteint Kebab que par sa clé Asks first.
6. **Kebab Cloud, le jour venu : le cerveau chez l'utilisateur.** Le contenu (notes, faits, About you, skills) vit dans le stockage de l'utilisateur : **Google Drive d'abord**, GitHub pour les profils Obsidian ou techniques. Kebab Cloud ne garde que les réglages, les secrets chiffrés, des journaux à durée courte et un index effaçable. L'auto-hébergement (AGPL) reste complet et documenté.
7. **Le stockage au choix devient un préalable.** Les exigences MST-01 à MST-03 du CDC Mémoire passent avant la recherche par le sens. Un troisième backend, Drive, s'ajoute derrière le même contrat.

## Ce que Kebab Cloud stocke, ou pas

Un serveur MCP doit lire les notes pour répondre : le zéro-connaissance est impossible avec un assistant qui travaille quand l'utilisateur n'est pas là. On choisit ce qu'on **stocke**, pas ce qu'on **traite** à la requête.

| Compartiment                                        | Sensibilité                        | Kebab Cloud                                                                                                 |
| --------------------------------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Contenu : notes, faits `Memory/`, About you, skills | La plus forte, le plus gros        | **Non stocké** : dans le Drive ou le dépôt de l'utilisateur                                                 |
| Réglages : profils, connexions, budgets             | Faible                             | Stocké                                                                                                      |
| Secrets : jetons de connecteurs, clés               | La plus dangereuse en cas de fuite | Stocké chiffré. Réduit au minimum : avec les connecteurs natifs, claude.ai garde les jetons Gmail et Agenda |
| Journaux : audit, propositions, aperçus d'envoi     | Personnelle (extraits)             | Durée courte, effaçable                                                                                     |
| Index de recherche par le sens                      | Donnée dérivée du contenu          | Cloisonné par utilisateur, effaçable, reconstructible ; éventuellement réservé à l'offre payante            |

## Options

| Option                                                                | Verdict                                                                                      |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Garder le kit à copier, plus un repo d'overlay par utilisateur        | Écartée : deux repos, divergence garantie, inaccessible sans GitHub                          |
| Hermes avec OpenRouter comme runtime de référence                     | Écartée pour ce public : trop de pièces ; reste le second runtime documenté                  |
| Tout faire passer par les connecteurs Kebab                           | Écartée comme défaut : client OAuth Google à créer ; gardée en option avancée                |
| Cloud en SaaS classique (une base pour tous)                          | Écartée : stocke exactement ce que le propriétaire ne veut pas stocker                       |
| Cloud qui déploie chez l'utilisateur (Railway ou Vercel via leur API) | Gardée en réserve : rien de stocké, mais un compte d'hébergeur et un coût pour l'utilisateur |
| **Runner en image, connecteurs natifs, cerveau chez l'utilisateur**   | **Retenue**                                                                                  |

## Consequences

- **Le pitch « assistant personnel » existe dès le palier 1** (Vercel, gratuit) : Captain vit dans Claude et ChatGPT. Le Runner n'ajoute que Telegram et les rituels.
- **Le Runner remplace le kit `docs/examples/chief-of-staff/`** et reprend ce que Captain a appris en production (liste dans le brief). Le repo `captain` du propriétaire disparaît : ce qu'il a de personnel va dans le contexte du profil Captain.
- **Avec les connecteurs natifs, Kebab ne voit plus ces actions.** Les permissions par outil, Needs approval, les comptes par profil et l'audit ne s'appliquent qu'aux connecteurs Kebab ; pour les connecteurs natifs, la règle « bonne adresse » est une consigne dans la projection. C'est dit dans l'interface et dans `docs/SECURITY.md`.
- **L'abonnement Claude n'est utilisé que par son propriétaire, sur son serveur.** Kebab Cloud ne fera pas tourner l'abonnement Claude de tiers : un Runner hébergé utilisera la clé API de l'utilisateur (à confirmer dans les conditions d'Anthropic avant toute offre).
- **Au sens du RGPD, Kebab Cloud reste sous-traitant**, puisqu'il traite les données en transit, même sans les stocker.
- **Licence.** L'AGPL protège l'offre hébergée contre un concurrent qui hébergerait Kebab. Garder la possibilité de changer de licence suppose un accord de contributeur (CLA) pour les contributions extérieures.
- **Les autres documents à amender**, dans leur propre branche (fait le 01/12/2026 pour la règle 5 dans `docs/SECURITY.md` §3e, la phrase de la recette T3 dans `docs/CHIEF-OF-STAFF.md`, et la vision §3 et §5 ; restent le CDC Mémoire et le CDC Profiles) :
  - CDC Profiles : plus de « type de connexion » à ajouter (v3 n'en a pas) ; le Runner est un client d'un profil Asks first. Reste à inscrire la règle 5 ci-dessus dans `docs/SECURITY.md` §3e ;
  - CDC Mémoire : backend Drive, et MST-01 à MST-03 avant MSR ;
  - CDC Sobriété : la phrase « Captain n'a pas accès aux connecteurs du compte claude.ai (recette T3) » n'est vraie qu'avec `setup-token`, pas avec `/login` ;
  - vision du personal brain : le public (§3) et « pas d'hébergement pour des tiers » (§5).
