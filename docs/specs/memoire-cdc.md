# Cahier des charges — Mémoire : stockage au choix, recherche par le sens

> Statut : **rédigé**, à lancer après le lot « Simplifier ». Base : `main` @ `f02a950` (v0.1.21).
> Origine : retour du propriétaire — « une zone de stockage Git ou Obsidian, ce qui suppose de pouvoir choisir le repo, et choisir par-dessus une techno pour la recherche (natif Kebab vs Mem0…) » ; « pourquoi pas choisir dans l'UI ? » ; « j'ai du mal à imaginer que notre système maison soit au niveau de Mem0 ou Honcho ».

## 0. En bref

1. **Le stockage se choisit dans l'interface** : base Kebab (Upstash) ou dépôt GitHub (lisible dans Obsidian avec obsidian-git). Jeton et dépôt saisis dans le dashboard, gardés dans la base comme les autres identifiants (`src/core/credential-store.ts`). Plus de variable d'environnement ni de redéploiement.
2. **Changer de stockage ne perd rien** : copie dans les deux sens, avec un rapport avant d'écrire.
3. **La recherche devient hybride** : mots-clés (l'existant) + sens (embeddings multilingues) dans Upstash. Les notes Markdown restent la seule source ; l'index se reconstruit depuis elles.
4. **Un contrat de moteur** permet de brancher Mem0 en option. On garde le moteur qui gagne sur un jeu de test difficile, pas sur la réputation.
5. **On mesure avant et après** : un jeu de 60 questions où la réponse ne partage pas les mots de la question (paraphrases, français/anglais), plus les 20 vraies questions du propriétaire.

## 1. Ce qui existe

| Sujet               | Aujourd'hui                                                                                                                    | Référence                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| Stockage            | KV (défaut) ou GitHub si `GITHUB_PAT` et `GITHUB_REPO` sont des variables d'environnement ; forçable par `KEBAB_VAULT_BACKEND` | `src/connectors/vault/lib/select.ts`                                                   |
| Changer de stockage | Import GitHub → KV seulement, depuis le panneau du vault                                                                       | `src/connectors/vault/lib/import-github.ts`, `app/config/tabs/vault-backend-panel.tsx` |
| Recherche           | Mots-clés classés (accents, mots vides, racines légères) ; GitHub passe par la recherche de code de GitHub                     | `src/connectors/vault/lib/search-rank.ts`, `github.ts`                                 |
| Faits               | `Memory/` au format Basic Memory, `memory_remember` / `memory_recall` / `memory_forget`                                        | `src/connectors/memory/`                                                               |
| Évaluation          | 20 questions sur un vault d'exemple, rappel@5 = 20/20                                                                          | `tests/evals/recall/`                                                                  |

Sur l'instance du propriétaire, aucune variable GitHub n'est définie sur Vercel : la mémoire vit dans Upstash.

## 2. Ce qu'on retient de Mem0 et Honcho

| Capacité                              | Mem0                                          | Honcho                                | Pertinent pour Kebab ?                                                                          |
| ------------------------------------- | --------------------------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Extraire des faits d'une conversation | Oui (une passe, ajout seul depuis avril 2026) | —                                     | **Non** : Kebab ne voit pas les conversations ; l'agent décide quoi retenir (`memory_remember`) |
| Dédoublonner, oublier                 | À la charge de l'appelant depuis avril 2026   | —                                     | Déjà fait par Kebab (doublon exact, `replaces`, `memory_forget`)                                |
| Retrouver par le sens                 | Oui (vecteurs + entités)                      | —                                     | **Oui : c'est ce qui manque**                                                                   |
| Modèle de l'utilisateur appris        | —                                             | Oui, à partir de flux de conversation | Plus tard, pour un assistant qui a ses conversations (Captain) ; hors de ce lot                 |
| Données lisibles à la main            | Non                                           | Non                                   | Kebab garde le Markdown comme source                                                            |

Conclusion : on construit la recherche par le sens, on ne reconstruit pas Mem0. Mem0 reste branchable pour comparaison.

## 3. Exigences

### 3.1 Stockage au choix

| ID     | P.  | Exigence                                                                                                                                                                                                                                                                                                                                | Critères d'acceptation                                                                                                                       |
| ------ | --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| MST-01 | M   | Le choix du stockage est un réglage de l'instance, lu par `select.ts` avant les variables d'environnement (qui restent prioritaires si elles sont définies, pour ne casser aucune instance).                                                                                                                                            | Tests : réglage seul ; variable seule (inchangé) ; les deux (la variable gagne et l'écran le dit).                                           |
| MST-02 | M   | Écran **Memory → Storage** : « Base Kebab » ou « Dépôt GitHub ». Pour GitHub : coller un jeton (fine-grained, `contents: read/write` sur un dépôt), choisir le dépôt dans la liste renvoyée par l'API GitHub, choisir un dossier racine facultatif, tester l'accès. Le jeton est gardé par le magasin d'identifiants, jamais réaffiché. | Tests de la route (jeton invalide, dépôt sans droit d'écriture, succès) ; test UI ; 0 violation axe ; pas de défilement horizontal à 390 px. |
| MST-03 | M   | **Changer de stockage** : l'écran calcule d'abord un rapport (notes à copier, conflits, taille) puis copie dans le sens choisi (KV → GitHub ou GitHub → KV), sans rien supprimer à la source. En cas de conflit, la version la plus récente gagne et l'autre est gardée sous `Conflicts/<date>/`.                                       | Tests : copie dans les deux sens, conflit, interruption puis reprise.                                                                        |
| MST-04 | S   | Aide Obsidian intégrée : trois étapes (cloner le dépôt, installer obsidian-git, régler la synchro) et l'avertissement que Kebab et Obsidian écrivent dans le même dépôt (le contrôle de version existant évite les écrasements).                                                                                                        | Relecture.                                                                                                                                   |
| MST-05 | S   | Écritures GitHub groupées : un cache d'écriture dans la base et un commit groupé toutes les 5 minutes, **seulement si** l'audit montre plus de 50 commits par jour ou des conflits 409. Sinon, reporté.                                                                                                                                 | Décision écrite dans le rapport de fin de lot.                                                                                               |

### 3.2 Recherche

| ID      | P.  | Exigence                                                                                                                                                                                                                                                                                                                                                                                                                                                | Critères d'acceptation                                                                                                                                                 |
| ------- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MSR-00  | M   | **Jeu de test difficile** dans `tests/evals/recall-hard/` : 60 questions sur le vault d'exemple enrichi (80 notes), dont un tiers en paraphrase, un tiers en français pour des notes en anglais et inversement, un tiers sans mot commun avec la note. Mesure : rappel@5 et MRR. Le mode instance réelle accepte un fichier de questions local.                                                                                                         | La mesure du moteur actuel est faite et écrite **avant** tout autre changement.                                                                                        |
| MSR-01  | M   | **Contrat de moteur** (`src/connectors/memory/lib/engines/`) : `index(note)`, `remove(path)`, `search(query, {k, readZones})`, `reindex()`, `capabilities`. Le moteur n'est jamais la source : toute écriture va d'abord dans le stockage, puis dans le moteur.                                                                                                                                                                                         | Tests de contrat communs à tous les moteurs.                                                                                                                           |
| MSR-02  | M   | **Moteur hybride natif** : mots-clés (existant) + vecteurs dans Upstash Vector, avec un modèle d'embedding multilingue. Fusion des deux classements (Reciprocal Rank Fusion). Le découpage suit les faits pour `Memory/` (un fait = un vecteur) et les paragraphes pour les notes. Indexation après chaque écriture, en arrière-plan.                                                                                                                   | Sur MSR-00 : rappel@5 ≥ 0,85 et au moins +25 points sur le moteur actuel. Tests de cloisonnement : un vecteur hors des zones de lecture du jeton n'est jamais renvoyé. |
| MSR-02a | M   | **Choix du fournisseur d'embedding**, tranché sur MSR-00 entre deux candidats (voir `docs/research/2026-11-memory-engines.md`) : `bge-m3` via Cloudflare Workers AI (multilingue, ~0,012 $/M tokens, palier gratuit quotidien) et `openai/text-embedding-3-small` hébergé par Upstash Vector (un seul fournisseur). Upstash n'offre plus de modèle BGE pour les nouveaux index. Si l'écart est inférieur à 3 points de rappel@5, on garde Upstash seul. | Note de décision avec les chiffres, le coût et la latence p95 depuis Vercel.                                                                                           |
| MSR-03  | M   | `memory_recall` et `vault_search` passent par le moteur choisi ; repli automatique sur les mots-clés si le moteur est indisponible, signalé dans la réponse.                                                                                                                                                                                                                                                                                            | Tests : moteur en panne ⇒ résultats par mots-clés + mention.                                                                                                           |
| MSR-04  | M   | **Réindexation** depuis le stockage, depuis l'écran et après un changement de stockage ; progression visible ; idempotente.                                                                                                                                                                                                                                                                                                                             | Test : index vidé puis reconstruit ⇒ mêmes résultats.                                                                                                                  |
| MSR-05  | S   | **Adaptateur Mem0** (API ou instance auto-hébergée) derrière le même contrat : les faits validés de `Memory/` sont poussés vers Mem0, la recherche l'interroge, les ids Mem0 sont gardés pour l'oubli. Clé saisie dans le dashboard.                                                                                                                                                                                                                    | Mesuré sur MSR-00 à côté du moteur natif ; résultat écrit.                                                                                                             |
| MSR-06  | M   | Écran **Memory → Search** : moteur actif, état de l'index (notes indexées, dernière mise à jour), bouton « Réindexer », choix du moteur parmi ceux configurés, et les scores du dernier passage de l'évaluation.                                                                                                                                                                                                                                        | Test UI.                                                                                                                                                               |

## 4. Règles de sûreté

- Les identifiants (jeton GitHub, clé d'embedding, clé Mem0) passent par le magasin d'identifiants et sont exclus des exports, comme les autres.
- Un moteur externe (API d'embedding, Mem0) reçoit le texte des notes : l'écran le dit clairement avant activation. Les notes sous `Agents/` et les notes marquées `provenance: external` sont indexées mais ne remontent que pour les jetons qui ont le droit de les lire.
- Les zones de lecture du lot A s'appliquent au résultat du moteur, pas seulement aux mots-clés.

## 5. Ordre

1. MSR-00 (mesurer l'existant) et MST-01/02 (stockage dans l'UI), en parallèle.
2. MSR-01, MSR-02a puis MSR-02, MSR-03, MSR-04.
3. MST-03 (changer de stockage), MSR-06.
4. MSR-05 (Mem0) et MST-05 si les chiffres le justifient.

Taille : L. Deux PR : « stockage » puis « recherche ».

## 6. Ce qu'il faut du propriétaire

- **Les 20 vraies questions** (et la note où se trouve la réponse), pour le mode instance réelle de l'évaluation.
- Le dépôt GitHub à utiliser s'il veut passer sur Git et Obsidian.
- L'accord pour envoyer le texte des notes à un fournisseur d'embedding (ou le choix d'un modèle hébergé dans Upstash si l'option existe).
