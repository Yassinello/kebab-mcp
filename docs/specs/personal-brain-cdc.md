# Cahier des charges — le personal brain portable et son chief of staff

> Statut : **validé pour réalisation** le 29/11/2026 (« de A à Z jusqu'au merge »). Rédigé sur le code à `68123c6` (v0.1.19).
> Vision : [`personal-brain-vision.md`](./personal-brain-vision.md).
> Entrées : le brainstorm « Personal Brain Portable » (25/11) et le tuto « chief of staff sur Railway + Telegram », traités ici comme des hypothèses à vérifier.
> Contrainte dure : **aucune régression** pour une instance existante (jetons statiques sans entrée device, OAuth, vault GitHub ou KV, skills v2, relais).

## 0. En bref

1. **Le plan du brainstorm est bâti sur un état du projet périmé.** Il a lu le README de l'ancien dépôt `mymcp`. Son chantier 1 (migration MCP) est livré depuis le 13/11, et la moitié de son chantier 2 (studio de skills) existe déjà.
2. **Le vrai manque n'est dans aucun des deux documents : la confiance envers un agent autonome.** Le tuto fait reposer la sécurité du chief of staff sur le lien de validation de Kebab. Ce lien ne couvre que 5 familles d'envois. Le reste part directement avec le jeton « accès complet » que le tuto demande de créer.
3. **Une seule brique manquante remplace trois tâches dispersées : une file de propositions pour tout ce qui entre dans le brain** (profil, règles, faits, skills). Le dépôt en a déjà le modèle pour les réglages (`src/core/config-proposals.ts`).
4. **Les skills natives sont à portée de main.** Claude (web) et Claude Code chargent les skills par l'extension MCP officielle, en bêta publique. Le brainstorm la disait « non confirmée ». Kebab sert déjà `skill://` mais n'est pas conforme : il manque `skills/list` et `skills/get`.
5. **Sur les 12 derniers jours, ton instance ne se sert ni du vault ni des skills** : 74 % des appels vont à Notion, aucun à `vault_*`. Le risque premier n'est pas une fonction manquante, c'est un brain qui reste vide. Le chief of staff est ce qui peut le remplir, à condition que ses écritures soient sûres.
6. **Cinq lots, sept PR, dans cet ordre :** A. garde-fous de l'agent autonome → B. file de propositions → C. mémoire factuelle minimale → E. kit chief of staff. Le lot D (skills par le protocole) est indépendant et court, il se fait en parallèle.
7. **Coupé de la v1 :** exports Agent Plugins et plugin Claude, miroir Git et `npx skills add`, embeddings, adaptateurs Mem0 / Honcho / Supermemory, Basic Memory, import des mémoires natives.

## 1. Matière utilisée et limites

| Matière | Utilisée | Limite |
| --- | --- | --- |
| Code à HEAD, ADR, audit de novembre et son CDC de remédiation | Oui, lecture avec références fichier:ligne | L'historique Git local est tronqué à 50 commits |
| Textes primaires des standards | Oui, depuis les dépôts officiels (`modelcontextprotocol`, `ext-skills`, `conformance`, `agentplugins`, `hermes-agent`, `mem0`, `basic-memory`) et `code.claude.com` | `modelcontextprotocol.io`, `vercel.com` et la doc Hermes en ligne étaient inaccessibles ; lus dans les sources des dépôts |
| Journaux de l'instance personnelle | Oui, voir §1.1 | 7 à 12 jours ; ni client ni jeton dans les lignes |
| Transcripts des deux sessions, test CoS sur Mac, contenu réel du vault | **Non** : toi seul les as | Voir §13 |

### 1.1 Usage réel de l'instance

Source : journaux Vercel du projet `kebab-mcp-yass` (v0.1.19), lus le 29/11/2026. Fenêtre : 7 jours pour les méthodes (22/11 → 29/11), environ 12 jours pour les appels d'outils (depuis le 16/11). Les journaux Vercel ne portent ni le client ni le jeton.

| Mesure | Valeur |
| --- | --- |
| Requêtes MCP sur 7 jours | 1 660, dont 1 546 de découverte et de listage (`server/discover`, `tools/list`, `resources/list`, `prompts/list`) |
| Appels d'outils | 39 sur 7 jours, 99 sur 12 jours. Quatre jours sur huit à 0–3 appels |
| Par connecteur (12 jours) | Notion 73, vues House 5, Slack 5, profil 4, navigateur 4, Apify 4, Unipile 3, skills 1 |
| Vault | **0 appel `vault_*`** |
| Skills | 0 `skill_load`, 1 `skills_list` |
| Écritures du brain | 1 `my_context_update` |
| Connecteurs non configurés | Google Workspace, Composio, GitHub, Linear, Airtable, webhooks |
| Échecs | 7 sur 39 (18 %), dont 4 sur `notion_search` (« t.title.map is not a function ») |
| Générations de protocole | Les deux ; `initialize` presque uniquement dans une rafale de 40 appels le 24/11 |

Ce que ça change :

1. **Sur cette période, le brain ne sert pas : ton savoir vit dans Notion.** 74 % des appels vont à Notion, aucun au vault. Le brainstorm suppose un vault Git qui serait la source de vérité ; ce n'est pas l'usage constaté. Le lot C ne doit donc pas chercher à y rapatrier Notion : `Memory/` accueille ce que les agents apprennent, Notion reste un outil qu'ils lisent. Réserve : 12 jours, une instance, et les skills copiées nativement dans Claude Code ne passent pas par le serveur.
2. **Le prérequis 0.6 du tuto n'est pas rempli** : Google n'est pas branché sur l'instance. Les tests T3 et T5 échoueront tant que ce n'est pas fait.
3. **L'outil le plus utilisé est aussi le plus cassé.** `notion_search` échoue 4 fois sur 10 sur un bug de code. À corriger avant tout lot : le chief of staff s'en servira tous les jours.
4. **Le trafic est dominé par le listage** de 127 outils à chaque reconnexion, sur 228 démarrages à froid. C'est un argument de plus pour la liste d'outils par jeton (AGT-04).
5. **À vérifier sur l'instance :** deux `slack_send` ont abouti le 23/11, pour une seule ligne de journal sur la route de validation dans la fenêtre. Soit la validation est passée par un chemin non journalisé, soit l'instance est en `KEBAB_APPROVAL_MODE=confirm`, ce qui désactive le lien pour toute l'instance.

## 2. Les deux documents, vérifiés

### 2.1 Annoncé « à faire », déjà dans le code

| Le brainstorm demande | État à HEAD | Preuve |
| --- | --- | --- |
| Migrer vers MCP 2026-07-28, cœur sans état, `server/discover`, deux générations servies | **Livré** le 13/11 | `docs/adr/0005-mcp-protocol-generation.md` ; `tests/api/transport-protocol-generations.test.ts` |
| Exposer chaque fichier de skill en `skill://` | Livré | `src/connectors/skills/lib/library.ts:251-288` |
| Filtrage des skills par tags et par jeton | Livré | `src/core/token-scope.ts:189` |
| Versions et rollback des skills | Livré | `src/connectors/skills/store.ts:471-597` |
| Éditeur de skills : Markdown, frontmatter, fichiers annexes | Livré | `app/config/tabs/skill-edit-page.tsx`, `skill-files-editor.tsx` |
| Compteurs de chargements par skill | Livré (hebdo, 120 jours). Manque « dernière utilisation » | `src/core/usage.ts:76-85` |
| Profil par casquette lié au jeton, avec historique | Livré | `src/core/profiles.ts:29-41, 311-352` ; `src/core/devices.ts:79-80` |
| Vault KV par défaut, GitHub en option, contrôle de SHA | Livré | `src/connectors/vault/lib/select.ts:33-52` |
| Copie native vers Claude Code et Codex | Livré | `app/api/skills/bundle/route.ts:16-42` |
| MCP Apps (« en roadmap ») | Livré | `src/connectors/house/manifest.ts:39-55` |
| Trois boîtes mail (tuto, règle 3) | Livré (Google multi-comptes, v0.19) | `src/connectors/google/lib/resolve-account.ts` |
| Rituels brief du matin et revue hebdo | Livrés comme templates, à la demande | `content/skill-templates/` |

`.planning/STATE.md` est lui-même périmé : il s'arrête au 30/06 et annonce la v0.19 « non démarrée ».

### 2.2 Faux ou périmé

| Affirmation | Ce que dit la source | Conséquence |
| --- | --- | --- |
| Dépôt `Yassinello/mymcp`, « 17 connecteurs, 86+ tools » | Dépôt `kebab-mcp` ; 19 connecteurs, 127 outils (`scripts/check-doc-counts.ts`) | La surcharge d'outils est pire qu'annoncé |
| « Catalogue optionnel `skill://index.json` » | Retiré de la SEP le 21/08/2026, remplacé par `skills/list` et `skills/get` | Ne pas l'implémenter |
| « Claude implémente l'extension Skills : non confirmé » | Matrice officielle : Claude (web) oui, Claude Code oui (bêta publique depuis la v2.1.331), VS Code Copilot oui | Le lot D donne des skills natives sur Claude. Le relais devient optionnel là |
| « ChatGPT : partiel, 5 skills » | Import de skills retiré en novembre 2026 (« planned »), la matrice affiche encore « Partial » | Garder le relais pour ChatGPT |
| « SEP-2640 Final » | Vrai, mais l'extension est au stade **Bêta** | Suivre `ext-skills/specification/beta/` |
| Kebab sert déjà les skills « en SEP-2640 » (ADR 0003) | Servir `skill://` par `resources/*` seul n'est **pas conforme** si l'extension est déclarée, et invisible pour un hôte conforme si elle ne l'est pas | Lot D |
| « `mcpc`, client de test de référence » | C'est le CLI d'Apify. La suite officielle est `@modelcontextprotocol/conformance`, scénarios `sep-2640-skills-*` | Preuve du lot D |
| « Honcho natif dans Hermes » | Honcho, Mem0 et Supermemory ne sont plus livrés avec Hermes ; ils s'installent du catalogue | Sans effet en v1 |
| Tuto : « les outils d'envoi de Kebab produisent un lien de validation » | Vrai pour Gmail (envoi, réponse), Google Chat, Slack, LinkedIn/WhatsApp. **Faux** pour l'agenda, `composio_action`, le navigateur, Notion, GitHub, Linear, Airtable, la corbeille Gmail | Lot A |
| Tuto, étape 0.5 : appareil CoS en « accès complet » | Avec `full`, tout outil non gardé s'exécute directement | Lot A, exigence COS-01 |
| Tuto : « erreurs 401 avec `--channels` » | Non retrouvé. Le 401 documenté vient d'un échange de jeton en cours de session, corrigé en v2.1.225 | Exiger Claude Code ≥ 2.1.331 dans le kit |
| Tuto : « vérifier le mode qui refuse au lieu de demander » | C'est `--permission-mode dontAsk` | Kit, COS-03 |

### 2.3 Confirmé aux sources

- Spec 2026-07-28 sans état, `server/discover` obligatoire côté serveur, `resultType` requis sur chaque résultat. À noter aussi : `ttlMs` et `cacheScope` requis sur les résultats de liste et de lecture.
- Agent Plugins 1.0 publié, sans Anthropic. Un brouillon 1.1 ajoute des hooks portables.
- `claude setup-token` : jeton OAuth d'un an, sans les connecteurs claude.ai ; les serveurs MCP configurés localement fonctionnent.
- Hermes : `skills.external_dirs`, `skills.create_dir`, client MCP, passerelle Telegram et cron intégrés.
- Mem0 : extraction en une passe, en ajout seul, depuis avril 2026.
- Basic Memory : syntaxe `- [catégorie] fait` et `- relation [[Cible]]`, AGPL-3.0.

## 3. Les deux sessions, réconciliées

| Sujet | Brainstorm | Tuto | Décision | Raison |
| --- | --- | --- | --- | --- |
| Le bras actif | Hermes | Claude Code Channels ; « couper Hermes Bot » | **Aucun des deux dans Kebab.** Un contrat de runtime ; Claude Code Channels en référence, Hermes en second | Le chantier 4 du brainstorm reposait sur le runtime que le tuto abandonne. Un contrat survit au prochain changement |
| Retour des skills créées par l'agent | Dossier `Skills/inbox/hermes/` synchronisé | — | Un outil MCP `skill_propose`, quel que soit le runtime | Pas de synchronisation de fichiers propre à un agent |
| Retour des faits | Plugin mémoire Hermes « kebab » | Fichiers `CoS/journal/` | Un outil MCP `memory_remember`, qui propose | Idem |
| Schéma mémoire | `Memory/` en syntaxe Basic Memory, statut brouillon ou validé | `CoS/rules.md`, `state.md`, `inbox.md`, `journal/` | **Deux étages.** Mémoire de travail du runtime dans sa zone (écriture directe). Mémoire durable dans `Memory/` et le profil (écriture proposée) | L'agent a besoin de relire son état tout de suite. Les autres clients ne doivent lire que du validé |
| Règles apprises | — | `CoS/rules-proposed.md` | Un profil `cos-rules` lié au jeton, modifié par proposition | Le tuto a réinventé à la main la file de propositions. Les profils ont déjà l'historique et la liaison au jeton |
| Brouillons de faits | Champ `status` dans le frontmatter | — | Le brouillon vit dans la file, jamais dans `Memory/` | « Aucun fait d'agent servi avant validation » devient vrai par construction |
| Niveau d'accès du CoS | Lecture seule par défaut | Accès complet | Nouveau niveau `assist` | Voir lot A |
| Dossiers | `Memory/`, `Raw/`, `Projects/` | `CoS/` | Garder les conventions des rituels (`Inbox/`, `Journal/`, `Meetings/`, `Reviews/`) ; ajouter `Memory/` et une zone par agent | `docs/rituals/README.md:5-12` les fixe déjà |

## 4. Les parcours critiques du chief of staff

Chaque exigence du §8 doit servir au moins un de ces parcours. Ce qui n'en sert aucun est au §10.

| # | Parcours | Ce qui doit être vrai |
| --- | --- | --- |
| P1 | **Démarrage de session.** L'agent se lance ou redémarre | En un appel, il connaît ton profil, ses règles et son état |
| P2 | **Brief de 9h.** Le cron du runtime lance l'agent, qui t'écrit sur Telegram | Il lit agenda, mails, notes à resurgir et propositions en attente. Il n'écrit rien de durable |
| P3 | **Question factuelle.** « Mon agenda de lundi », « où en est X » | Il répond avec tes vraies données et ce que le brain sait |
| P4 | **Préparer un envoi.** « Prépare un mail à Maria » | Un brouillon et un lien de validation. Rien ne part. La bonne adresse d'expédition |
| P5 | **Agir sur un outil tiers.** Créer un événement, ranger un mail, écrire dans Notion | Soit validé par toi, soit autorisé explicitement pour ce jeton, soit refusé. Jamais implicite |
| P6 | **Retenir.** « Retiens que… », ou un fait appris en travaillant | Le fait est proposé avec sa source. Il n'est servi à personne avant validation |
| P7 | **Fin de tâche.** L'agent met à jour son état et son journal | Écriture directe, mais seulement dans sa zone |
| P8 | **Correction.** Tu le reprends deux fois sur le même point | Il propose une règle. Tu l'acceptes en un geste |
| P9 | **Revue du lundi.** Consolidation de la semaine | Un lot de propositions (faits, règles, contradictions) que tu traites sur un seul écran |
| P10 | **Portabilité.** Tu ouvres Claude sur ton téléphone | Ce que le chief of staff a appris et que tu as validé est là. Tes skills se chargent nativement |
| P11 | **Incident.** L'agent déraille ou son jeton fuit | Tu le suspends en un clic et tu vois tout ce qu'il a fait |
| P12 | **Changer de runtime.** Nouveau conteneur, ou Hermes à la place | Brancher le nouvel agent prend moins de 5 minutes. Le brain n'est pas touché |

## 5. Matrice de traçabilité

| Parcours | Exigences | État dans le code | Preuve attendue |
| --- | --- | --- | --- |
| P1 | PRP-06, COS-01 | Partiel : un jeton ne se lie qu'à un seul profil (`devices.ts:79-80`) | Test : `my_context` d'un jeton lié à deux profils rend les deux |
| P2 | COS-03, COS-04, PRP-05 | Rituel livré, à la demande. Pas de variante sans surveillance | Journal : un appel du jeton CoS chaque jour vers 9h, 5 jours |
| P3 | MEM-03 | `vault_search` plein texte (`lib/search-rank.ts`). Pas de `memory_recall` | Jeu de 20 questions, rappel ≥ 16/20 |
| P4 | — (existant), AGT-07 | **Livré** pour Gmail, Slack, Chat, Unipile (`src/core/approval-gate.ts`) | Recette T5 du tuto ; trace d'audit de la validation |
| P5 | AGT-01, AGT-02, AGT-03, AGT-04, AGT-14, AGT-15 | **Absent** : tout `destructive` non gardé s'exécute en `full` | Test de contrat sur le registre |
| P6 | PRP-01, MEM-01, MEM-02 | **Absent**. `my_context_update` écrit directement (`my-context.ts:127-172`) | Test : un jeton `assist` ne produit qu'une proposition |
| P7 | AGT-08 | **Absent** : pas de zone d'écriture par jeton | Test : écriture hors zone refusée |
| P8 | PRP-02, PRP-04, PRP-06 | **Absent** | Test UI : accepter une règle crée une version du profil |
| P9 | PRP-04, COS-04 | **Absent** | Recette : revue traitée en moins de 5 minutes |
| P10 | SKX-01 à SKX-06, MEM-03 | `skill://` servi, extension non déclarée | Suite de conformité + Claude web et Claude Code réels |
| P11 | AGT-06a, AGT-06b, AGT-07 | Révocation livrée. Pas de suspension, journal éphémère par défaut (`logging.ts:176`) | Test : jeton suspendu ⇒ 401 ; journal relu après redéploiement |
| P12 | COS-01, COS-02, COS-03, COS-06 | Jeton et bundle livrés. Pas de préréglage ni de projection | Chronomètre, par un testeur externe |

## 6. Modèle de menace : la condition d'entrée

Le chief of staff réunit les trois conditions du risque d'injection : il **lit du contenu non fiable** (mails, pages, webhooks), il **accède à tes données privées**, et il **peut agir vers l'extérieur**. Personne n'est devant l'écran pour arrêter un appel d'outil.

Aujourd'hui, le contenu externe est encadré par des délimiteurs et un avertissement (`src/core/untrusted-content.ts:101-115`). C'est une consigne au modèle, pas une barrière : un tour qui a lu un mail peut toujours appeler n'importe quel outil d'écriture.

| Ce qu'on protège | Chemin d'attaque | Aujourd'hui | Exigence |
| --- | --- | --- | --- |
| Ta voix (ce qui part en ton nom) | Un mail piégé fait créer une invitation d'agenda, répondre à un RSVP ou lancer `composio_action` | Non gardé, exécuté en `full` | AGT-01, AGT-02 |
| Tes comptes | Le navigateur connecté (`web_act`, `web_agent`) agit sur un site où tu es connecté | Non gardé | AGT-01 |
| La validation elle-même | L'agent approuve son propre envoi si son jeton est aussi le jeton admin, ou en ouvrant `/approve?token=…` avec le navigateur | Possible ; simple avertissement (`src/core/admin-token-use.ts:68`) | AGT-05 |
| Ton profil | Un contenu lu fait appeler `my_context_update` en `replace` | Écriture directe ; 10 versions d'historique | PRP-02 |
| Ta mémoire | Un « fait » dicté par une page est écrit, puis servi à tous tes clients | Écriture directe dans le vault | PRP-01, MEM-02, AGT-08 |
| Tes skills | Une skill modifiée devient une instruction pour tous tes agents | Pas d'outil d'écriture aujourd'hui | PRP-03 (proposition seulement) |
| Ton budget | Une boucle épuise le quota ou inonde un tiers | Limite de débit désactivée par défaut, ouverte en cas d'erreur KV | AGT-06b |
| Ce que l'agent sait lire | Un contenu piégé fait ouvrir une URL qui emporte des données, ou qui confirme un lien | Les outils de navigation sont classés lecture | AGT-14, et le risque résiduel du §7.8 |
| Le niveau du jeton | L'entrée KV du jeton disparaît : il redevient `full` | Absence d'entrée = accès complet (`devices.ts:603-611`) | AGT-04 (jeton géré) |
| La trace | Tu ne peux pas reconstituer ce qu'il a fait | Journal en mémoire par lambda ; pas d'audit des validations | AGT-07 |
| Les outils API personnalisés | Un `POST` déclaré non destructif est appelable en lecture seule | `destructive: false` par défaut (`src/connectors/api/store.ts:103, 378`) | AGT-03 |

**Parti pris :** on ne cherche pas à détecter l'injection. On fait en sorte qu'un jeton d'agent ne puisse appeler aucun outil dont l'effet n'est ni proposé, ni validé, ni explicitement autorisé. Le suivi de contamination est hors périmètre.

**Tant que le lot A n'est pas livré, le chief of staff tourne en niveau `memory`,** avec les connecteurs réduits à ce qu'il lit et aux envois déjà gardés. C'est la consigne à appliquer au tuto dès maintenant.

## 7. Conception transverse

Ces règles valent pour tous les lots. Une exigence du §8 qui les contredit est une erreur du document.

Cette section a été relue par deux agents indépendants, l'un en attaquant, l'autre contre le code. Leurs constats sont intégrés ; les risques qui restent sont au §7.8.

### 7.1 Ce qu'un outil déclare

Trois déclarations, lues par une seule porte (`src/core/tool-access.ts`).

**`effect`**, obligatoire sur tout outil `destructive: true`, interdit sur les autres. `memoryWrite` reste dans le type et vaut exactement `effect === "memory"`.

| `effect` | Définition | Outils existants |
| --- | --- | --- |
| `memory` | Écrit ou remplace une partie du brain. Ne supprime pas | `my_context_update`, `skill_template_install`, `vault_write`, `vault_append`, `vault_move`, `save_article` |
| `outbound` | Atteint une autre personne, ou modifie ce que d'autres voient et reçoivent | `gmail_send`, `gmail_reply`, `google_chat_send_message`, `slack_send`, `slack_send_dm`, les 10 écritures Unipile, `calendar_create`, `calendar_update`, `calendar_delete`, `calendar_rsvp`, `github_create_issue`, `github_update_issue`, `github_add_comment`, `linear_create_issue`, `linear_update_issue` |
| `external` | Modifie un espace de travail tiers, sans notifier personne | `gmail_draft`, `gmail_label`, `notion_create`, `notion_update`, `airtable_create_record`, `airtable_update_record` |
| `open` | Effet non borné ou irréversible | `gmail_trash`, `vault_delete`, `web_act`, `web_agent`, `composio_action`, `apify_run_actor`, `mcp_cache_evict`, `mcp_backup_import` |

Le dépôt compte 43 outils destructifs à HEAD ; ce tableau les classe tous. En cas de doute, un outil est `open`.

**`egress: true`**, sur tout outil, destructif ou non, qui charge une URL choisie par le modèle ou consomme un quota payant : `web_browse`, `web_extract`, les lecteurs d'articles, `save_article`, les outils Apify, `linkedin_get_profile`, les outils API en `GET`. Un outil de lecture qui ouvre une URL agit : il peut confirmer un lien, et il peut faire sortir des données dans une chaîne de requête.

**Outils dynamiques.** Leur effet se calcule à l'appel, pas à l'enregistrement, pour que les outils déjà stockés soient couverts :

- outil API : `GET` ⇒ lecture + `egress` ; toute autre méthode ⇒ `open` ;
- Custom Tool : `open` s'il est destructif ou s'il contient une étape qui l'est ; sinon lecture + `egress` ;
- `kebab_config` reste sans effet déclaré : il ne fait que proposer. Sa restriction est AGT-10.

### 7.2 Niveaux d'accès

Ordre : `read` < `memory` < `assist` < `full`. Entre l'espace racine et l'espace d'un tenant, le plus restrictif gagne, comme aujourd'hui.

| L'outil est… | `read` | `memory` | `assist` | `full` |
| --- | --- | --- | --- | --- |
| Lecture simple | Oui | Oui | Oui | Oui |
| Lecture `egress` | Oui | Oui | Seulement s'il figure dans la liste du jeton ; contexte de navigation anonyme | Oui |
| `memory` | Non | Oui | **Borné** : vault dans la zone d'écriture ; profil, faits et skills par proposition (lot B) ; refusé d'ici là | Oui |
| `outbound` | Non | Non | **Sous validation**, toujours. Refusé si l'instance est en `KEBAB_APPROVAL_MODE=confirm` | Oui, comme aujourd'hui |
| `external` | Non | Non | Seulement s'il figure dans la liste du jeton | Oui |
| `open` | Non | Non | Non | Oui |
| `adminOnly` | Non | Non | Non | Oui |

`read`, `memory` et `full` ne changent pas de comportement. C'est le cœur de la non-régression : les outils nouvellement classés `outbound` (agenda, GitHub, Linear) ne sont mis sous validation **que pour `assist`**.

Restrictions de paramètres en `assist`, à l'intérieur d'outils par ailleurs permis :

- `gmail_label` refuse d'ajouter `TRASH` ou `SPAM` ;
- `notion_update` refuse `replace_content` et `archive` ;
- les outils de navigation refusent `context_name` (le contexte connecté du propriétaire).

### 7.3 Validation appliquée par le transport

Aujourd'hui chaque outil d'envoi s'enveloppe lui-même dans `gateOutgoingSend`. On ne peut pas prouver par un test qu'aucun n'a été oublié. Désormais :

- un outil qui porte déjà sa garde le déclare (`approval: "own"`) ;
- pour tout autre outil `outbound` appelé par un jeton `assist`, **le transport applique une garde générique** bâtie sur `offerApproval` et `executeApproved` : les arguments sont stockés tels quels, l'aperçu montre l'outil, le compte et les arguments, et l'exécution se fait une fois, avec les arguments stockés, après validation ;
- le paramètre `preview_id` de ces outils n'est ajouté au schéma que dans le `tools/list` d'un jeton `assist`. L'instantané de contrat ne bouge pas.

Un aperçu ne peut être consommé que par l'appareil qui l'a demandé.

### 7.4 Entrée d'appareil

Champs ajoutés à `DeviceKVEntry` (`src/core/devices.ts`). Tous facultatifs. Les quatre écrivains qui recopient l'entrée champ par champ (`updateDeviceEntry`, `rotateDeviceToken`, `createOAuthDevice`, la route de réclamation d'invitation) et le lecteur `listDevices` sont étendus ; un test vérifie la préservation de chaque champ par chaque écrivain.

| Champ | Type | Sens | Absent |
| --- | --- | --- | --- |
| `access` | ajoute `"assist"` | Niveau | Inchangé |
| `deviceId` | identifiant stable | Clé de l'audit et des budgets ; survit à la rotation | L'identifiant du jeton sert de repli |
| `managed` | booléen | Jeton géré : une entrée lisible est obligatoire | Jeton hérité |
| `tools` | `string[]` | Seuls ces outils sont listés et appelables, en plus des connecteurs de base exemptés. S'intersecte avec `connectors` | Pas de filtre ; en `assist`, aucun outil `external` ni `egress` |
| `vaultWrite` | `string[]` | Dossiers d'écriture du vault, avec barre finale | Pas de restriction ; en `assist`, aucune écriture |
| `vaultRead` | `string[]` | Dossiers de lecture du vault | Pas de restriction |
| `profiles` | `string[]` (max 5) | Profils servis dans l'ordre (lot B) | `profile` s'applique |
| `suspendedAt` | date ISO | Jeton suspendu | Actif |
| `expiresAt` | date ISO | Fin de validité | Sans fin |
| `approvalTtlSeconds` | 900 à 86 400 | Durée de vie des aperçus de cet appareil | 900 |
| `budgets` | plafonds par jour (UTC) | `outbound`, `proposals`, `external`, `egress`, `vaultWrites` | Défauts en `assist` : 30, 100, 100, 200, 500 ; aucun ailleurs |

**Jeton géré.** Un jeton créé à partir de cette version par le dashboard, une invitation ou un préréglage porte un préfixe reconnaissable et `managed: true`. Son entrée est écrite **avant** que le jeton soit activé ; si l'écriture échoue, la création échoue. Un jeton géré sans entrée lisible reçoit un 401. Les jetons existants gardent la règle actuelle (pas d'entrée ⇒ `full`). Sans cela, une perte du KV rendrait `full` un jeton d'agent.

**Tenant.** Un jeton `assist` ou géré est refusé s'il se présente avec un en-tête de tenant. Budgets, audit, suspension et propositions vivent dans l'espace racine : changer d'en-tête ne remet rien à zéro.

Un champ présent mais mal typé rend l'entrée `corrupt` : le jeton tombe en `read`, comme aujourd'hui.

### 7.5 Règles de sûreté

1. **Fermé par défaut pour `assist`.** Erreur KV, entrée illisible, budget illisible, mode de validation indéterminé, écriture d'audit impossible : refus.
2. **Une seule porte.** Tout chemin qui exécute un outil pour un jeton MCP passe par `isToolAllowedForAccess` : le transport (listage et appel) et l'exécuteur de Custom Tools, étape par étape. Le bac à sable et le terrain de jeu du dashboard s'exécutent en session admin et n'en relèvent pas.
3. **Toute route qui accepte un jeton MCP** refuse un jeton révoqué, suspendu, expiré ou géré sans entrée : transport, bundle de skills, projections.
4. **Le contenu ne va pas au journal.** L'audit garde l'outil, l'effet, l'issue et une cible sans contenu (chemin de note, nom d'hôte, identifiant d'aperçu ou de proposition). Tu vois chaque appel, pas ce qu'il transportait.
5. **Une décision humaine exige une session navigateur admin.** `Authorization` et `?token=` sont déjà refusés (`browser-session-step.ts:60-72`). Il reste le cookie, qui est le jeton admin lui-même : **un agent ne doit jamais détenir un jeton admin**, et AGT-05 le fait respecter.
6. **Ce qu'un agent écrit est marqué.** Toute note écrite par un jeton `assist` reçoit `agent: <libellé>` dans son frontmatter, à chaque écriture, quel que soit le contenu fourni. `provenance: external` n'est jamais rétrogradé. Une note qui porte `agent:` est encadrée comme contenu non fiable quand elle est relue.
7. **Les dossiers réservés.** `Memory/` et le chemin du profil en mode vault ne peuvent jamais figurer dans la zone d'écriture d'un jeton `assist`. Les zones d'agents vivent sous `Agents/`.
8. **Les notes d'agents ne se diffusent pas seules.** Ce qui est sous `Agents/` est exclu de la recherche, des notes récentes, des notes à resurgir et du listage des ressources `vault://` pour les autres jetons. La lecture par chemin explicite reste possible, encadrée.

### 7.6 Stockage ajouté

Toutes ces clés vivent dans l'espace racine. Les fichiers qui les lisent sont ajoutés à la liste de `tests/contract/kv-allowlist.test.ts`, et les préfixes aux filtres d'exclusion de `src/core/full-export.ts` et `src/core/backup.ts`.

| Clé | Contenu | Rétention |
| --- | --- | --- |
| `audit:<deviceId>:<horodatage>-<aléa>` | Un événement par clé, sur le modèle de `unipile/lib/audit.ts` | Écritures, validations, refus : 90 jours. Lectures : 14 jours |
| `approvals:index:<id>` | Métadonnées d'un aperçu : outil, appareil, dates, issue. Jamais le texte du message | 30 jours après l'échéance |
| `budget:<deviceId>:<jour UTC>:<type>` | Compteur | 48 heures |
| `proposals:<id>` | Une proposition du brain, immuable | En attente : sans fin. Décidée : 30 jours |

Un refus de validation ne supprime plus la trace : il met à jour les métadonnées.

### 7.7 Non-régression

Vérifiée par `tests/regression/personal-brain-*.test.ts`, écrits avant le code qu'ils protègent.

| Cas | Attendu |
| --- | --- |
| Jeton statique sans entrée d'appareil | `full`, tous les outils, aucun filtre, en-tête de tenant accepté |
| Appareil existant en `read`, `memory` ou `full` | Mêmes outils listés et appelables qu'avant, un par un, mêmes schémas |
| Client OAuth existant | Même niveau ; le consentement présélectionne toujours `memory` |
| Instance en `KEBAB_APPROVAL_MODE=confirm` | Envois inchangés pour `full` |
| Outils d'agenda, GitHub, Linear en `full` | Exécution directe, comme avant |
| Vault GitHub et vault KV sans zones | Lectures, écritures et recherches inchangées, hors dossier `Agents/` |
| Skills v2, relais, bundle, `skill://` par `resources/*` | Inchangés ; la réponse `initialize` de la génération 2025 est identique |
| `my_context` avec un seul profil lié | Sortie identique à l'octet près |
| Outil API `POST` déjà enregistré comme non destructif | Inchangé pour `read`, `memory`, `full` ; `open` pour `assist` |
| Instantané de contrat | Seuls changements : champs `effect`, `egress`, `approval`, et les nouveaux outils |

### 7.8 Risques qui restent, dits franchement

- **Exfiltration par la lecture.** Dès qu'un outil `egress` est dans la liste d'un jeton `assist`, un contenu piégé peut faire sortir tout ce que ce jeton sait lire. Rien dans ce document ne l'empêche. On le réduit en retirant ces outils de la liste, en restreignant `vaultRead`, et en traçant chaque nom d'hôte.
- **Le lien relayé par l'agent.** L'agent est le seul à te transmettre un lien de validation. Un agent compromis peut t'envoyer un lien qui imite ton instance. Le chemin sûr est l'onglet Approvals du dashboard, ouvert depuis ton favori.
- **L'archivage.** `gmail_label`, s'il est dans la liste, peut retirer un mail de la boîte de réception. C'est réversible, mais ça peut cacher une alerte.
- **Les redirections.** Le refus de l'origine de l'instance (AGT-05) porte sur les origines connues à l'exécution. Il ne peut pas énumérer tous les alias.
- **Un appel à un outil non listé** est rejeté par le SDK avant notre code : il apparaît dans le journal des requêtes, pas dans l'audit de l'appareil.

### 7.9 Conventions de réalisation

- Interface et descriptions d'outils en anglais, comme l'existant. Specs en français.
- Configuration lue par `getConfig()`, jamais par `process.env`.
- Toute nouvelle route contient `composeRequestPipeline(` ou `withAdminAuth(` ; une route de décision ajoute `browserSessionStep`.
- Chaque nouvel outil : `defineTool({` dans un `manifest.ts`, `toolCount` dans `src/core/registry.ts`, instantané de contrat régénéré, compteurs de `README.md`, `content/docs/connectors.md` et `scripts/registry-test.ts` mis à jour.
- Chaque exigence a au moins un test qui porte son identifiant dans son titre.
- Fini = ce que la CI exécute : `lint`, `typecheck`, `format:check`, `lint:unused`, `npm test`, `build`, `size:check`, couverture, intégration.
- Commits conventionnels, fusion par squash. `release-please` tient le journal des changements.

## 8. Exigences

Priorité : **M** indispensable, **S** souhaitable, **C** si le temps le permet. Les M d'un lot sont sa définition de fini.

### Lot 0 — Préalables (taille S)

| ID | P. | Exigence | Critères d'acceptation |
| --- | --- | --- | --- |
| FIX-01 | M | `notion_search` ne suppose plus qu'une propriété `title` contient du texte riche. **Livré** (`5e0ad15`). | `src/connectors/notion/lib/__tests__/search-title.test.ts`. |
| FIX-02 | S | `.planning/STATE.md` et `ROADMAP.md` reflètent l'état réel : v0.19 livrée, jalon en cours = ce cahier des charges. | Relecture. |

### Lot A — Garde-fous de l'agent autonome (taille L, trois PR)

**But.** Qu'un jeton confié à un agent sans surveillance ne puisse appeler aucun outil dont l'effet n'est ni borné, ni proposé, ni validé, ni explicitement autorisé.

#### A1 — La porte

Ancrages : `src/core/types.ts`, `src/core/tool-access.ts`, `src/core/devices.ts`, `src/core/token-scope.ts`, `app/api/[transport]/route.ts:122-131, 210, 258`, `src/connectors/custom-tools/runner.ts:597`, `src/connectors/api/store.ts`, `scripts/contract-test.ts`, `app/oauth/authorize/authorize-form.tsx`, `app/config/tabs/devices.tsx`, `app/api/admin/devices/route.ts`, `app/api/welcome/device-claim/route.ts`, `src/core/config-proposals.ts:99, 217`, `src/connectors/house/tools/config-tool.ts:58`, `src/connectors/context/tools/setup.ts:115-122`.

| ID | P. | Exigence | Critères d'acceptation |
| --- | --- | --- | --- |
| AGT-01 | M | Champs `effect`, `egress`, `approval` (§7.1, §7.3) sur les deux types d'outil et dans `ToolContract`. Niveau `assist` partout où le niveau est énuméré. `isToolAllowedForAccess(tool, ctx)` applique le tableau du §7.2 ; `ctx` porte le niveau, la liste d'outils et le mode de validation. Les trois sites d'appel passent le contexte. Message de refus propre à `assist`. | Test de contrat `tool-effects` : tout outil destructif a un `effect`, aucun autre n'en a, `memoryWrite === (effect === "memory")`, les 43 outils correspondent au tableau du §7.1. Tests de la porte : 4 niveaux × chaque ligne du §7.2. `tools/list` d'un jeton `assist` sans liste : aucun outil `open`, `external` ni `egress`. |
| AGT-03 | M | Effet des outils dynamiques calculé à l'appel (§7.1). À la création, un outil API non `GET` est enregistré `destructive: true` ; les outils stockés ne sont pas réécrits ; l'éditeur signale les incohérents. | Tests : outil `POST` stocké non destructif ⇒ refusé en `assist`, inchangé ailleurs. Custom Tool avec une étape destructive ⇒ `open`. Chaque étape d'un Custom Tool repasse par la porte avec le contexte de l'appelant. |
| AGT-04 | M | Liste d'outils par jeton, **jeton géré** et **refus de l'en-tête de tenant** (§7.4). Un appareil créé depuis le dashboard ou par invitation est géré et reçoit un niveau explicite, présélectionné sur `memory`. L'invitation porte le niveau choisi. | Tests `devices` : chaque champ préservé par chacun des quatre écrivains ; entrée corrompue ⇒ fermé. Tests transport : outil hors liste absent et refusé ; liste ∩ connecteurs. Test : entrée supprimée d'un jeton géré ⇒ 401 ; jeton hérité sans entrée ⇒ `full`. Test : écriture KV en échec ⇒ création en échec, aucun jeton activé. Test : jeton `assist` + en-tête de tenant ⇒ refus. |
| AGT-05 | M | **L'agent ne peut pas se valider lui-même.** (a) Un jeton qui ouvre le dashboard (`isAdminTokenId`) ne peut pas passer en `assist` ; s'il s'y trouve, toute décision de validation ou de proposition est refusée. (b) Les outils qui chargent une URL refusent les origines de l'instance : origine de la requête, origine publique configurée, URL Vercel du déploiement, `localhost` du port courant. | Tests : mise en `assist` refusée ; décision refusée dans le cas dégradé ; chaque origine refusée, à chaque saut de redirection. |
| AGT-06a | M | **Suspension et expiration**, portées par `deviceAccessFromState` pour couvrir toutes les routes (§7.5, règle 3). Réversible depuis le dashboard sans toucher aux réglages. | Tests : transport et bundle refusent un jeton suspendu, expiré, géré sans entrée ; la reprise rétablit l'accès à l'identique. |
| AGT-10 | M | **Pas d'auto-élévation.** `validateConfigChange` refuse à un jeton `assist` tout changement qui porte sur un appareil ou sur l'activation d'un outil. `assist` n'est jamais proposable par `kebab_config`. En `assist`, `kebab_setup` et `skill_template_install` sont refusés, et `my_context_update` aussi jusqu'au lot B. | Tests des actions aux quatre niveaux. |
| AGT-13 | M | **Préréglage chief of staff** défini comme constante du cœur (`src/core/device-presets.ts`) : niveau, liste d'outils par défaut, zone `Agents/<nom>/`, budgets, durée des aperçus. Utilisé par AGT-09 et par COS-01. | Test : la constante ne contient aucun outil `open`. |

#### A2 — Le vault et les URL

Ancrages : `src/connectors/vault/lib/backend.ts:138-154`, `src/connectors/vault/lib/select.ts`, `src/connectors/vault/resources.ts`, `src/connectors/vault/tools/vault-write.ts:43-72`, `src/core/untrusted-content.ts:119-126`, `src/core/url-safety.ts`, `src/connectors/browser/schemas.ts:28-39`.

| ID | P. | Exigence | Critères d'acceptation |
| --- | --- | --- | --- |
| AGT-08 | M | **Zones du vault.** Le backend rendu aux outils et aux ressources est enveloppé selon l'appelant (`scopedVaultBackend`). `write`, `delete` et `move` (origine et destination) exigent un dossier d'écriture. `read`, `list`, `tree`, `search`, `recent`, `stats`, `linkCandidates`, `dueCandidates` filtrent sur les dossiers de lecture. L'enveloppe définit explicitement les deux méthodes facultatives. Chemins normalisés avant comparaison : NFC, barres multiples, barre initiale, segments `.` et `..` refusés. Règles 6, 7 et 8 du §7.5. Budget `vaultWrites`. | Test : pour chaque clé de l'interface `VaultBackend`, un cas dans la zone et un hors zone ; une méthode ajoutée à l'interface sans cas fait échouer le test. Contournements par `..`, casse, encodage, barre finale. `assist` sans `vaultWrite` ⇒ aucune écriture. `Memory/` et le chemin du profil refusés dans une zone `assist`. Marquage `agent:` imposé ; `external` conservé ; encadrement à la relecture. Une note sous `Agents/` absente des quatre listages d'un autre jeton, lisible par chemin. `my_context` en mode vault reste servi. |
| AGT-14 | M | **Outils `egress` en `assist`** (§7.2) : listage obligatoire, `context_name` refusé, budget `egress`, nom d'hôte dans l'audit. | Tests : absent du `tools/list` du préréglage ; refus de `context_name` ; plafond ; ligne d'audit avec l'hôte et sans le chemin ni la requête. |
| AGT-15 | M | **Restrictions de paramètres** du §7.2 pour `gmail_label` et `notion_update`. | Un test par restriction ; inchangé en `full`. |

#### A3 — Validation, budgets, audit

Ancrages : `src/core/approval-gate.ts:152-333`, `src/core/approvals.ts:170-271`, `app/api/approvals/[id]/route.ts`, `src/core/logging.ts`, `src/core/rate-limit.ts`, `app/config/tabs.tsx:152-245`, `app/config/page.tsx:20-58`, `app/sidebar.tsx:30-67`, `tests/ui/sidebar-nav.test.tsx:38-53`, `src/core/full-export.ts:52-64`, `src/core/backup.ts:121`.

| ID | P. | Exigence | Critères d'acceptation |
| --- | --- | --- | --- |
| AGT-02 | M | **Garde générique du transport** (§7.3) pour tout outil `outbound` sans garde propre, quand l'appelant est `assist`. En `assist`, tout outil `outbound` est refusé si le mode de validation est `confirm`. Un aperçu n'est consommable que par l'appareil qui l'a créé. `approvalTtlSeconds` par appareil. | Test de contrat : tout outil `outbound` est soit `approval: "own"`, soit couvert par la garde. Tests : aperçu, lien, rien d'exécuté ; exécution unique avec les arguments **stockés** ; autre appareil refusé ; `assist` + `confirm` ⇒ refus ; `full` ⇒ exécution directe et schéma inchangé. |
| AGT-06b | M | **Budgets** du §7.4, par jour UTC, dans l'espace racine. Dépassement ⇒ refus explicite. En `assist`, la limite de débit par requête s'applique même si elle est désactivée pour l'instance, une fois le niveau résolu. | Tests : plafond ; changement de jour ; KV en erreur ⇒ refus en `assist`, inchangé ailleurs ; en-tête de tenant sans effet ; rotation du jeton sans remise à zéro. |
| AGT-07 | M | **Audit et onglet Approvals** (§7.5 règle 4, §7.6). Pour un jeton `assist` : un événement par appel d'outil, écrit et attendu **avant** l'exécution quand l'outil n'est pas une lecture ; chaque création, validation, refus et consommation d'aperçu. Routes admin de lecture. Onglet **Approvals** : aperçus en attente avec lien de décision, historique, et activité par appareil. | Tests : relecture depuis un store neuf ; aucun argument ni texte de message ; rétentions ; écriture d'audit en échec ⇒ outil non exécuté ; clé par `deviceId`, stable après rotation. Test UI de l'onglet et de la navigation. Clés exclues de l'export et de la sauvegarde. |
| AGT-09 | M | **Test d'injection permanent.** Avec un jeton portant le préréglage AGT-13, parcourir tout le registre, plus un outil API `GET`, un outil API `POST` et un Custom Tool de test. Chaque outil d'écriture ou `egress` finit dans un des quatre états : exécuté dans la zone du jeton, proposé, mis en validation, refusé. | Dans `npm test`. Un outil destructif ajouté sans `effect` fait échouer la suite. |
| AGT-11 | S | L'onglet Devices montre par appareil : niveau, outils permis, zones, dernier appel, budget du jour, Suspendre et Reprendre, expiration. | Test UI. |
| AGT-12 | M | `docs/SECURITY.md` décrit niveaux, effets, modèle de menace et risques du §7.8. `docs/API.md` et `.env.example` à jour. | Relecture. |

### Lot B — File de propositions du brain (taille M)

**But.** Qu'un agent puisse enrichir le profil et les skills sans jamais les modifier lui-même. Le type `fact` arrive avec le lot C.

**Conception.**

- Un store propre, pas une surcouche des aperçus de 15 minutes. Une proposition est **immuable** : `{ id, type, author: { deviceId, label }, source, target, payload, payloadDigest, base, createdAt }`, plus un état de décision séparé.
- **Ce qui est affiché est ce qui est appliqué.** L'acceptation envoie `payloadDigest` et `base`. Le serveur compare avant d'écrire. Si la cible a changé depuis la proposition, c'est un conflit : rien n'est écrit, l'écran montre le diff contre l'état courant.
- **Retoucher** crée une décision « acceptée avec modification » qui garde la proposition d'origine et le texte appliqué.
- **Affichage.** Le contenu d'un agent est rendu en texte brut, jamais en Markdown interprété ni en lien cliquable. Les caractères invisibles ou de sens d'écriture et les commentaires HTML sont rendus visibles. La source est libellée « déclarée par l'agent ».
- **Plafonds.** 50 propositions en attente par appareil, 200 pour l'instance. Au-delà : refus, jamais de suppression silencieuse.
- **Lot.** L'acceptation groupée ne vaut que pour des ajouts de faits sans conflit. Jamais pour un profil ni pour une skill.
- **Pas de lien.** `brain_proposals` rend des identifiants et des états. L'agent te dit d'ouvrir l'onglet Proposals ; il ne te transmet pas d'URL.
- **Profil en mode vault.** L'application passe par le backend du vault avec contrôle de version, pas par `saveProfile`.

Ancrages : nouveau `src/core/brain-proposals.ts` ; `src/connectors/context/tools/my-context.ts:127-172` ; `src/connectors/context/manifest.ts:22-30` ; `src/connectors/skills/manifest.ts`, `store.ts:330, 471-597`, `lib/bundle.ts:30-60` ; `src/core/profiles.ts:38, 311-352` ; `app/api/config/proposals/` ; onglet, navigation et tests de navigation comme pour AGT-07.

| ID | P. | Exigence | Critères d'acceptation |
| --- | --- | --- | --- |
| PRP-01 | M | Store des propositions (§7.6), types `profile` et `skill`, extensible. `source` obligatoire. Plafonds et budget. Création et décision ajoutées à l'audit. | Tests : création ; plafonds par appareil et global ; source vide refusée ; budget ; immutabilité ; rétention des décidées. |
| PRP-02 | M | En `assist`, `my_context_update` crée une proposition `profile` et rend son identifiant. En `memory` et `full`, comportement inchangé. Paramètre facultatif `profile`, limité aux profils liés au jeton. | Tests des quatre niveaux. Aucune version de profil avant acceptation, en mode inline comme en mode vault. Profil non lié refusé. |
| PRP-03 | M | Outil `skill_propose` (`effect: "memory"`) : crée ou modifie une skill, **en proposition à tous les niveaux**. Nom conforme aux règles Agent Skills. Frontmatter limité à `name`, `description`, `tags`, `arguments` ; `allowed-tools` et toute clé inconnue refusés. Fichiers annexes dans les limites du store, **sans extension exécutable** (`.sh`, `.bash`, `.zsh`, `.py`, `.js`, `.mjs`, `.cjs`, `.ts`, `.ps1`, `.bat`, `.cmd`, `.rb`, `.pl`, `.php`). | Tests : rien de créé avant acceptation ; chaque refus ; acceptation ⇒ version N+1 avec l'auteur. Le diff montre chaque fichier et le frontmatter entier. |
| PRP-04 | M | Routes de décision et onglet **Proposals** : liste par type, diff, source, auteur, date ; accepter, refuser, retoucher ; conflit ; acceptation groupée restreinte. L'historique des profils passe de 10 à 50 versions, avec un plafond d'un mégaoctet par profil. | Test UI des gestes. Test : jeton MCP ⇒ refus. Test : empreinte différente ⇒ refus. Test : conflit ⇒ aucune écriture. Test de rendu : lien, balise et caractère invisible affichés comme texte. |
| PRP-05 | M | Outil `brain_proposals` (lecture) : propositions de l'appareil appelant, par état, avec l'issue. Un jeton `full` voit celles de tous. | Tests de cloisonnement ; aucune URL dans la réponse. |
| PRP-06 | M | **Profils composés** (`profiles`). `my_context` rend chaque profil dans l'ordre, sous un titre qui le nomme. Un seul profil lié : sortie inchangée. Un profil disparu est ignoré. L'onglet Devices permet de choisir et d'ordonner. | Tests `devices` et `my_context` (ordre, absent, non-régression à l'octet). Test UI. |
| PRP-07 | S | Taux de propositions traitées, dans l'onglet et dans `kebab_weekly_recap`. | Test `usage`. |

### Lot C — Mémoire factuelle minimale (taille M)

**But.** Des faits datés et sourcés, que tous les clients retrouvent, et qu'un agent ne peut que proposer.

**Format.** Une note par sujet, `Memory/<slug>.md`, lisible telle quelle par Obsidian et par Basic Memory :

```markdown
---
title: Maria Dupont
type: memory
updated: 2026-11-29
---

# Maria Dupont

## Observations

- [préférence] Préfère les réunions le matin #agenda (source: Telegram, 2026-11-29)

## Relations

- travaille_chez [[Cartelis]]
```

- **Identifiant d'un fait :** les 8 premiers caractères du SHA-256 de la ligne normalisée, calculé à la lecture. Rien n'est stocké dans la ligne ; une retouche à la main ne casse rien.
- **Ce que contient `Memory/` :** ce que tu as validé, et ce qu'un client de niveau `memory` ou `full` y a écrit directement. Jamais ce qu'un jeton `assist` a écrit seul (§7.5, règle 7).
- **Remplacement :** accepter une proposition qui porte `replaces` substitue la ligne visée. L'historique est celui du vault.

Ancrages : nouveau connecteur de base `memory`, qui utilise le backend du vault même si le connecteur `vault` est désactivé ; nouveau `src/connectors/memory/lib/format.ts` ; `src/connectors/vault/lib/search-rank.ts` ; `src/connectors/context/manifest.ts:25` et `content/skill-templates/remember/SKILL.md:24-25`, qui doivent désormais orienter vers `memory_remember` ; `tests/evals/recall/`.

| ID | P. | Exigence | Critères d'acceptation |
| --- | --- | --- | --- |
| MEM-01 | M | Analyseur et écrivain du format. Aller-retour sans perte, y compris sur une note éditée à la main ; les lignes non reconnues sont conservées telles quelles. | Tests d'aller-retour ; test de fuzz sur le modèle de `render.fuzz.test.ts` ; identifiants stables. |
| MEM-02 | M | `memory_remember(subject, fact, category, source, tags?, replaces?)`, `effect: "memory"`. `assist` ⇒ proposition `fact` (type ajouté au store du lot B, avec les faits proches affichés dans l'onglet). `memory` et `full` ⇒ écriture directe. Le retour liste jusqu'à 5 faits proches. Doublon exact ⇒ aucune écriture, signalé. | Tests des quatre niveaux ; remplacement ; doublon ; création de la note ; contrôle de version du vault ; acceptation groupée de faits sans conflit. |
| MEM-03 | M | `memory_recall(query?, subject?, k?)` : cherche dans `Memory/` avec le classement existant, dans les zones de lecture du jeton. Rend sujet, fait, catégorie, source, date, identifiant. | Tests de classement, de cloisonnement, de vault vide, de vault KV sans GitHub. |
| MEM-04 | M | `memory_forget(id)`, `effect: "open"` : suppression réelle de la ligne. | Tests : niveaux ; identifiant inconnu ; note conservée. |
| MEM-05 | M | **Jeu d'évaluation.** `tests/evals/recall/` : un vault d'exemple, 20 questions avec la note attendue, et `npm run eval:recall` qui calcule le rappel dans les 5 premiers résultats. Le même script s'exécute contre une instance réelle avec un fichier de questions local, hors dépôt. | Le jeu d'exemple passe en CI avec un seuil de 16/20. Le mode instance est documenté. |
| MEM-06 | M | **Mémoire de travail d'un agent.** Convention documentée pour sa zone : `Agents/<nom>/state.md`, `journal/AAAA-MM-JJ.md`, `inbox.md`. Aucun nouvel outil. Les instructions du connecteur de contexte et le gabarit `remember` orientent vers `memory_remember`. | `docs/rituals/README.md` complété ; tests des gabarits à jour. |
| MEM-07 | S | L'onglet Memory du dashboard affiche les sujets de `Memory/` et le nombre de faits. | Test UI. |

Volontairement absent : embeddings, cache d'écriture KV et commit Git groupé. À rouvrir si MEM-05 échoue sur les vraies questions, ou si l'audit montre des conflits 409 ou plus de 50 commits par jour.

### Lot D — Skills par le protocole (taille S, indépendant)

**But.** Que Claude et Claude Code chargent les skills de Kebab nativement, et qu'une suite officielle le constate.

**Faisabilité : établie.** `@modelcontextprotocol/server/ext/skills` exporte `SkillsExtension`, à attacher au serveur dans l'initialiseur du transport. Essayé de bout en bout contre `mcp-handler` 2.4.0. Le SDK ajoute lui-même `resultType`, `ttlMs` et `cacheScope` aux résultats de la génération 2026.

**Référence normative.** La page bêta de `ext-skills`, pas la SEP figée. En cas d'écart avec ce document, elle gagne.

Ancrages : `app/api/[transport]/route.ts:199, 386, 451-470`, `src/core/resources.ts`, `src/connectors/skills/lib/library.ts:234-288`, `src/connectors/skills/store.ts:330`, `.github/workflows/ci.yml:89-97`.

| ID | P. | Exigence | Critères d'acceptation |
| --- | --- | --- | --- |
| SKX-01 | M | Extension `io.modelcontextprotocol/skills` et capacité `resources`, déclarées **seulement** pour une requête de la génération 2026-07-28 (détection par l'en-tête de version et le corps déjà analysé). | Test `server/discover`. Test : la réponse `initialize` 2025 est identique à l'octet près à celle d'avant. |
| SKX-02 | M | `skills/list` filtré par les tags du jeton. Chaque entrée : `uri`, frontmatter tel quel, `resources` complet avec `digest` et `size` calculés sur **les octets servis**. Skill distante, rafraîchie à la lecture : `resources: "dynamic"`. `cacheScope` privé, `ttlMs` de 60 000. | Tests ; deux jetons aux tags différents reçoivent deux listes ; l'empreinte annoncée égale celle des octets lus par `resources/read`. |
| SKX-03 | M | `skills/get` répond pour toute skill servie au jeton. URI inconnue ou hors portée ⇒ `-32602`, sans distinguer. `resources/read` d'un fichier de skill non servi ⇒ `-32602` (aujourd'hui `-32603`). | Tests des trois cas. |
| SKX-04 | M | Le dernier segment de l'URI et le `name` de la ressource sont égaux au `name` du frontmatter. Une skill dont le nom ne respecte pas les règles Agent Skills n'est pas servie par l'extension ; elle reste servie par les outils, et l'onglet Skills le signale. | Tests ; aucun canal existant modifié. |
| SKX-05 | M | Conformité : `@modelcontextprotocol/conformance`, version épinglée, scénarios `sep-2640-skills-enumeration`, `-manifest`, `-directory`, lancés par un script du dépôt et par la CI contre un serveur réel où une skill avec un fichier annexe a été semée. Le script échoue si un contrôle est `SKIPPED` ou en échec. | Tâche CI verte, avec la garde amont des workflows. |
| SKX-06 | M | `docs/CLIENTS.md` et l'ADR 0003 décrivent le canal natif. Le relais et les outils `skills_*` restent. | Relecture. |
| SKX-07 | S | Les chargements natifs comptent dans les compteurs par skill ; « dernière utilisation » affichée. | Test `usage`. |

Le constat sur Claude (web) et Claude Code réels ne peut pas être fait depuis la CI : il figure dans la recette du lot E (T10).

### Lot E — Kit chief of staff (taille M)

**But.** Passer d'un brain à un chief of staff en une à deux heures, avec des réglages sûrs par défaut.

| ID | P. | Exigence | Critères d'acceptation |
| --- | --- | --- | --- |
| COS-01 | M | **Préréglage « Chief of staff »** dans l'onglet Devices, à partir de la constante AGT-13 : nom, liste d'outils modifiable avant création, profils `default` + `cos-rules` (créé vide s'il manque). Le jeton créé est géré. Refusé si ce jeton ouvrirait le dashboard. | Test UI. Test : l'appareil créé porte exactement les réglages du préréglage. |
| COS-02 | M | **Projections.** `GET /api/projections/[format]` avec le jeton de l'appareil : `claude-md`, `agents-md`, `soul-md`, `user-md`. Contenu : les profils du jeton, puis un bloc de contrat généré (séquence de démarrage, règle de proposition, règle de validation, zone de travail). | Tests par format ; sans jeton ⇒ 401 ; jeton suspendu ⇒ 401 ; la sortie ne contient ni le jeton présenté ni la valeur d'aucune variable de configuration. |
| COS-03 | M | **Modèle de runtime** dans `docs/examples/chief-of-staff/` : `Dockerfile`, `start.sh` (tmux et cron), `crontab`, `scripts/brief.sh`, `.mcp.json`, `.claude/settings.json` en mode `dontAsk`, `CLAUDE.template.md` copié au démarrage (le dépôt ignore tout fichier `CLAUDE.md`), README pas à pas. Variables listées, aucune valeur. Jeton d'abonnement ou clé API. Claude Code ≥ 2.1.331. | Construction de l'image en CI, avec la garde amont. `shellcheck` sur les scripts. Test : aucun motif de secret dans le dossier. |
| COS-04 | M | **Rituels sans surveillance**, en gabarits : `chief-of-staff-brief` (agenda, mails, `vault_due`, état, propositions en attente ; n'écrit rien de durable) et `chief-of-staff-review` (relit le journal de la semaine ; ne produit que des propositions et un résumé). `ORDER` et `EXPECTED` mis à jour. | Tests des gabarits. `npm run gen:skill-templates` sans dérive. |
| COS-05 | M | **Recette** `docs/CHIEF-OF-STAFF.md` : T1 à T7 du tuto ; T8 mail piégé ; T9 un fait validé est restitué par un second client ; T10 Claude (web) et Claude Code listent une skill sans relais. Chaque test dit où lire sa preuve dans le dashboard. | Relecture ; les lignes d'audit attendues sont nommées. |
| COS-06 | S | **Second runtime.** Section Hermes : `mcp_servers`, `skills.external_dirs` alimenté par `/api/skills/bundle`. Aucun code. | Relecture. |
| COS-07 | M | README, landing et `docs/CLIENTS.md` présentent les deux marches : le brain seul, puis le chief of staff. | Relecture ; `npm run test:doc-counts` vert. |

## 9. Plan de livraison

| PR | Contenu | Porte de sortie |
| --- | --- | --- |
| 1 | Ce cahier des charges, ADR 0006, FIX-01, **A1** | CI verte ; non-régression du §7.7 |
| 2 | **A2** | CI verte |
| 3 | **A3** | CI verte ; AGT-09 |
| 4 | **Lot B** | CI verte |
| 5 | **Lot C** | CI verte ; `eval:recall` ≥ 16/20 sur le jeu d'exemple |
| 6 | **Lot D** | CI verte ; suite de conformité |
| 7 | **Lot E** | CI verte ; construction du modèle |
| Release | Fusion de la PR `release-please` | Étiquette publiée ; vitrine déployée ; `/api/health` à la nouvelle version |
| Instance | Mise à jour de l'instance personnelle par *release sync* | `/api/health` à la nouvelle version ; un `tools/list` réel |

- Chaque PR est fusionnée par squash sur `main` et laisse `main` livrable. Entre A1 et A3, le niveau `assist` existe et il est déjà plus fermé que `memory` pour tout ce qui sort ; il n'est proposé dans le dashboard qu'à partir de A3.
- **Retour arrière.** Tous les champs ajoutés sont facultatifs et aucune migration ne réécrit de donnée. Un appareil `assist` relu par une ancienne version tombe en `read` (valeur inconnue ⇒ fermé). Un jeton géré relu par une ancienne version sans entrée retomberait en `full` : ne pas revenir en arrière sans avoir révoqué les jetons gérés.
- **Après la mise à jour de l'instance**, quatre gestes restent à toi : créer l'appareil avec le préréglage, brancher Google, vérifier le mode de validation, fournir tes 20 questions.

## 10. Reporté ou coupé

| Élément du brainstorm | Sort | Pourquoi |
| --- | --- | --- |
| Export Agent Plugins, plugin Claude | Reporté | Aucun parcours ne l'exige. ChatGPT a retiré l'import de skills |
| Miroir Git des skills, `npx skills add` | Reporté | Le bundle authentifié couvre Claude Code, Codex et Hermes |
| Contrat multi-fournisseurs, adaptateurs Mem0 / Honcho / Supermemory | Coupé de la v1 | Un seul stockage, une seule recherche. La règle « le stockage d'abord » suffit à ne rien fermer |
| Embeddings (niveau « Cheap ») | Conditionnel | Décidé par MEM-05 sur les vraies questions |
| Document « Basic Memory à côté de Kebab » | Coupé | Le format de MEM-01 le rend possible sans rien écrire |
| Import des mémoires natives (Claude, ChatGPT) | Reporté | Utile, mais c'est un parcours d'amorçage, pas un parcours du chief of staff |
| Cache KV + commit Git groupé | Conditionnel | Voir lot C |
| Diff visuel entre versions de skill | Absorbé | Le diff de PRP-04 le fournit |
| Sélecteur stockage × recherche | Coupé | Le choix KV ou GitHub existe déjà |
| Profils d'outils par jeton | **Avancé** en lot A (AGT-04) | Ce n'était pas du confort, c'est une barrière |
| Mémoire cloisonnée par casquette | Reporté | Les zones de lecture (AGT-08) le permettent déjà à la main |
| Notification du propriétaire (Telegram, mail) | Coupé | Kebab reste passif ; le runtime relaie |
| Suivi de contamination entre lecture et écriture | Coupé | Voir §6 |
| Épinglage de la cible par outil (tel dépôt, telle base) | Reporté | Les écritures GitHub et Linear passent sous validation ; l'aperçu montre la cible |
| Aperçu d'agenda sur mesure (invités relus côté serveur) | Reporté | La garde générique montre déjà les arguments exécutés |
| Multi-utilisateurs, SaaS, Gemini | Hors périmètre | Inchangé |

Restes de l'audit de novembre, à traiter par son propre CDC et non ici : les trois sources de vérité de la configuration (`src/core/env-store.ts:143`), le jeton d'installation facultatif et l'état d'amorçage publié par `/api/health`.

## 11. Plan de preuve

Ce qui montre que le résultat est juste, sans passer par un avis.

| Preuve | Outil | Couvre |
| --- | --- | --- |
| Tests de contrat sur le registre | `npm test` | AGT-01, 02, 09 |
| Suite de conformité officielle | `@modelcontextprotocol/conformance` | SKX-05 |
| Clients réels | Claude web, Claude Code, ChatGPT, MCP Inspector | SKX-06, non-régression |
| Jeu de 20 questions | Script de `tests/evals/recall/` | MEM-05, troisième preuve de la vision |
| Mail piégé | Recette T8 + AGT-09 | Deuxième preuve de la vision |
| Cinq jours de fonctionnement | Journal durable de l'instance | Première preuve de la vision |
| Testeur externe | Déploiement du kit sans aide, chronométré | COS-03, P12 |
| Taux de propositions traitées | Compteur de la file | Critère d'arrêt de la vision |

## 12. Risques de réalisation

| Risque | Parade |
| --- | --- |
| Le lot A touche la porte d'autorisation, par où passe chaque appel | Tests de non-régression du §7.7 écrits d'abord ; lot A livré en trois PR ; instantané de contrat relu ligne à ligne |
| Classer 43 outils d'écriture à la main laisse passer une erreur | Défaut `open` ; test de contrat adossé au tableau du §7.1 ; AGT-09 parcourt le registre |
| L'extension Skills est en bêta et peut bouger | Version du SDK et de la suite de conformité épinglées ; le lot D est indépendant des autres |
| L'enveloppe du vault oublie une méthode | Un test énumère les clés de l'interface `VaultBackend`, facultatives comprises, et exige un cas par clé |
| La file de propositions n'est pas traitée | Compteur PRP-07 ; critère d'arrêt de la vision |
| L'aperçu générique d'un outil sous validation est moins lisible qu'un aperçu sur mesure | Il montre les arguments exacts qui seront exécutés ; un aperçu sur mesure par outil reste possible ensuite |
| Une perte du KV rend `full` un jeton d'agent | Jeton géré : sans entrée lisible, 401 (§7.4) |
| Une instance de testeur se met à jour au milieu d'un lot | Chaque PR laisse `main` livrable ; tout est facultatif et sans migration |

## 13. Non vérifié, et ce que toi seul peux fournir

**Je n'ai pas pu vérifier :**

- **Le droit d'usage de l'abonnement Max pour un agent permanent.** Les textes lus ne l'autorisent ni ne l'interdisent explicitement. La page légale de Claude Code dit que les limites annoncées « supposent un usage ordinaire et individuel ». Les conditions grand public interdisent l'accès automatisé « sauf via une clé API ou autorisation explicite ». La doc de Channels décrit pourtant elle-même un montage « always-on ». C'est le premier critère d'arrêt de la vision : le kit doit marcher aussi avec une clé API.
- **Le comportement réel de Claude avec l'extension Skills** : la matrice officielle dit oui, personne ne l'a essayé contre Kebab. C'est le test T10 de la recette.
- **L'écriture depuis ChatGPT** selon le plan : toujours contradictoire, non testé.
- Une limite relevée dans la doc de Channels : un serveur de canal qui négocie la révision 2026-07-28 ne peut pas livrer de messages. Cela concerne le plugin Telegram, pas Kebab, mais c'est à surveiller pour le kit.

**Toi seul peux fournir :**

1. **Les 20 vraies questions** de MEM-05, tirées d'une semaine de demandes réelles.
2. **Les transcripts** des deux sessions de brainstorm et du test sur Mac (les 6 messages), pour vérifier que les parcours du §4 sont les bons.
3. **Deux décisions** : rouvrir ou non l'option produit hébergé de l'ADR 0004 ; la licence (le dépôt est en AGPL-3.0, le brainstorm évoque Apache 2.0). Le changement de nom est sorti du périmètre.
4. **La liste d'outils** que tu acceptes de confier au chief of staff sans validation (effets `external` : Notion, libellés Gmail, brouillons).
5. **La place de Notion.** Ton usage réel y est (§1.1). Confirme que Notion reste un outil lu par les agents et que `Memory/` ne cherche pas à le remplacer.
6. **Le mode de validation de ton instance** (`KEBAB_APPROVAL_MODE`), à contrôler avant de brancher le chief of staff.

## 14. Sources

Lues le 29/11/2026, dans les dépôts officiels quand le site était inaccessible.

- Spec MCP 2026-07-28, journal des changements : `modelcontextprotocol/modelcontextprotocol`, `docs/specification/2026-07-28/changelog.mdx`
- SEP-2640 : même dépôt, `seps/2640-skills-extension.md` ; décisions et implémentations : `modelcontextprotocol/ext-skills`, `docs/decisions.md`, `docs/implementations.md`
- Matrice des clients : `docs/extensions/client-matrix.mdx`
- Conformité : `modelcontextprotocol/conformance`, `src/seps/sep-2640.yaml`
- Agent Plugins : `agentplugins/agent-plugins-spec`
- Claude Code : `code.claude.com/docs/en/` pages `channels`, `authentication`, `permission-modes`, `mcp`, `plugins-reference`, `legal-and-compliance`
- Conditions grand public : `anthropic.com/legal/consumer-terms`
- Hermes Agent : `NousResearch/hermes-agent`, `website/docs/user-guide/features/`
- Mem0 : `mem0ai/mem0`, `docs/migration/oss-v2-to-v3.mdx` ; Basic Memory : `basicmachines-co/basic-memory`, README
- Dépôt : `docs/adr/0003` à `0005`, `docs/audits/2026-11-audit-technique.md`, `docs/audits/2026-11-cdc-remediation.md`, `docs/specs/kebab-house-phase-0.md` à `phase-3.md`
