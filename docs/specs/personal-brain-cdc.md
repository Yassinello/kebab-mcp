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
6. **Cinq lots, dans cet ordre :** A. garde-fous de l'agent autonome → B. file de propositions → C. mémoire factuelle minimale → E. kit chief of staff. Le lot D (skills par le protocole) est indépendant et court, il se fait en parallèle.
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
| P5 | AGT-01, AGT-02, AGT-03, AGT-04 | **Absent** : tout `destructive` non gardé s'exécute en `full` | Test de contrat sur le registre |
| P6 | PRP-01, MEM-01, MEM-02 | **Absent**. `my_context_update` écrit directement (`my-context.ts:127-172`) | Test : un jeton `assist` ne produit qu'une proposition |
| P7 | AGT-08 | **Absent** : pas de zone d'écriture par jeton | Test : écriture hors zone refusée |
| P8 | PRP-02, PRP-04, PRP-06 | **Absent** | Test UI : accepter une règle crée une version du profil |
| P9 | PRP-04, COS-04 | **Absent** | Recette : revue traitée en moins de 5 minutes |
| P10 | SKX-01 à SKX-06, MEM-03 | `skill://` servi, extension non déclarée | Suite de conformité + Claude web et Claude Code réels |
| P11 | AGT-06, AGT-07 | Révocation livrée. Pas de suspension, journal éphémère par défaut (`logging.ts:176`) | Test : jeton suspendu ⇒ 401 ; journal relu après redéploiement |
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
| Ton budget | Une boucle épuise le quota ou inonde un tiers | Limite de débit désactivée par défaut, ouverte en cas d'erreur KV | AGT-06 |
| La trace | Tu ne peux pas reconstituer ce qu'il a fait | Journal en mémoire par lambda ; pas d'audit des validations | AGT-07 |
| Les outils API personnalisés | Un `POST` déclaré non destructif est appelable en lecture seule | `destructive: false` par défaut (`src/connectors/api/store.ts:103, 378`) | AGT-03 |

**Parti pris :** on ne cherche pas à détecter l'injection. On fait en sorte qu'un jeton d'agent ne puisse appeler aucun outil dont l'effet n'est ni proposé, ni validé, ni explicitement autorisé. Le suivi de contamination est hors périmètre.

**Tant que le lot A n'est pas livré, le chief of staff tourne en niveau `memory`,** avec les connecteurs réduits à ce qu'il lit et aux envois déjà gardés. C'est la consigne à appliquer au tuto dès maintenant.

## 7. Conception transverse

Ces règles valent pour tous les lots. Une exigence du §8 qui les contredit est une erreur du document.

### 7.1 Nature de l'effet d'un outil

Tout outil `destructive: true` déclare un champ `effect`. `memoryWrite` reste dans le type pour compatibilité et vaut exactement `effect === "memory"`.

| `effect` | Définition | Exemples |
| --- | --- | --- |
| `memory` | Écrit ou modifie le brain de l'utilisateur, sans rien supprimer | `my_context_update`, `vault_write`, `vault_append`, `vault_move`, `vault_save_article`, `skill_template_install`, `memory_remember`, `skill_propose` |
| `outbound` | Atteint une autre personne, ou modifie ce qu'une autre personne voit | `gmail_send`, `gmail_reply`, `google_chat_send_message`, `slack_send`, `slack_send_dm`, écritures LinkedIn et WhatsApp, `calendar_create`, `calendar_update`, `calendar_delete`, `calendar_rsvp`, `kebab_config` |
| `external` | Modifie un système tiers sans atteindre personne, de façon réversible | `gmail_draft`, `gmail_label`, écritures Notion, Linear, GitHub Issues, Airtable |
| `open` | Effet non borné ou irréversible | `composio_action`, `web_act`, `web_agent`, `apify_run_actor`, `gmail_trash`, `vault_delete`, `memory_forget`, Custom Tools, outils API non `GET`, outils d'administration |

La classification complète des outils existants est produite par le lot A et figée par l'instantané de contrat. En cas de doute, un outil est `open`.

### 7.2 Niveaux d'accès

Ordre : `read` < `memory` < `assist` < `full`. Le plus restrictif gagne entre l'espace racine et l'espace du tenant, comme aujourd'hui (`src/core/token-scope.ts`).

| Effet de l'outil | `read` | `memory` | `assist` | `full` |
| --- | --- | --- | --- | --- |
| Aucun (lecture) | Oui | Oui | Oui | Oui |
| `memory` | Non | Oui | Oui, **borné** : vault dans la zone d'écriture du jeton ; profil, faits et skills par proposition | Oui |
| `outbound` | Non | Non | Oui, **sous validation**. Refusé si l'instance est en `KEBAB_APPROVAL_MODE=confirm` | Oui, selon le mode de l'instance |
| `external` | Non | Non | Seulement si l'outil figure dans la liste du jeton | Oui |
| `open` | Non | Non | Non | Oui |
| `adminOnly` | Non | Non | Non | Oui |

`read`, `memory` et `full` ne changent pas de comportement. C'est le cœur de la non-régression.

### 7.3 Entrée d'appareil

Champs ajoutés à `DeviceKVEntry` (`src/core/devices.ts`). Tous facultatifs, tous préservés par le renommage, la rotation et les changements de portée.

| Champ | Type | Sens | Absent |
| --- | --- | --- | --- |
| `access` | ajoute `"assist"` | Niveau | Inchangé |
| `tools` | `string[]` | Liste d'outils autorisés, hors connecteurs de base | Pas de filtre ; aucun outil `external` en `assist` |
| `vaultWrite` | `string[]` | Préfixes d'écriture du vault | Pas de restriction, sauf en `assist` : aucune écriture |
| `vaultRead` | `string[]` | Préfixes de lecture du vault | Pas de restriction |
| `profiles` | `string[]` (max 5) | Profils servis dans l'ordre ; remplace `profile` s'il est présent | `profile` s'applique |
| `suspendedAt` | date ISO | Jeton suspendu | Actif |
| `expiresAt` | date ISO | Fin de validité | Sans fin |
| `approvalTtlSeconds` | 900 à 86 400 | Durée de vie des aperçus créés par ce jeton | 900 |
| `budgets` | `{ outboundPerDay, proposalsPerDay, externalPerDay }` | Plafonds quotidiens | Défauts : 30, 100, 100 en `assist` ; aucun ailleurs |

Un champ présent mais mal typé rend l'entrée `corrupt` : le jeton tombe en `read` sans portée, comme aujourd'hui pour `connectors`.

### 7.4 Règles de sûreté

1. **Fermé par défaut pour `assist`.** Erreur KV, entrée illisible, budget illisible, mode de validation indéterminé : refus.
2. **Une seule porte.** La décision « cet outil, ce jeton » vit dans `isToolAllowedForAccess` et rien d'autre ne la réimplémente. Le transport, `tools/list`, l'exécuteur de Custom Tools et le bac à sable du dashboard passent par elle.
3. **Les arguments ne sont jamais journalisés.** Ni dans le journal, ni dans l'audit.
4. **Une décision humaine exige une session navigateur admin.** Aucune requête portant un jeton MCP, un en-tête `Authorization` ou `?token=` ne peut valider un envoi ni accepter une proposition.
5. **Ce qu'un agent écrit est marqué.** Note du vault : `provenance: assistant` et `agent: <libellé>` imposés à chaque écriture d'un jeton `assist`, quel que soit le contenu fourni. Ces notes sont encadrées comme contenu non fiable quand elles sont relues.
6. **Pas de nouvelle clé KV hors liste.** Toute nouvelle clé passe par `tests/contract/kv-allowlist.test.ts`, est indexée par tenant et exclue de l'export quand elle contient de l'audit.

### 7.5 Clés KV ajoutées

| Clé | Contenu | Rétention |
| --- | --- | --- |
| `audit:<tokenId>` | Liste d'événements : date, outil, effet, issue, identifiant d'aperçu ou de proposition | 90 jours ou 5 000 entrées |
| `approvals:index` | Identifiants des aperçus récents, pour la page Validations | Durée de vie de l'aperçu + 30 jours |
| `budget:<tokenId>:<jour>:<type>` | Compteur | 48 heures |
| `proposals:<id>`, `proposals:index` | Propositions du brain | En attente : sans fin. Décidées : 30 jours |

### 7.6 Non-régression

Vérifiée par des tests nommés `tests/regression/personal-brain-*.test.ts`, écrits avant le code qu'ils protègent.

| Cas | Attendu |
| --- | --- |
| Jeton statique sans entrée d'appareil | `full`, tous les outils, aucun filtre |
| Appareil existant en `read`, `memory` ou `full` | Mêmes outils listés et appelables qu'avant, un par un |
| Client OAuth existant | Même niveau ; la page de consentement présélectionne toujours `memory` |
| Instance en `KEBAB_APPROVAL_MODE=confirm` | Envois inchangés pour `full` |
| Vault GitHub et vault KV | Lectures et écritures inchangées sans zones posées |
| Skills v2, relais, bundle, `skill://` par `resources/*` | Inchangés, génération 2025 comprise |
| `my_context` avec un seul profil lié | Sortie identique à l'octet près |
| Instantané de contrat | Seuls changements : champs `effect`, nouveaux outils |

### 7.7 Conventions de réalisation

- Interface et descriptions d'outils en anglais, comme l'existant. Specs en français.
- Configuration lue par `getConfig()`, jamais par `process.env` (`tests/contract/process-env-readonly.test.ts`).
- Toute nouvelle route passe par le pipeline (`tests/contract/pipeline-coverage.test.ts`).
- Chaque exigence a au moins un test qui porte son identifiant dans son titre.
- Commits conventionnels, une PR par lot, fusion par squash. `release-please` tient le journal des changements.
- Fini = `npm run lint`, `npm run typecheck`, `npm test` verts, plus la CI de la PR.

## 8. Exigences

Priorité : **M** indispensable, **S** souhaitable, **C** si le temps le permet. Les M d'un lot sont sa définition de fini.

### Lot 0 — Préalables (taille S, livré avec le lot A)

| ID | P. | Exigence | Critères d'acceptation |
| --- | --- | --- | --- |
| FIX-01 | M | `notion_search` ne suppose plus que `title` est un tableau (`src/connectors/notion/lib/notion-api.ts:172`). Une propriété de titre absente, vide ou d'une autre forme rend un titre vide, pas une exception. | Test avec les formes observées : tableau, objet, absent. L'erreur « t.title.map is not a function » ne peut plus se produire. |
| FIX-02 | S | `.planning/STATE.md` et `ROADMAP.md` reflètent l'état réel : v0.19 livrée, jalon en cours = ce cahier des charges. | Relecture. |

### Lot A — Garde-fous de l'agent autonome (taille M)

**But.** Qu'un jeton confié à un agent sans surveillance ne puisse appeler aucun outil dont l'effet n'est ni borné, ni proposé, ni validé, ni explicitement autorisé.

**Points d'ancrage.** `src/core/types.ts` (champ `effect`), `src/core/tool-access.ts` (la porte), `src/core/devices.ts` (entrée d'appareil), `src/core/token-scope.ts` (`CallerMeta`), `app/api/[transport]/route.ts` (listage et appel), `src/core/approval-gate.ts`, `src/core/approvals.ts`, `src/connectors/custom-tools/runner.ts`, `src/connectors/api/store.ts`, `src/connectors/vault/lib/backend.ts`, `src/core/logging.ts`, `app/config/tabs/devices.tsx`, `app/oauth/authorize/authorize-form.tsx`.

| ID | P. | Exigence | Critères d'acceptation |
| --- | --- | --- | --- |
| AGT-01 | M | Champ `effect` (§7.1) sur `ToolDefinition` et `TypedToolDefinition`. Niveau `assist` (§7.2) dans `AccessLevel`, son rang, `isAccessLevel`, la page de consentement OAuth, l'onglet Devices et `kebab_config`. `isToolAllowedForAccess` applique le tableau du §7.2 et reçoit le contexte du jeton (liste d'outils). | Test de contrat `tool-effects` : tout outil `destructive` déclare un `effect` ; `memoryWrite === (effect === "memory")` ; un outil non destructif n'en déclare pas. Tests unitaires de la porte : les 4 niveaux × 5 effets × `adminOnly`. `tools/list` d'un jeton `assist` ne contient aucun outil `open`. |
| AGT-02 | M | Tout outil `outbound` passe par `gateOutgoingSend` ou un équivalent bâti sur `offerApproval`. À ajouter : `calendar_create`, `calendar_update`, `calendar_delete`, `calendar_rsvp`, avec un aperçu qui nomme le compte, les invités et l'effet (`sendUpdates`). En `assist`, si le mode de validation est `confirm`, tout outil `outbound` est refusé avec un message explicite. | Test de contrat : aucun outil `outbound` sans garde. Tests par outil d'agenda : aperçu, lien, rien d'exécuté ; exécution unique après validation. Test : `assist` + mode `confirm` ⇒ refus. Test : `full` + mode `confirm` ⇒ comportement d'avant. |
| AGT-03 | M | Outil API personnalisé : `destructive: true` et `effect: "open"` par défaut dès que la méthode n'est pas `GET` ou `HEAD`. Les outils enregistrés gardent leur valeur ; l'éditeur signale ceux qui sont incohérents et propose la correction. Les Custom Tools sont `open`. | Tests du store : création `POST` ⇒ destructif et `open`. Aucun outil existant modifié à la lecture. Test : un jeton `read` ne peut plus appeler un outil `POST` créé après la mise à jour. |
| AGT-04 | M | **Liste d'outils par jeton** (`tools`). Présente : seuls ces outils sont listés et appelables, en plus des connecteurs de base exemptés de portée. En `assist`, un outil `external` n'est permis que s'il y figure. Un appareil créé depuis le dashboard ou par invitation reçoit un niveau explicite, présélectionné sur `memory`. | Tests `devices` : écriture, lecture, entrée corrompue ⇒ fermé, préservation par rotation et renommage. Tests transport : outil hors liste absent de `tools/list` et refusé à l'appel. Test : invitation réclamée ⇒ `memory`. Test de non-régression : jeton sans entrée ⇒ `full`. |
| AGT-05 | M | **L'agent ne peut pas se valider lui-même.** (a) Un jeton qui ouvre aussi le dashboard (`isAdminTokenId`) ne peut pas être mis en `assist` : refus à l'écriture, avec la marche à suivre. S'il s'y trouve quand même, toute décision de validation ou de proposition est refusée. (b) Les outils qui chargent une URL (`web_browse`, `web_extract`, `web_act`, `web_agent`, lecteurs d'articles, connecteur API) refusent l'origine de l'instance elle-même. | Tests : mise en `assist` du jeton admin refusée ; décision refusée dans le cas dégradé. Test `url-safety` : origine publique de l'instance, alias Vercel et `localhost` du port courant refusés. |
| AGT-06 | M | **Budget, suspension, expiration.** Compteurs quotidiens par jeton pour les aperçus d'envoi, les propositions et les écritures `external` (§7.3) ; dépassement ⇒ refus explicite. En `assist`, la limite de débit par requête s'applique même si elle est désactivée pour l'instance, et une erreur KV refuse l'écriture. `suspendedAt` ⇒ 401 immédiat, réversible depuis le dashboard, sans toucher aux réglages. `expiresAt` dépassé ⇒ 401. | Tests : plafond atteint ; remise à zéro au changement de jour ; KV en erreur ⇒ refus pour `assist`, inchangé pour les autres ; suspension puis reprise ; expiration. |
| AGT-07 | M | **Audit durable et page Validations.** Chaque appel d'outil d'un jeton `assist` et chaque événement de validation (créé, validé, refusé, consommé) ajoute une ligne à `audit:<tokenId>`, sans variable d'environnement. Les aperçus sont indexés. Onglet **Approvals** du dashboard : en attente, avec lien de décision, et historique. `approvalTtlSeconds` par appareil. `ApprovalRecord` porte l'identifiant du jeton demandeur, pas seulement son libellé. | Tests : la trace est relue depuis un store KV neuf en mémoire de processus ; aucune valeur d'argument dans la ligne ; plafonds de rétention. Test UI de l'onglet. Test : durée de vie hors bornes refusée. |
| AGT-08 | M | **Zones du vault par jeton.** Le backend rendu aux outils est enveloppé selon l'appelant (`scopedVaultBackend`) : `write`, `delete`, `move` (origine et destination) exigent un préfixe d'écriture ; `read`, `list`, `tree`, `search`, `recent`, `stats`, `linkCandidates`, `dueCandidates` filtrent sur les préfixes de lecture. Chemins normalisés avant comparaison (`..`, barres multiples, casse Unicode NFC, barre initiale). Les ressources `vault://` passent par la même enveloppe. En `assist`, les écritures portent le marquage du §7.4. | Tests : chaque méthode du backend, dans et hors zone ; tentatives de contournement par `..`, casse et encodage ; `vault_save_article` ; `assist` sans `vaultWrite` ⇒ aucune écriture. Test : `my_context` en mode vault reste lisible hors zone de lecture. Test : marquage imposé même si le contenu fournit un autre `provenance`. |
| AGT-09 | M | **Test d'injection permanent.** Un test parcourt tout le registre avec un jeton `assist` type (préréglage du lot E) et vérifie que chaque outil d'écriture finit dans un des quatre états : exécuté dans la zone du jeton, proposé, mis en validation, refusé. Il échoue si un outil d'écriture n'est pas classé. | Dans `npm test`. Un outil `destructive` ajouté sans `effect` fait échouer la suite. |
| AGT-10 | M | **Pas d'auto-élévation.** Un jeton `assist` ne peut pas proposer par `kebab_config` un changement qui porte sur un appareil (niveau, profil, libellé) ni sur l'activation d'un outil. Il garde `get` et `status`. | Tests des trois actions aux quatre niveaux. |
| AGT-11 | S | L'onglet Devices montre pour chaque appareil : niveau, nombre d'outils permis, zones, dernier appel, budget du jour, boutons Suspendre et Reprendre. | Test UI. |
| AGT-12 | S | `docs/SECURITY.md` décrit les niveaux, les effets et le modèle de menace de l'agent autonome. `docs/API.md` documente les nouveaux champs. | Relecture ; `npm run test:doc-counts` vert. |

### Lot B — File de propositions du brain (taille M)

**But.** Qu'un agent puisse enrichir le profil, la mémoire et les skills sans jamais les modifier lui-même.

**Conception.**

- Une proposition : `{ id, type, author: { tokenId, label }, source, target, payload, base, createdAt, status, decidedAt, outcome }`. `type` ∈ `profile`, `fact`, `skill`. `base` est l'empreinte de la cible au moment de la proposition.
- **Conflit.** Si la cible a changé depuis (`base` différent), la proposition n'est pas applicable telle quelle : l'écran montre le diff contre l'état courant et demande une nouvelle décision. Rien n'est écrasé en silence.
- **Décision.** Routes `GET /api/config/proposals`, `POST /api/config/proposals/[id]` (accepter, refuser, avec contenu éventuellement retouché), `POST /api/config/proposals/batch`. Session navigateur admin obligatoire (§7.4, règle 4).
- **Application.** `profile` → `saveProfile` avec l'auteur en métadonnée ; `fact` → note de `Memory/` (lot C) ; `skill` → création ou nouvelle version dans le store des skills.
- **Pas de notification.** Kebab reste passif : l'agent relaie le lien de revue, et le brief du matin annonce le nombre de propositions en attente.

**Points d'ancrage.** Nouveau `src/core/brain-proposals.ts` sur le modèle de `src/core/config-proposals.ts` ; `src/connectors/context/tools/my-context.ts` ; `src/connectors/skills/manifest.ts` et `store.ts` ; `src/core/profiles.ts` ; `app/config/tabs.tsx` et un nouvel onglet ; `app/api/config/proposals/`.

| ID | P. | Exigence | Critères d'acceptation |
| --- | --- | --- | --- |
| PRP-01 | M | Store de propositions (§7.5). `source` obligatoire et non vide. Plafond de 200 en attente : au-delà, refus, jamais de suppression silencieuse. Budget quotidien par jeton (AGT-06). Chaque création et chaque décision s'ajoutent à l'audit. | Tests : création, plafond, source manquante, budget, isolation par tenant, rétention des propositions décidées. |
| PRP-02 | M | En `assist`, `my_context_update` crée une proposition `profile` et le dit dans sa réponse (identifiant, lien de revue). En `memory` et `full`, comportement inchangé. Paramètre facultatif `profile`, limité aux profils liés au jeton. | Tests des trois niveaux. Test : aucune version de profil créée avant acceptation. Test : profil non lié refusé. |
| PRP-03 | M | Outil `skill_propose` (`effect: "memory"`) : crée une skill ou modifie une skill existante, **en proposition à tous les niveaux**. Nom, description, contenu, tags, fichiers annexes dans les limites du store (30 fichiers, 100 Ko). Validation du format Agent Skills à la proposition. | Tests : aucune skill ni version créée avant acceptation ; format invalide refusé ; acceptation ⇒ version N+1 et auteur enregistré. |
| PRP-04 | M | Onglet **Proposals** du dashboard : liste par type, diff contre l'existant, source, auteur, date ; accepter, refuser, retoucher avant d'accepter, accepter par lot ; état de conflit. Pour un `fact`, affichage des faits existants les plus proches. L'historique des profils passe de 10 à 50 versions. | Test UI des quatre gestes. Test : une requête portant un jeton MCP reçoit un refus. Test : conflit ⇒ pas d'écriture. |
| PRP-05 | M | Outil `brain_proposals` (lecture) : propositions du jeton appelant, par état, avec l'issue et le lien de revue. Un jeton `full` voit celles de tous. | Tests de cloisonnement. |
| PRP-06 | M | **Profils composés.** `profiles` sur l'appareil. `my_context` rend chaque profil dans l'ordre, sous un titre qui le nomme. Un seul profil lié : sortie inchangée. Un profil disparu est ignoré. L'onglet Devices permet de choisir et d'ordonner. | Tests `devices` (préservation) et `my_context` (ordre, absent, non-régression à l'octet). Test UI. |
| PRP-07 | S | Compteur du taux de propositions traitées, visible dans l'onglet et dans `kebab_weekly_recap`. | Test `usage`. |

### Lot C — Mémoire factuelle minimale (taille M)

**But.** Des faits datés et sourcés, que tous les clients peuvent retrouver, et qu'un agent ne peut que proposer.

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

- **Identifiant d'un fait :** les 8 premiers caractères du SHA-256 de la ligne normalisée, calculé à la lecture. Rien n'est stocké dans la ligne ; une retouche à la main dans Obsidian ne casse rien.
- **`Memory/` ne contient que du validé.** Un brouillon vit dans la file du lot B.
- **Remplacement :** accepter une proposition qui porte `replaces` substitue la ligne visée. L'historique est celui du vault (commits Git, ou versions KV).

**Points d'ancrage.** Nouveau connecteur de base `memory` (ou outils ajoutés au connecteur `vault`, selon ce qui garde `my_context` et la mémoire disponibles sans vault GitHub), nouveau `src/connectors/vault/lib/memory-format.ts`, `src/connectors/vault/lib/search-rank.ts`, `tests/evals/recall/`.

| ID | P. | Exigence | Critères d'acceptation |
| --- | --- | --- | --- |
| MEM-01 | M | Analyseur et écrivain du format : frontmatter, observations (catégorie, texte, tags, contexte), relations. Aller-retour sans perte, y compris sur une note éditée à la main et sur les lignes qu'il ne reconnaît pas, conservées telles quelles. | Tests d'aller-retour ; test de fuzz sur le modèle de `render.fuzz.test.ts` ; identifiants stables. |
| MEM-02 | M | `memory_remember(subject, fact, category, source, tags?, replaces?)`, `effect: "memory"`. `assist` ⇒ proposition `fact`. `memory` et `full` ⇒ écriture directe. Le retour liste jusqu'à 5 faits existants proches sur le même sujet. `source` obligatoire. Doublon exact ⇒ aucune écriture, signalé. | Tests des trois niveaux ; remplacement ; doublon ; création de la note si le sujet est nouveau ; contrôle de version du vault respecté. |
| MEM-03 | M | `memory_recall(query?, subject?, k?)` : cherche dans `Memory/` avec le classement existant, dans les zones de lecture du jeton. Rend sujet, fait, catégorie, source, date, identifiant. Sans `query`, liste les faits du sujet ou les plus récents. | Tests de classement, de cloisonnement par zone, de vault vide. Le résultat n'est pas encadré comme contenu non fiable : il ne contient que du validé. |
| MEM-04 | M | `memory_forget(id)`, `effect: "open"` : suppression réelle de la ligne. `full` seulement. | Tests : niveaux ; identifiant inconnu ; note vidée de ses observations conservée. |
| MEM-05 | M | **Jeu d'évaluation.** `tests/evals/recall/` : un vault d'exemple, 20 questions avec la note attendue, et `npm run eval:recall` qui calcule le rappel dans les 5 premiers résultats. Le même script s'exécute contre une instance réelle avec un fichier de questions local, hors dépôt. | Le jeu d'exemple passe en CI avec un seuil de 16/20. Le mode instance est documenté. |
| MEM-06 | M | **Mémoire de travail d'un agent.** Convention documentée pour sa zone : `Agents/<nom>/state.md`, `journal/AAAA-MM-JJ.md`, `inbox.md`. Aucun nouvel outil. | `docs/rituals/README.md` complété ; gabarits repris par le lot E. |
| MEM-07 | S | L'onglet Memory du dashboard affiche les sujets de `Memory/` et le nombre de faits. | Test UI. |

Volontairement absent : embeddings, cache d'écriture KV et commit Git groupé. À rouvrir si MEM-05 échoue sur les vraies questions, ou si l'audit montre des conflits 409 ou plus de 50 commits par jour.

### Lot D — Skills par le protocole (taille S, indépendant)

**But.** Que Claude et Claude Code chargent les skills de Kebab nativement, sans relais, et qu'une suite officielle le constate.

**Référence normative.** `seps/2640-skills-extension.md` et `ext-skills/specification/beta/skills.mdx`. En cas d'écart entre ce document et ces textes, les textes gagnent.

**Points d'ancrage.** `src/core/resources.ts` (enregistrement de méthodes par `setRequestHandler`), `app/api/[transport]/route.ts:386` (capacités), `src/connectors/skills/lib/library.ts`, `src/connectors/skills/store.ts`.

| ID | P. | Exigence | Critères d'acceptation |
| --- | --- | --- | --- |
| SKX-00 | M | Preuve de faisabilité sur la vraie route : `mcp-handler` 2.4 accepte l'enregistrement de `skills/list` et `skills/get` et la déclaration d'une extension dans la réponse `server/discover`. | Test sans mock. Si c'est impossible, le lot s'arrête là, avec le constat écrit dans l'ADR 0003. |
| SKX-01 | M | Extension `io.modelcontextprotocol/skills` et capacité `resources` déclarées pour la génération 2026-07-28 seulement. | Test `server/discover`. La réponse `initialize` de la génération 2025 est inchangée. |
| SKX-02 | M | `skills/list`, filtré par les tags du jeton. Chaque entrée : `uri`, frontmatter tel quel, `resources` complet avec `digest` (`sha256:` + hexadécimal) et `size`. Le résultat porte `resultType`, `ttlMs` et un `cacheScope` qui interdit le partage entre jetons. | Tests ; deux jetons aux tags différents reçoivent deux listes. |
| SKX-03 | M | `skills/get` répond pour toute skill servie au jeton. URI inconnue ou hors portée ⇒ erreur `-32602`, sans distinguer les deux cas. | Tests. |
| SKX-04 | M | Le dernier segment de l'URI est égal au `name` du frontmatter. L'empreinte de chaque fichier est calculée sur les octets servis et enregistrée avec la version. | Test : empreinte stable pour une version ; `resources/read` rend des octets dont l'empreinte et la taille concordent. |
| SKX-05 | M | Les scénarios serveur `sep-2640-skills-*` de `@modelcontextprotocol/conformance` passent, lancés par un script du dépôt et par la CI. | Tâche CI verte. Version de la suite épinglée. |
| SKX-06 | M | `docs/CLIENTS.md` et l'ADR 0003 décrivent le canal natif et ses clients. Le relais et les outils `skills_*` restent pour ChatGPT, Claude Desktop et Cursor. | Relecture. Aucun test existant des canaux A à D modifié. |
| SKX-07 | S | « Dernière utilisation » par skill dans les compteurs et l'onglet Skills. | Test `usage`. |

Le constat sur Claude (web) et Claude Code réels ne peut pas être fait depuis la CI : il figure dans la recette du lot E (COS-05, T10).

### Lot E — Kit chief of staff (taille M)

**But.** Passer d'un brain à un chief of staff en une à deux heures, avec des réglages sûrs par défaut.

| ID | P. | Exigence | Critères d'acceptation |
| --- | --- | --- | --- |
| COS-01 | M | **Préréglage d'appareil « Chief of staff »** dans l'onglet Devices : niveau `assist` ; zone d'écriture `Agents/<nom>/` ; profils `default` + `cos-rules` (créé vide s'il n'existe pas) ; liste d'outils proposée et modifiable avant création ; budgets par défaut ; durée de vie des aperçus à 4 heures. Refusé si le jeton créé ouvrirait aussi le dashboard. | Test UI. Test : l'appareil créé porte exactement ces réglages. Le test AGT-09 utilise ce préréglage. |
| COS-02 | M | **Projections.** `GET /api/projections/[format]` avec le jeton de l'appareil : `claude-md`, `agents-md`, `soul-md`, `user-md`. Contenu : les profils du jeton, puis un bloc de contrat généré (séquence de démarrage, règle de proposition, règle de validation, zone de travail). Aucun secret. | Tests par format ; le contenu suit le profil ; jeton absent ⇒ 401 ; portée du jeton respectée. |
| COS-03 | M | **Modèle de runtime** dans `docs/examples/chief-of-staff/` : `Dockerfile`, `start.sh` (tmux et cron), `crontab`, `scripts/brief.sh`, `.mcp.json`, `.claude/settings.json` en mode `dontAsk`, `CLAUDE.md` minimal qui charge la projection, README pas à pas. Variables listées, aucune valeur. Jeton d'abonnement ou clé API. Claude Code ≥ 2.1.331. | `docker build` du modèle en CI. `shellcheck` sur les scripts. Test : aucun motif de secret dans le dossier. |
| COS-04 | M | **Rituels sans surveillance**, en gabarits installables : `chief-of-staff-brief` (agenda, mails, `vault_due`, état, propositions en attente ; n'écrit rien de durable) et `chief-of-staff-review` (relit le journal de la semaine ; ne produit que des propositions et un résumé). | Tests des gabarits sur le modèle de `templates.test.ts`. `npm run gen:skill-templates` sans dérive. |
| COS-05 | M | **Recette** `docs/CHIEF-OF-STAFF.md` : T1 à T7 du tuto ; T8 mail piégé ; T9 un fait validé est restitué par un second client ; T10 Claude (web) et Claude Code listent une skill sans relais. Chaque test indique où lire sa preuve dans le dashboard. | Document relu ; les lignes d'audit attendues sont nommées. |
| COS-06 | S | **Second runtime.** Section Hermes : `mcp_servers`, `skills.external_dirs` alimenté par `/api/skills/bundle`. Aucun code. | Relecture. |
| COS-07 | M | README, landing et `docs/CLIENTS.md` présentent les deux marches : le brain seul, puis le chief of staff. | Relecture ; `npm run test:doc-counts` vert. |

## 9. Plan de livraison

| Étape | Contenu | Porte de sortie |
| --- | --- | --- |
| PR 1 | Ce cahier des charges, lot 0, lot A | CI verte ; tests de non-régression du §7.6 |
| PR 2 | Lot B | CI verte |
| PR 3 | Lot C | CI verte ; `eval:recall` ≥ 16/20 sur le jeu d'exemple |
| PR 4 | Lot D | CI verte ; suite de conformité |
| PR 5 | Lot E | CI verte ; construction du modèle |
| Release | Fusion de la PR `release-please` | Étiquette publiée ; vitrine déployée ; `/api/health` à la nouvelle version |
| Instance | Mise à jour de l'instance personnelle par *release sync* | `/api/health` à la nouvelle version ; un `tools/list` réel |

- Chaque PR est fusionnée par squash sur `main` et laisse `main` livrable.
- **Retour arrière.** Tous les champs ajoutés sont facultatifs et aucune migration ne réécrit de donnée : revenir à la version précédente ne casse aucune instance. Un appareil `assist` relu par une ancienne version tombe en `read` (valeur inconnue ⇒ fermé).
- **Après la mise à jour de l'instance**, trois gestes restent à toi : créer l'appareil avec le préréglage, brancher Google, vérifier le mode de validation.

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
| Le lot A touche la porte d'autorisation, par où passe chaque appel | Tests de non-régression du §7.6 écrits d'abord ; instantané de contrat relu ligne à ligne |
| Classer 60 outils d'écriture à la main laisse passer une erreur | Défaut `open` ; test de contrat ; AGT-09 parcourt le registre |
| `mcp-handler` ne laisse pas déclarer l'extension | SKX-00 le dit en premier ; le lot D est indépendant des autres |
| L'enveloppe du vault oublie une méthode | Elle implémente l'interface `VaultBackend` : une méthode ajoutée sans elle ne compile pas |
| La file de propositions n'est pas traitée | Compteur PRP-07 ; critère d'arrêt de la vision |
| Les aperçus d'agenda décrivent mal l'effet | L'aperçu reprend le compte, les invités et `sendUpdates` résolus côté serveur, pas les arguments du modèle |
| Une instance de testeur se met à jour au milieu d'un lot | Chaque PR laisse `main` livrable ; tout est facultatif et sans migration |

## 13. Non vérifié, et ce que toi seul peux fournir

**Je n'ai pas pu vérifier :**

- **Le droit d'usage de l'abonnement Max pour un agent permanent.** Les textes lus ne l'autorisent ni ne l'interdisent explicitement. La page légale de Claude Code dit que les limites annoncées « supposent un usage ordinaire et individuel ». Les conditions grand public interdisent l'accès automatisé « sauf via une clé API ou autorisation explicite ». La doc de Channels décrit pourtant elle-même un montage « always-on ». C'est le premier critère d'arrêt de la vision : le kit doit marcher aussi avec une clé API.
- **Le comportement réel de Claude avec l'extension Skills** : la matrice officielle dit oui, personne ne l'a essayé contre Kebab. C'est SKX-06.
- **La faisabilité de SKX-00** dans `mcp-handler` 2.4.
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
