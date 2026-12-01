# Cahier des charges — Mémoire (v2) : d'abord retrouver, ensuite choisir où ranger

> Statut : **v2** (30/11/2026). Lot 1 livré (§8–9), lot 2 livré (§10). Base : `main` @ v0.1.24. Remplace la v1 (historique git).
> Décisions : ADR 0007 point 7 (stockage avant recherche) est **inversé** à la demande du propriétaire, le 30/11 : on livre d'abord la recherche (lot 1), puis le stockage au choix avec Drive (lot 2).
> Benchmark des fournisseurs : [`docs/research/2026-11-embeddings-benchmark.md`](../research/2026-11-embeddings-benchmark.md).

## Décisions du propriétaire (30/11/2026)

1. **Fournisseur par défaut** : les embeddings hébergés par Upstash (aucun compte en plus) ; bge-m3 ou Qwen3 sur Cloudflare seulement s'ils gagnent le bake-off d'au moins 2 questions en langue croisée, sans plus de faux positifs. Le moteur reste branchable : une instance sans Upstash Vector (image Railway, base sur fichier) utilise l'index par mots seul, ou un fournisseur avec clé.
2. **Sens sur demande** : l'index par mots est toujours actif (local) ; la recherche par le sens s'active d'un clic, après un écran qui dit qui reçoit le texte.
3. **Tout le vault est indexé**, `Raw/` compris ; contenu externe et notes d'agent restent marqués.
4. **« Nothing relevant found »** plus au plus 3 faibles pistes marquées comme telles.
5. **Synchro Obsidian** : au plus une fois par heure, plus le bouton Réindexer.
6. **Mem0** : plus tard, seulement si un utilisateur le demande.

## 0. En bref

1. **La recherche actuelle rate 4 questions sur 10** sur le vault réel du propriétaire. La cause principale est un défaut, pas une limite du « sans IA » : sur un vault GitHub, seuls les **20 premiers fichiers** du dépôt sont lus ; les autres ne sont cherchés que par leur nom.
2. **Lot 1 — Recherche v1** : un index tenu par Doggybrain (mots-clés classés sur tout le contenu + sens multilingue), un seuil « rien trouvé », des passages plutôt que des notes entières. Objectif : R@5 ≥ 85 %, MRR ≥ 0,70.
3. **Lot 2 — Stockage au choix** (KV, GitHub, Google Drive) dans l'interface, avec copie d'un stockage à l'autre.
4. **Mem0 n'est pas le plan A.** Doggybrain garde ses notes en Markdown et sa propre recherche. Mem0 reste un adaptateur possible plus tard, comparé sur le même test.

## 1. La mesure de départ

Test du 30/11/2026 : 30 vraies questions, posées par Claude Desktop via `vault_search` (texte exact, 10 résultats).

| Périmètre | n   | R@1    | R@5   | R@10  | MRR  |
| --------- | --- | ------ | ----- | ----- | ---- |
| Global    | 25  | 28 %   | 60 %  | 68 %  | 0,38 |
| fr        | 8   | 25 %   | 75 %  | 75 %  | 0,39 |
| en        | 1   | 100 %  | 100 % | 100 % | 1,00 |
| fr→en     | 8   | 12,5 % | 50 %  | 50 %  | 0,24 |
| en→fr     | 8   | 37,5 % | 50 %  | 75 %  | 0,44 |

Questions sans réponse : 4 sur 5 renvoient quand même des résultats.

### Diagnostic (lu dans le code)

| Constat                                                   | Cause                                                                                                                                                                                                                | Fichier                                                                     |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `competitive-landscape.md` en tête sur 12 requêtes sur 30 | La recherche de code de GitHub ne répond pas sur ce dépôt, le repli lit le contenu de **20 fichiers seulement**, dans l'ordre alphabétique de l'arbre. Les notes de `Projects/cadens/` sont parmi les premières lues | `src/connectors/vault/lib/github.ts` (`treeGrep`, `MAX_CONTENT_READS = 20`) |
| Résultats « parce que le mot est dans le nom du fichier » | Au-delà des 20, seul le nom compte                                                                                                                                                                                   | idem                                                                        |
| fr→en à 50 %                                              | Mots exacts, aucune notion de sens ni de langue                                                                                                                                                                      | `search-rank.ts`                                                            |
| Jamais « rien trouvé »                                    | Un seul mot commun suffit ; aucun seuil                                                                                                                                                                              | idem                                                                        |
| Lent et coûteux                                           | Chaque recherche relit l'arbre et 20 fichiers par l'API GitHub                                                                                                                                                       | idem                                                                        |

Conclusion : un index lexical complet corrige déjà une grande partie des échecs en même langue ; le sens est nécessaire pour la langue croisée et les paraphrases.

## 2. De quoi on parle (pédagogie)

- **Recherche par mots-clés** : on compte les mots communs entre la question et la note, en pondérant les mots rares (BM25). Rapide, gratuit, exact sur les noms propres (« Seán », « Belacom »), aveugle aux synonymes et aux traductions.
- **Recherche par le sens (embeddings)** : un modèle transforme chaque passage en une liste de nombres (un vecteur) qui résume son sens ; la question aussi. On cherche les vecteurs proches. « Combien de jours par semaine » retrouve « two days a week ». Un modèle **multilingue** place le français et l'anglais dans le même espace.
- **Hybride** : on fait les deux et on fusionne les classements (Reciprocal Rank Fusion). C'est l'état de l'art pour un corpus personnel : les noms propres par les mots, le reste par le sens.
- **Fournisseur d'embedding** : le service qui calcule les vecteurs. Il **reçoit le texte des notes** au moment de l'indexation et le texte des questions à chaque recherche. C'est le seul point où le contenu sort de chez l'utilisateur.
- **Base de vecteurs** : là où les vecteurs sont rangés (Upstash Vector, de la même famille que la base Upstash déjà utilisée).
- **Et Mem0 ?** Mem0 est une **couche mémoire** complète : un LLM lit les conversations, en extrait des faits, les dédoublonne et les range dans sa propre base, avec sa recherche par le sens. C'est utile quand on ne garde pas soi-même ses notes. Doggybrain a déjà ses notes (Markdown) et ses faits (`Memory/`, propositions validées par le propriétaire) : il lui manque **la recherche**, pas l'extraction. La « solution native » de ce CDC est donc la recherche hybride ci-dessus ; Mem0 devient une option, pas un prérequis.

## 3. Lot 1 — Recherche v1

| ID     | P.  | Exigence                                                                                                                                                                                                                                                                                             | Critères d'acceptation                                                                                                         |
| ------ | --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| MSR-00 | M   | **Mesure** : le script `tests/evals/recall/vault-search-eval.mjs` et le prompt « Claude Desktop » donnent R@1/5/10, MRR, et les négatifs. Un jeu public difficile (60 questions, vault d'exemple bilingue) tourne en CI.                                                                             | Baseline écrite (§1) ; le jeu CI mesure le moteur actuel avant tout changement.                                                |
| MSR-01 | M   | **Index lexical complet**, tenu par Doggybrain dans la base (KV), pour les trois stockages : chaque note découpée en passages (titres, paragraphes, ≤ ~400 mots), BM25 avec accents et racines (FR/EN), bonus modéré pour le titre et le chemin. Plus aucune lecture de l'API GitHub à la recherche. | Sur le jeu CI : aucune note ignorée ; latence p95 < 300 ms sur 5 000 notes ; test « note n° 4 000 retrouvée par son contenu ». |
| MSR-02 | M   | **Synchronisation de l'index** : à chaque écriture par Doggybrain, et pour les notes modifiées hors de Doggybrain (Obsidian → GitHub) : comparaison des SHA de l'arbre GitHub au plus une fois par heure, déclenchée par une recherche ou une tâche planifiée, et un bouton « Réindexer ».           | Test : note modifiée directement sur GitHub retrouvée après la synchro ; réindexation complète idempotente.                    |
| MSR-03 | M   | **Sens multilingue** : vecteurs des passages dans Upstash Vector, fournisseur choisi au §5 (bake-off), activable dans l'interface après un écran qui dit quel service reçoit le texte. Sans fournisseur configuré : lexical seul, sans erreur.                                                       | Tests de contrat du moteur ; panne du fournisseur ⇒ repli lexical signalé dans la réponse.                                     |
| MSR-04 | M   | **Fusion** (RRF) et **seuil** : en dessous d'un score calibré sur le jeu CI, la réponse dit « Nothing relevant found » et liste au plus 3 « faibles pistes » marquées comme telles.                                                                                                                  | Sur tes 5 questions sans réponse : ≤ 1 renvoie un résultat au-dessus du seuil ; aucune perte de R@5.                           |
| MSR-05 | M   | **Passages** : `vault_search` renvoie pour chaque note le meilleur passage (≤ 600 caractères) et son titre de section, en plus du chemin. Format additif, rétrocompatible. `memory_recall` passe par le même moteur pour `Memory/`.                                                                  | Test de contrat ; tokens par réponse réduits (mesure avant/après).                                                             |
| MSR-06 | M   | **Cloisonnement** : les zones de lecture du profil (Profiles v3) s'appliquent aux résultats du moteur, passages et vecteurs compris ; les notes `provenance: external` et celles d'un agent gardent leur encadrement.                                                                                | Test : un passage hors zone n'est jamais renvoyé, ni compté.                                                                   |
| MSR-07 | M   | **Écran Memory → Search** : moteur actif (lexical / hybride), fournisseur, notes et passages indexés, dernière synchro, bouton Réindexer, coût estimé du mois, et les chiffres du dernier test.                                                                                                      | Test UI ; 0 violation axe ; 390 px.                                                                                            |
| MSR-08 | S   | **Bake-off** des 2–3 finalistes du benchmark sur les 30 questions réelles, en local chez le propriétaire (script, rien ne sort hors des fournisseurs testés), note de décision avec qualité, prix, latence.                                                                                          | Note de décision commitée (chiffres seulement).                                                                                |

Objectif du lot : **R@5 ≥ 85 %, MRR ≥ 0,70, fr→en R@5 ≥ 75 %**, sur tes 30 questions, sans régression sur le jeu CI.

Hors lot 1 : changer de stockage, Drive, Mem0, réponses générées (le client IA rédige la réponse ; Doggybrain fournit les passages).

## 4. Lot 2 — Stockage au choix (repris de la v1, avec Drive)

| ID     | P.  | Exigence                                                                                                                                                                            |
| ------ | --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MST-01 | M   | Le choix du stockage est un réglage de l'instance (les variables d'environnement restent prioritaires, et l'écran le dit).                                                          |
| MST-02 | M   | Écran **Memory → Storage** : base Doggybrain, dépôt GitHub (jeton, dépôt, dossier, test d'accès) ou **Google Drive** (OAuth, dossier). Identifiants dans le magasin d'identifiants. |
| MST-03 | M   | Changer de stockage : rapport puis copie dans le sens choisi, sans suppression ; conflits gardés sous `Conflicts/<date>/`.                                                          |
| MST-04 | S   | Aide Obsidian (dépôt + obsidian-git) et Drive (dossier synchronisé).                                                                                                                |
| MST-05 | S   | Écritures GitHub groupées, seulement si l'audit montre > 50 commits par jour ou des conflits.                                                                                       |

Le lot 1 rend le lot 2 plus simple : la recherche ne dépend plus du stockage, seulement de l'index.

## 5. Le choix du fournisseur

Voir le benchmark. Critères, dans l'ordre : qualité FR↔EN sur tes questions ; ce que le fournisseur fait du texte (rétention, entraînement, région) ; zéro compte en plus si possible ; coût (≈ 0 à cette échelle) ; latence depuis Vercel ; facilité de changer plus tard (réindexer = recalculer tous les vecteurs, quelques minutes et quelques centimes).

## 6. Règles de sûreté

- Les identifiants du fournisseur passent par le magasin d'identifiants, exclus des exports.
- L'écran d'activation dit, avant tout envoi : quel service reçoit le texte, quand (indexation, questions), et sa politique de conservation.
- L'index est une donnée dérivée : effaçable et reconstructible depuis les notes, jamais exporté comme source.

## 7. Ordre et taille

1. MSR-00 (jeu CI) et MSR-01 (index lexical) — S/M, sans fournisseur, gain immédiat.
2. MSR-08 (bake-off) puis MSR-03, MSR-04 — M.
3. MSR-02, MSR-05, MSR-06, MSR-07 — M.
4. Re-mesure avec le prompt Claude Desktop ; publication.
5. Lot 2.

Une PR par étape 1–3, chacune publiable seule.

## 8. Réalisation — étape 1 (MSR-00, MSR-01, MSR-02)

- **Contrat des moteurs** : `src/connectors/vault/lib/search/types.ts` (`SearchEngine` : `index`, `remove`, `search(query, {k, folder, readZones})`, `status`, `reindex`; `Passage` : chemin, titre de section, texte, position). Les passages viennent tous du même découpage (`chunk.ts`), pour que le futur moteur vectoriel (MSR-03) indexe les mêmes morceaux ; la fusion RRF est prête (`fusion.ts`).
- **Index lexical** (`lexical.ts`) dans la base KV du locataire, préfixe `vsearch:` (donnée dérivée : hors exports et sauvegardes) :
  - `vsearch:meta` — génération en service, nombre de notes, passages, longueur totale ;
  - `vsearch:g:<gen>:t:<s>` — postings BM25 répartis par hachage du terme (8 à 2 048 clés, ~32 Ko en moyenne ; écarts en base 36, ~3 octets par posting), immuables ;
  - `vsearch:g:<gen>:n:<c>` — lignes des notes (chemin, SHA, titre, longueurs des passages, provenance, agent), 500 par clé ; `vsearch:g:<gen>:v:<c>` — vocabulaire trié (préfixes) ;
  - `vsearch:d:<sha>` — passages d'une version de note, adressés par SHA de blob (un renommage ne relit rien) ;
  - `vsearch:delta` — écritures depuis la génération, repliées dans une nouvelle génération au-delà de 200 notes ou 400 Ko ;
  - `vsearch:job*` — réindexation reprenable (curseur, liste des notes) ; verrous `SET NX` avec TTL.
- **Recherche** : 2 à 4 allers-retours KV, aucun appel GitHub. Mesure (corpus synthétique de 5 000 notes / 20 000 passages, 5 ms par aller-retour) : p95 ≈ 70–80 ms à froid comme à chaud ; index ≈ 17,7 Mo dont 12,5 Mo de passages, plus grande valeur 95 Ko.
- **Synchronisation** : chaque écriture, ajout, déplacement ou suppression passe par `getVaultBackend()`, qui met l'index à jour ; les notes modifiées hors de Doggybrain sont retrouvées en comparant les SHA de l'arbre (GitHub) ou de l'index du coffre (KV) au plus une fois par heure, en tâche de fond après une recherche. Réindexation complète : `POST /api/admin/vault/reindex` (session navigateur), reprenable et idempotente ; la lecture initiale d'un dépôt GitHub se fait par blobs, 6 en parallèle, et s'arrête quand le quota descend sous 200 requêtes.
- **Mesure** : voir `tests/evals/recall/README.md` (jeu bilingue de 62 notes et 103 questions).

## 9. Réalisation — étape 2 (MSR-03, MSR-04, MSR-07, MSR-08)

État des exigences : MSR-00, 01, 02 **livrées** (étape 1) ; MSR-03 **livrée** (moteur et deux fournisseurs ; le choix définitif attend le bake-off du propriétaire) ; MSR-04 **livrée** (fusion RRF, seuil calibré sur le jeu CI) ; MSR-05 **livrée** (passages de l'index lexical et des vecteurs, `foundBy` en plus) ; MSR-06 **livrée** (zones appliquées aux vecteurs) ; MSR-07 **livrée** sauf le « coût estimé du mois » (remplacé par les mises à jour du jour / budget, le prix d'Upstash pour les embeddings hébergés n'étant pas vérifié) ; MSR-08 **outillé** (script + mesure depuis l'instance) — la note de décision reste à écrire avec les chiffres du propriétaire.

- **Moteur vectoriel** (`src/connectors/vault/lib/search/vector.ts`) derrière le contrat `SearchEngine` ; il indexe les passages de `chunk.ts` (identifiants `<chemin>#<n° de passage>@<SHA 12>`, métadonnées : chemin, n°, SHA, titre de section, `prov`, `agent`), un espace de noms par locataire (`doggybrain-<tenant>`). Les passages sont relus depuis l'index lexical (`vsearch:d:<sha>`) : un coffre GitHub n'est pas relu.
- **Fournisseurs** (`vector-index.ts`, `embedders.ts`, `upstash-vector.ts` — `fetch` simple, aucune dépendance ajoutée) : Upstash Vector avec modèle hébergé `openai/text-embedding-3-small` (par défaut : `upsert-data` / `query-data`, Doggybrain ne manipule pas de vecteurs) ; option Workers AI `@cf/baai/bge-m3` (1024 dimensions, cosinus) stockés dans un index Upstash sans modèle. L'interface `Embedder` (`embed(textes) → vecteurs`) suffit pour brancher plus tard un modèle local (image Railway). L'écran vérifie l'index (`/info` : modèle hébergé, dimension) et explique en clair s'il ne convient pas.
- **Indexation** : à l'écriture, après la réponse (jamais bloquante) ; rattrapage progressif et reprenable (`reindex` compare les SHA du coffre et la table `vsearch:vec:<index>:n:*`), par lots, avec relances (429/5xx), budget quotidien de 9 000 mises à jour (offre gratuite : 10 000 ; `KEBAB_VECTOR_DAILY_UPDATES`), pause jusqu'au lendemain (UTC), progression et temps restant. Les étapes tournent quand l'écran Memory → Search est ouvert et après une recherche (au plus une fois par heure une fois à jour).
- **Recherche** : pré-filtre `path GLOB` (zones de lecture, dossier) puis re-contrôle de chaque résultat (zones, version indexée : un vecteur d'une ancienne version ou d'une note supprimée est écarté et effacé). Panne ou absence de configuration ⇒ mots-clés seuls, avec une note dans la réponse.
- **Fusion et seuil** (`hybrid.ts`) : RRF k = 60 sur 50 notes par moteur. Pertinent si la meilleure note lexicale couvre ≥ 0,35 des mots de la question pondérés par IDF (un mot absent du coffre compte avec l'IDF maximal), **ou** si le meilleur passage vectoriel a une similarité ≥ seuil du fournisseur (0,70 pour 3-small, 0,75 pour bge-m3 : valeurs provisoires, à recalibrer par le bake-off ou la mesure de l'écran, qui propose une valeur). Sous le seuil, la réponse dépend du mode :
  - **mots-clés + sens** : `"Nothing relevant found."` et au plus 3 `weakLeads` marquées `weak: true` (décision 4) ;
  - **mots-clés seuls** (sens désactivé — le défaut —, non configuré ou en panne) : jamais de réponse vide quand des notes correspondent ; les résultats normaux, marqués `confidence: "low"`, chacun `weak: true`, précédés de la note « Low confidence: no note matches most words of this question; the results below may be unrelated. If the question is in another language than the notes, try rephrasing in that language. » (demande du coordinateur, 30/11 : avec les mots seuls, le seuil écarterait 14 bonnes réponses, surtout en langue croisée, et un client IA s'arrête souvent à « rien trouvé »).
- **Calibrage sur le jeu CI** (103 questions dont 8 sans réponse) : couverture de la meilleure note 0,00–0,32 sur les négatives, 0,13–1,00 sur les positives ; au seuil 0,35, **aucune négative n'est donnée comme pertinente** (avant : 7/8) et **R@5 inchangé** (94 %, R@1 88 %, MRR 0,91). Mots-clés seuls : 7 négatives reçoivent des résultats marqués « low confidence », 1 n'a aucun résultat (aucun mot commun) ; 14 positives (surtout en langue croisée) passent aussi en « low confidence » avec la bonne note aux rangs 1–3. Mots-clés + sens (plongeur factice en CI) : 8/8 négatives → « Nothing relevant found. ».
- **Activation** (décision 2) : `settings:semanticSearch` (`enabled`, `provider`, `acceptedAt`, `minSimilarity`), écrit par `POST /api/admin/vault/semantic` (session navigateur) après acceptation de l'avis ; identifiants dans le magasin d'identifiants.
- **Écran Memory → Search** (`app/config/tabs/memory-search.tsx`) : moteur actif, fournisseur, notes et passages (mots-clés et sens), dernière synchro, progression et temps restant, Réindexer (les deux index), connexion (secrets jamais réaffichés), avis, « Test a search » (moteur qui a trouvé chaque note), mesure sur ses propres questions (chiffres seulement) et seuil suggéré.
- **Bake-off** : `npm run eval:bakeoff -- --questions <fichier> --vault <dossier|github>` (mots-clés, Upstash 3-small, bge-m3, Qwen3 0.6B avec `--qwen`), R@1/5/10, MRR par catégorie, faux positifs, p50/p95, seuil calibré, rangs par question ; jamais de contenu. Depuis l'instance : `POST /api/admin/vault/search-eval` (≤ 60 questions, le fournisseur configuré seulement — un seul index).
- **CI** : plongeur factice déterministe et faux serveur Upstash Vector (`tests/helpers/fake-*.ts`) ; tests du client REST, de l'indexation reprenable et du budget, des zones, des vecteurs périmés, de la fusion, du seuil, du repli ; `search-semantic-eval.test.ts` ne tourne qu'avec `KEBAB_SEMANTIC_EVAL=1` et des clés.

### 9.1 Décision (30/11/2026) — recherche par le sens « intégrée » par défaut

**Contexte** : avec Upstash Vector, le propriétaire devait créer un index dans la console Upstash, coller `UPSTASH_VECTOR_REST_*` dans Vercel et redéployer — hors de portée d'un propriétaire non technique. Depuis octobre 2026, Upstash Redis Search a des champs `HYBRID` : Upstash calcule lui-même les embeddings (OpenAI `text-embedding-3-small` ou `-large`), sans clé, facturés comme des commandes ordinaires ([changelog](https://github.com/upstash/docs/blob/main/redis/overall/changelog.mdx), [hybrid search](https://github.com/upstash/docs/blob/main/redis/search/hybrid-search.mdx), [`$ann`](https://github.com/upstash/docs/blob/main/redis/search/retrievers/ann.mdx)).

**Décision** : un fournisseur `redis` (« Built in »), **par défaut dès que le KV est Upstash Redis**, sur la base Redis de l'instance elle-même (`redis-search.ts`, commandes brutes via le canal REST `RawRedis` d'`UpstashKV`). Un seul interrupteur dans Memory → Search (« Understand meaning, not just words ») avec un avis court (le texte des notes part chez Upstash et OpenAI pour en calculer le sens ; rien d'autre). Upstash Vector et Workers AI restent en options « avancées », inchangées. Cela remplace la décision 1 (« embeddings hébergés par Upstash Vector ») pour le chemin par défaut ; le modèle reste de la même famille OpenAI.

- **Index** : un seul pour toute la base (l'offre gratuite en permettrait un), `SEARCH.CREATE vsem-doggybrain ON JSON PREFIX 1 vsem: EXISTSOK SCHEMA text HYBRID tenant KEYWORD` ; préfixe `vsem:` distinct des clés lexicales `vsearch:` et des préfixes de locataire (`tenant:<id>:`), car les commandes brutes ne sont pas préfixées. Un document JSON par passage, `vsem:<hash du locataire>:<hash du passage>` (`text`, `tenant`, `id`, `path`, `i`, `sha`, `heading`, `prov`, `agent`).
- **Isolation** : chaque requête `$ann` filtre sur `tenant` (KEYWORD) ; chaque résultat est re-vérifié (préfixe de clé et champ `tenant`), puis par le moteur (zones de lecture, version indexée). Le pré-filtre `path GLOB` d'Upstash Vector n'est pas traduit : le re-contrôle s'applique seul.
- **Sonde** : l'activation crée l'index, écrit une phrase test, la retrouve par le sens (`SEARCH.WAITINDEXING` puis `$ann` … `NOCONTENT`), l'efface. Échecs expliqués en clair : KV sur fichier, pas de Redis Search, pas de `HYBRID` (région, offre), plus d'index disponible, quota, index homonyme étranger, sens jamais calculé, Upstash injoignable. Résultat gardé (`vsearch:sem:probe`), santé de l'index (documents, écritures en attente) dans GET `/api/admin/vault/semantic`.
- **Capacité** : 10 000 documents (offre gratuite, d'après Upstash — non vérifié dans la documentation ; `KEBAB_SEMANTIC_MAX_DOCUMENTS`). L'indexation s'arrête avec « index plein » (statut `full`), sans échec, et reprend quand il y a de la place ; une erreur de limite renvoyée par Upstash est lue de la même façon.
- **Seuil** : `minSimilarity` 0,70 **provisoire** (même modèle que le fournisseur Upstash Vector ; la documentation dit seulement « score entre 0 et 1, plus haut = plus proche » ; on suppose la normalisation (1 + cos) / 2). À recalibrer sur une vraie base (écran « Measure »).
- **À vérifier sur une vraie base Upstash** : disponibilité de `HYBRID` par région et par offre, formule exacte du score `$ann`, forme exacte des réponses REST (`SEARCH.DESCRIBE`, scores en chaîne ou en nombre — les deux sont lus), texte des erreurs de limite (classées par mots-clés), délai de calcul des embeddings, limites de l'offre gratuite (index, documents).
- **CI** : faux serveur REST Upstash Redis (`tests/helpers/fake-upstash-redis.ts`) avec les formes de commandes documentées ; tests de la sonde et de ses échecs, de l'isolation des locataires, de l'index plein, du seuil.

## 10. Réalisation — lot 2 (MST-01 à MST-05)

État des exigences : MST-01, MST-02, MST-03 **livrées** ; MST-04 **livrée** (aide dans l'écran et `content/docs/storage.md`) ; MST-05 **décidée : pas d'écritures groupées pour l'instant** (ci-dessous).

- **Réglage de l'instance (MST-01)** : `settings:vaultStorage` (KV du locataire, exporté avec les réglages) — stockage en service (`kv`, `github`, `drive`), dépôt, branche et dossier GitHub, compte Google et dossier Drive ; le jeton GitHub va dans le magasin d'identifiants sous `KEBAB_VAULT_GITHUB_TOKEN` (jamais `GITHUB_PAT`, pour que les variables d'environnement gardent leur sens). Ordre de `select.ts` : `KEBAB_VAULT_BACKEND` (désormais aussi `drive`), puis `GITHUB_PAT` + `GITHUB_REPO`, puis le réglage, puis la base. L'écran dit quelle variable décide et comment rendre la main. Le choix est lu de façon synchrone (des dizaines d'appelants de `getVaultBackend()`) : un instantané par locataire, rechargé par `hydrateCredentialsStep` quand la révision de configuration bouge (REL-02) ou après une minute ; l'instance qui enregistre le met à jour aussitôt.
- **Écran Memory → Storage (MST-02)**, à côté de Notes et Search (`app/config/tabs/memory-storage.tsx`, API `/api/admin/vault/storage`, écritures en session navigateur) : base Doggybrain ; dépôt GitHub (jeton fine-grained collé, liste des dépôts renvoyée par GitHub, dossier facultatif, « Test access » qui lit l'arbre et vérifie le droit d'écriture) ; Google Drive (compte du connecteur Google, navigateur de dossiers avec création, « Test access » qui lit les portées du jeton). Le dépôt GitHub accepte désormais un dossier racine (`github-target.ts` : chaque appel de `github.ts` tourne dans la cible du réglage, chemins du coffre ↔ chemins du dépôt).
- **Portée Drive** : le connecteur Google demande `drive.readonly`. `/api/auth/google?storage=full` remplace par `drive` (nécessaire si Obsidian écrit aussi dans le dossier : Doggybrain doit modifier des fichiers qu'il n'a pas créés) ; `?storage=file` ajoute `drive.file` (Google limite alors l'écriture aux fichiers créés par Doggybrain). Le propriétaire reconsent puis colle le nouveau jeton de rafraîchissement dans Connectors → Google Workspace (flux existant). `access_type=offline` et `prompt=consent` sont maintenant demandés, sans quoi Google ne renvoie pas de nouveau jeton au reconsentement.
- **Backend Drive** (`drive-backend.ts`, client REST `drive-api.ts`, sans dépendance) : fichiers Markdown du dossier, sous-dossiers = chemins ; version = `md5Checksum` (MD5 des octets) — l'index compare les versions sans relire les notes, comme les SHA de blob ; concurrence optimiste par relecture du `md5Checksum` juste avant l'envoi (Drive v3 n'a pas de mise à jour conditionnelle) ; suppression = corbeille ; déplacement = renommage / changement de parent (même fichier) ; arbre parcouru dossier par dossier, gardé 15 s en mémoire ; `search` n'est que le repli pendant la construction de l'index (recherche plein texte de Drive restreinte aux fichiers du dossier) ; relances avec attente exponentielle sur 429, 5xx et les 403 de quota. Faux serveur : `tests/helpers/fake-google-drive.ts`.
- **Changer de stockage (MST-03)** (`storage-move.ts`) : rapport d'abord (nouvelles notes, identiques, différentes ; entre Drive et KV/GitHub, les notes présentes des deux côtés sont comparées en relisant la source, par étapes), puis copie par étapes de ~40 s reprenables (tâche et liste dans `vstore:*`, état d'agent : ni exporté ni restauré ; curseur sauvé toutes les 4 notes ; verrou SET NX ; chaque action est idempotente), jamais de suppression ni de modification à la source ; conflit : la plus récente (date de dernière modification de chaque stockage : index KV, `modifiedTime` Drive, dernier commit GitHub) reste au chemin, l'autre va sous `Conflicts/<AAAA-MM-JJ>/` dans la destination (date inconnue : la note de la destination reste en place). Puis bascule du réglage et reconstruction de l'index de recherche depuis le nouveau stockage (réindexation reprenable des étapes 1–2 ; l'index par le sens rattrape par comparaison des versions).
- **Aide Obsidian (MST-04)** : GitHub (clone + Obsidian Git, tirage/poussée automatiques) et Drive (Google Drive for desktop, dossier disponible hors connexion, accès complet), avec l'avertissement que Doggybrain et Obsidian écrivent les mêmes fichiers et que les contrôles de version empêchent l'écrasement.
- **MST-05 — décision (30/11/2026)** : **pas d'écritures GitHub groupées**. Chaque écriture reste un commit (API Contents), ce qui garde l'historique lisible note par note et le contrôle de version côté serveur (409). On ne groupera (Git Data API : un arbre, un commit pour plusieurs notes, comme `release-sync`) que si l'audit montre **plus de 50 commits par jour** sur le dépôt du coffre, ou des **409** répétés (deux écrivains sur la même note). Mesure : `GET /repos/<dépôt>/commits?since=<jour>` (nombre par jour) et les erreurs `GitHub PUT error: 409` du journal. Aucun code dans ce lot : rien ne montre ce besoin aujourd'hui (un assistant écrit quelques notes par jour, la copie MST-03 est ponctuelle).
- **Tests** : `drive-backend.test.ts` (contrat complet sur faux Drive, quotas, pagination, index), `storage-move.test.ts` (6 sens, conflit le plus récent gagne, interruption puis reprise, annulation, limite KV), `select-storage.test.ts` (réglage seul, environnement seul, les deux), `tests/api/admin-vault-storage-route.test.ts`, `tests/ui/memory-storage-section.test.tsx`.
