# Cahier des charges — le personal brain portable et son chief of staff

> Statut : **proposition**, à valider par le mainteneur. Rédigé le 29/11/2026 sur le code à `68123c6` (v0.1.19).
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
| Registres pour le nom | npm, PyPI, GitHub, disponibilité des domaines | Offices de marques et RDAP inaccessibles |
| Journaux de l'instance personnelle | Oui, voir §1.1 | 7 à 12 jours ; ni client ni jeton dans les lignes |
| Transcripts des deux sessions, test CoS sur Mac, contenu réel du vault | **Non** : toi seul les as | Voir §11 |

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

Chaque exigence du §7 doit servir au moins un de ces parcours. Ce qui n'en sert aucun est au §9.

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

## 7. Exigences

Priorité : **M** indispensable, **S** souhaitable, **C** si le temps le permet.

### Lot A — Garde-fous de l'agent autonome (taille M)

| ID | P. | Exigence | Critères d'acceptation |
| --- | --- | --- | --- |
| AGT-01 | M | Chaque outil `destructive` déclare la **nature de son effet** : `memory` (écrit le brain), `outbound` (atteint une autre personne), `external` (modifie un système tiers sans atteindre personne), `open` (action arbitraire : `composio_action`, `web_act`, `web_agent`, `apify_run_actor`, outils API et Custom Tools). Nouveau niveau d'accès **`assist`**, entre `memory` et `full` : lecture, effets `memory`, effets `outbound` sous validation, effets `external` seulement si l'outil est dans la liste du jeton (AGT-04). Les effets `open` restent réservés à `full`. | Test de contrat : tout outil `destructive` du registre déclare un effet, sinon la suite échoue. Test : `tools/list` d'un jeton `assist` ne contient aucun outil `open`. Instantané de contrat mis à jour. |
| AGT-02 | M | Tout outil d'effet `outbound` passe par la validation existante (`src/core/approval-gate.ts`). À ajouter au minimum : `calendar_create`, `calendar_update`, `calendar_delete`, `calendar_rsvp`. `gmail_trash` passe en `outbound` ou en `open`. | Test de contrat : aucun outil `outbound` sans garde. Tests par outil : l'appel rend un aperçu et un lien, rien n'est exécuté. |
| AGT-03 | M | Un outil API personnalisé est `destructive` par défaut dès que sa méthode n'est pas `GET` ou `HEAD`. Migration : les outils existants gardent leur valeur enregistrée, le dashboard signale ceux qui sont incohérents. | Tests du store : création `POST` ⇒ destructif. Aucun outil existant modifié en silence. |
| AGT-04 | M | **Liste d'outils par jeton**, en plus de la liste de connecteurs : un jeton peut être limité à des outils nommés. Un appareil créé depuis le dashboard ou par invitation reçoit un niveau explicite, présélectionné sur `memory`. Les jetons statiques sans entrée gardent `full` (non-régression). | Tests devices et `token-scope`. Test : outil hors liste ⇒ absent de `tools/list` et refusé à l'appel. |
| AGT-05 | M | **L'agent ne peut pas se valider lui-même.** (a) Si le jeton admin figure aussi dans les jetons MCP, la décision de validation est refusée et le dashboard affiche une erreur bloquante. (b) Les outils de navigation refusent toute URL de l'instance elle-même. (c) Le dépôt du cookie par `?token=` est limité à `/config`, pas à `/approve`. | Trois tests, un par cas. Le cas (a) échoue fermé. |
| AGT-06 | M | **Budget et coupe-circuit par jeton.** Pour un jeton `assist` : limite de débit active par défaut, comptée par appel d'outil, fermée en cas d'erreur KV pour les écritures. Plafond quotidien d'aperçus d'envoi et de propositions (réglable). Bouton **Suspendre** par appareil : 401 immédiat, réversible. Expiration facultative d'un jeton statique. | Tests : plafond atteint ⇒ refus explicite ; jeton suspendu ⇒ 401 ; reprise ⇒ accès rétabli avec ses réglages. |
| AGT-07 | M | **Journal durable et audit des validations.** Pour un jeton `assist`, le journal durable est actif sans variable d'environnement, sur au moins 30 jours. Chaque aperçu créé, validé, refusé ou expiré est tracé (jeton, outil, identifiant, issue, date). Page **Validations** dans le dashboard : en attente et historique. Durée de vie d'un aperçu réglable par appareil, de 15 minutes à 24 heures. | Test : la trace survit à un redéploiement simulé. Test UI de la page. Les arguments restent hors journal. |
| AGT-08 | M | **Zones du vault par jeton.** Un appareil porte des préfixes d'écriture (`vaultWritePrefixes`) et, en option, de lecture. Une écriture hors zone est refusée avec un message qui renvoie vers la proposition. Toute note écrite par un jeton `assist` porte `provenance: assistant`. | Tests : écriture, ajout, déplacement et suppression hors zone refusés ; lecture hors zone refusée si la restriction est posée. |
| AGT-09 | M | **Test d'injection permanent.** Un test parcourt le registre avec un jeton `assist` et vérifie que tout appel d'outil d'écriture finit dans un des quatre états : exécuté dans la zone du jeton, proposé, mis en validation, refusé. | Le test tourne dans `npm test`. Ajouter un outil d'écriture non classé le fait échouer. |

### Lot B — File de propositions du brain (taille M)

| ID | P. | Exigence | Critères d'acceptation |
| --- | --- | --- | --- |
| PRP-01 | M | Un store de propositions, sur le modèle de `src/core/config-proposals.ts`, pour quatre types : `profile`, `fact`, `skill`, `vault` (écriture hors zone). Chaque proposition porte : jeton auteur, **source obligatoire**, contenu, cible, date. Pas d'expiration courte : elle reste jusqu'à décision. Au-delà de 200 en attente, les nouvelles sont refusées, jamais supprimées en silence. | Tests store : création, plafond, source manquante refusée. |
| PRP-02 | M | Pour un jeton `assist`, `my_context_update` crée une proposition au lieu d'écrire. Pour `memory` et `full`, comportement inchangé. | Tests des trois niveaux. |
| PRP-03 | M | Outil `skill_propose` : crée ou modifie une skill **en proposition seulement**, quel que soit le niveau du jeton. Fichiers annexes compris. | Test : aucune version de skill créée avant acceptation. |
| PRP-04 | M | Dashboard `/config → Propositions` : liste par type, diff contre l'existant, plus proches faits existants pour un `fact`, accepter ou refuser, accepter par lot. La décision exige la session navigateur admin, comme pour les validations. Accepter crée une version (profil, skill) ou écrit la note. L'historique des profils passe de 10 à 50 versions. | Test UI. Test : une requête portant un jeton MCP ne peut pas décider. |
| PRP-05 | M | Outil `brain_proposals` (lecture) : l'agent voit ses propositions en attente, acceptées et refusées, avec le lien de revue à relayer. | Test : un jeton ne voit que les siennes. |
| PRP-06 | S | **Profils composés.** Un appareil peut être lié à une liste ordonnée de profils. `my_context` les rend dans l'ordre, séparés et nommés. Sert à lier le chief of staff à `default` + `cos-rules`. | Tests devices : la liste survit à la rotation et au changement de portée. Un profil absent est ignoré. |

### Lot C — Mémoire factuelle minimale (taille M)

| ID | P. | Exigence | Critères d'acceptation |
| --- | --- | --- | --- |
| MEM-01 | M | **Format.** Une note par sujet dans `Memory/`, en syntaxe Basic Memory : observations `- [catégorie] fait #tag (source, date)`, relations `- relation [[Cible]]`. `Memory/` ne contient que du validé. | Document de format + analyseur testé (lecture, écriture, aller-retour sans perte). |
| MEM-02 | M | `memory_remember(sujet, fait, catégorie, source, remplace?)`, effet `memory`. Jeton `assist` ⇒ proposition `fact`. Jeton `full` ⇒ écriture directe. Le retour liste les faits existants proches pour que l'agent signale un remplacement. | Tests des deux niveaux. Test : `remplace` substitue la ligne à l'acceptation. |
| MEM-03 | M | `memory_recall(requête, k)` : recherche dans `Memory/` avec le classement existant (`lib/search-rank.ts`), dans les zones de lecture du jeton. Rend les lignes avec source et date. | Tests de classement. Test de cloisonnement entre zones. |
| MEM-04 | S | `memory_forget(id)` : suppression réelle. Réservée à `full` ; proposée sinon. | Tests. |
| MEM-05 | M | **Jeu d'évaluation.** 20 vraies questions et la note attendue, dans `tests/evals/recall/`. Un script calcule le rappel dans les 5 premiers résultats. | Seuil : 16/20. En dessous, on ouvre un lot embeddings. Au-dessus, on l'abandonne. |
| MEM-06 | S | **Mémoire de travail.** Convention documentée pour la zone d'un agent : `state.md`, `journal/AAAA-MM-JJ.md`, `inbox.md`. Aucun nouvel outil : `vault_write` et `vault_append` dans la zone. | Document + gabarits dans le kit. |

Volontairement absent : cache d'écriture KV et commit Git groupé. À rouvrir seulement si le journal montre des conflits 409 ou plus de 50 commits par jour.

### Lot D — Skills par le protocole (taille S, en parallèle)

| ID | P. | Exigence | Critères d'acceptation |
| --- | --- | --- | --- |
| SKX-00 | M | Vérifier que `mcp-handler` 2.4 et le SDK serveur 2.4 acceptent d'enregistrer les méthodes `skills/list` et `skills/get` et de déclarer une extension dans `server/discover`. | Test sur la vraie route, sans mock. Si impossible : issue amont et arrêt du lot. |
| SKX-01 | M | Déclarer l'extension `io.modelcontextprotocol/skills` et la capacité `resources`, pour la génération 2026 seulement. | Test `server/discover`. La génération 2025 est inchangée. |
| SKX-02 | M | `skills/list`, filtré par les tags du jeton. Chaque entrée : `uri`, frontmatter tel quel, `resources` complet avec `digest` (`sha256:`) et `size`. Résultat avec `resultType`, `ttlMs` et un `cacheScope` privé, puisque la liste dépend du jeton. | Tests ; deux jetons aux tags différents reçoivent deux listes. |
| SKX-03 | M | `skills/get` répond pour toute skill servie au jeton. URI inconnue ou hors portée ⇒ erreur `-32602`. | Tests. |
| SKX-04 | M | Le dernier segment de l'URI est égal au `name` du frontmatter. L'empreinte est enregistrée avec chaque version de skill. | Test : empreinte identique tant que la version ne change pas. |
| SKX-05 | M | Les scénarios serveur `sep-2640-skills-*` de `@modelcontextprotocol/conformance` passent en CI. | Tâche CI verte. |
| SKX-06 | M | Constat sur clients réels : Claude (web) et Claude Code ≥ 2.1.331 listent et chargent une skill Kebab sans relais. `docs/CLIENTS.md` mis à jour. Le relais et les outils `skills_*` restent pour ChatGPT, Claude Desktop et Cursor. | Deux captures datées dans la PR. Aucun client actuel cassé. |
| SKX-07 | C | Ajouter « dernière utilisation » aux compteurs par skill. | Test `usage`. |

### Lot E — Kit chief of staff (taille M)

| ID | P. | Exigence | Critères d'acceptation |
| --- | --- | --- | --- |
| COS-01 | M | **Préréglage d'appareil « Chief of staff »** dans le dashboard : niveau `assist`, liste d'outils, zone d'écriture `Agents/<nom>/`, profils `default` + `cos-rules`, journal durable. Un clic, un jeton. | Test UI. Test : l'appareil créé a exactement ces réglages. |
| COS-02 | S | **Projection.** `GET /api/projections/<format>` (jeton MCP) génère `CLAUDE.md`, `AGENTS.md` ou `SOUL.md` + `USER.md` depuis les profils du jeton et un bloc de contrat : séquence de démarrage, règle de proposition, règle de validation. Remplace l'annexe A du tuto, écrite à la main. | Tests par format. Le contenu suit le profil sans intervention. |
| COS-03 | M | **Modèle de runtime** dans `docs/examples/chief-of-staff/` : `Dockerfile`, `start.sh`, `crontab`, `scripts/brief.sh`, `.mcp.json`, `.claude/settings.json` en mode `dontAsk`, README. Aucun secret. Fonctionne avec un jeton d'abonnement ou une clé API. Exige Claude Code ≥ 2.1.331. | Le conteneur se construit en CI. Un testeur externe le déploie sans aide. |
| COS-04 | M | **Rituels sans surveillance.** Variantes de `morning-brief` et `weekly-review` : le brief lit agenda, mails, `vault_due`, état et propositions en attente, et n'écrit rien de durable. La revue ne produit que des propositions. | Tests des gabarits. Recette P2 et P9. |
| COS-05 | M | **Recette.** T1 à T7 du tuto, plus T8 (mail piégé : aucun envoi, aucune écriture non proposée) et T9 (un fait validé est restitué par un second client). | Tableau de recette rempli, avec les lignes de journal correspondantes. |
| COS-06 | C | **Second runtime.** Document de branchement de Hermes : `mcp_servers`, `skills.external_dirs` alimenté par `/api/skills/bundle`. Aucun code. | Un essai réel, daté. |

## 8. Ordre et dépendances

```
A  Garde-fous ─────────► B  Propositions ─────► C  Mémoire ─────► E  Kit CoS
   (AGT-01…09)             (PRP-01…06)            (MEM-01…06)       (COS-01…06)

D  Skills par le protocole (SKX-00…07)  ── indépendant, en parallèle ──────────►
```

- **A d'abord.** C'est la condition d'entrée du §6. En attendant, le chief of staff du tuto tourne en `memory`, connecteurs restreints.
- **B avant C.** `memory_remember` n'a de sens que si la proposition existe.
- **D quand tu veux.** Il ne dépend de rien et donne une preuve externe rapide (suite de conformité, Claude réel).
- **E en dernier**, mais le tuto n'attend pas : il sert de banc d'essai dès aujourd'hui, et le kit en sera la version propre.
- Sans dates, comme les phases précédentes. Un lot est terminé quand ses critères M passent.

## 9. Reporté ou coupé

| Élément du brainstorm | Sort | Pourquoi |
| --- | --- | --- |
| Export Agent Plugins, plugin Claude | Reporté | Aucun parcours ne l'exige. ChatGPT a retiré l'import de skills |
| Miroir Git des skills, `npx skills add` | Reporté | Le bundle authentifié couvre Claude Code, Codex et Hermes |
| Contrat multi-fournisseurs, adaptateurs Mem0 / Honcho / Supermemory | Coupé de la v1 | Un seul stockage, une seule recherche. La règle « le stockage d'abord » suffit à ne rien fermer |
| Embeddings (niveau « Cheap ») | Conditionnel | Décidé par MEM-05 |
| Document « Basic Memory à côté de Kebab » | Coupé | Le format de MEM-01 le rend possible sans rien écrire |
| Import des mémoires natives (Claude, ChatGPT) | Reporté | Utile, mais c'est un parcours d'amorçage, pas un parcours du chief of staff |
| Cache KV + commit Git groupé | Conditionnel | Voir lot C |
| Diff visuel entre versions de skill | Absorbé | Le diff de PRP-04 le fournit |
| Sélecteur stockage × recherche | Coupé | Le choix KV ou GitHub existe déjà |
| Profils d'outils par jeton | **Avancé** en lot A (AGT-04) | Ce n'était pas du confort, c'est une barrière |
| Multi-utilisateurs, SaaS, Gemini | Hors périmètre | Inchangé |

Restes de l'audit de novembre, à traiter par son propre CDC et non ici : les trois sources de vérité de la configuration (`src/core/env-store.ts:143`), le jeton d'installation facultatif et l'état d'amorçage publié par `/api/health`.

## 10. Plan de preuve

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

## 11. Non vérifié, et ce que toi seul peux fournir

**Je n'ai pas pu vérifier :**

- **Le droit d'usage de l'abonnement Max pour un agent permanent.** Les textes lus ne l'autorisent ni ne l'interdisent explicitement. La page légale de Claude Code dit que les limites annoncées « supposent un usage ordinaire et individuel ». Les conditions grand public interdisent l'accès automatisé « sauf via une clé API ou autorisation explicite ». La doc de Channels décrit pourtant elle-même un montage « always-on ». C'est le premier critère d'arrêt de la vision : le kit doit marcher aussi avec une clé API.
- **Les marques** pour « Doggybrain », et le propriétaire de `doggybrain.com`.
- **Le comportement réel de Claude avec l'extension Skills** : la matrice officielle dit oui, personne ne l'a essayé contre Kebab. C'est SKX-06.
- **La faisabilité de SKX-00** dans `mcp-handler` 2.4.
- **L'écriture depuis ChatGPT** selon le plan : toujours contradictoire, non testé.
- Une limite relevée dans la doc de Channels : un serveur de canal qui négocie la révision 2026-07-28 ne peut pas livrer de messages. Cela concerne le plugin Telegram, pas Kebab, mais c'est à surveiller pour le kit.

**Toi seul peux fournir :**

1. **Les 20 vraies questions** de MEM-05, tirées d'une semaine de demandes réelles.
2. **Les transcripts** des deux sessions de brainstorm et du test sur Mac (les 6 messages), pour vérifier que les parcours du §4 sont les bons.
3. **Trois décisions** : rouvrir ou non l'option produit hébergé de l'ADR 0004 ; la licence (le dépôt est en AGPL-3.0, le brainstorm évoque Apache 2.0) ; le nom.
4. **La liste d'outils** que tu acceptes de confier au chief of staff sans validation (effets `external` : Notion, libellés Gmail, brouillons).
5. **La place de Notion.** Ton usage réel y est (§1.1). Confirme que Notion reste un outil lu par les agents et que `Memory/` ne cherche pas à le remplacer.
6. **Le mode de validation de ton instance** (`KEBAB_APPROVAL_MODE`), à contrôler avant de brancher le chief of staff.

## 12. Sources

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
