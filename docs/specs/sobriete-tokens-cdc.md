# Cahier des charges — Sobriété : moins de tokens par tour

> Statut : **rédigé, non lancé** (29/11/2026). Indépendant des lots en cours ; le lot 3 se range sous les Espaces quand ils existent.
> Base : `main` @ `9d43b5b` (v0.1.22).
> Origine : question du propriétaire, « est-ce que passer par Kebab pour N connecteurs et skills économise des crédits dans mon abonnement Claude, par rapport à ajouter les connecteurs dans Claude ? ». La réponse donnée dans le fil était : pas automatiquement ; ce qui coûte, c'est le nombre d'outils exposés et la taille des résultats. Ce document vérifie cette réponse dans le code, la corrige là où elle se trompe et fixe la cible.

## 0. En bref

1. **Kebab ne fait pas économiser aujourd'hui.** Le catalogue compte **132 outils**, soit **~120 Ko de définitions, ~30 000 à 35 000 tokens** si tous les connecteurs sont actifs et si le client charge tout d'office. C'est plus que 10 connecteurs séparés de taille moyenne.
2. **Le plus gros levier, ce sont les résultats.** Une partie des connecteurs renvoie la réponse brute de l'API en JSON indenté (`JSON.stringify(x, null, 2)`, une trentaine d'occurrences dans `src/connectors/`, surtout Apify et Unipile). Un résultat reste dans le contexte pour tous les tours suivants.
3. **Cible : une prise, une surface choisie par client.** Chaque espace ou appareil choisit entre trois surfaces : *complète* (comme aujourd'hui), *choisie* (liste d'outils) ou *passerelle* (4 outils fixes qui donnent accès à tout le reste). Tous les résultats passent par un **budget de sortie** central : JSON compact, projections par outil, et une suite paginée plutôt qu'une coupure silencieuse.
4. **On mesure avant tout le reste.** Un script donne le poids de `tools/list` + `instructions` pour chaque espace. Le journal des appels note la taille de chaque résultat. La CI échoue si le poids dépasse le budget, comme pour l'instantané de contrat.
5. **Ce que le propriétaire peut faire tout de suite, sans code** : désactiver les plugins Claude inutilisés (Sales, Marketing), choisir une seule voie par service et restreindre chaque client à ses connecteurs (portée par appareil, qui existe déjà).

## 1. La réponse du fil, vérifiée

| Affirmation du fil | Verdict | Ce que montre le code |
| --- | --- | --- |
| « Plus de 100 outils exposés » | **Juste, et en dessous de la réalité** | 132 outils dans `scripts/contract-snapshot.json`. Poids mesuré (nom + description + JSON Schema) : Unipile 23 outils / 35 Ko (~10 k tokens), Google 21 / 16,5 Ko, Browser 7 / 8,9 Ko, Vault 13 / 8,2 Ko, Notion 6 / 8 Ko, Apify 10 / 5,9 Ko, Slack 7 / 5,8 Ko. Les plus lourds : `notion_update` (3,1 Ko), `linkedin_engage` (2,9 Ko), `whatsapp_send_message` (2,7 Ko), `kebab_config` (2,3 Ko). |
| « Les skills Kebab ne se chargent qu'à l'appel de `skill_load` » | **Faux en partie** | Les `instructions` du serveur listent le catalogue à chaque session : jusqu'à 60 skills et 8 000 caractères (~2 k tokens), voir `src/connectors/skills/lib/library.ts` (`buildSkillsInstructions`). Pour la génération 2026 (Claude web, Claude Code), le canal natif `skills/list` les liste **aussi**, donc deux fois. Les skills créées avant la v2 gardent `exposeAsTool: true` par défaut et ajoutent chacune un outil `skill_<id>` (`src/connectors/skills/store.ts`). |
| « Doublons Notion et LinkedIn avec les connecteurs natifs » | **Juste, et il y en a aussi dans Kebab** | LinkedIn a deux voies dans Kebab même : Apify (`apify_linkedin_profile`, `_company`, `_profile_posts`, `_company_posts`, `_post`, `_company_insights`) et Unipile (`linkedin_get_profile`, `linkedin_search`, `linkedin_list_posts`…). Slack existe dans Kebab et en connecteur natif de claude.ai. À vérifier sur le compte du propriétaire. |
| « Kebab peut nettoyer les réponses ; un connecteur natif ne le fait pas » | **Juste, mais ce n'est fait qu'en partie** | Déjà compacts : Notion (Markdown, borne de lecture), Gmail (texte, HTML converti), `web_browse` (5 000 caractères). Bruts : Apify (tableau d'items de l'acteur, indenté), Unipile (charges JSON indentées), `web_extract`, `read_paywalled`, `apify_run_actor`. Aucun budget global, aucune suite paginée. |
| « Le pattern méta-outil est le plus gros levier d'architecture » | **Juste pour les clients qui chargent tout** | Claude Code et claude.ai chargent déjà les outils MCP à la demande (recherche d'outils) : pour eux, le gain vient surtout des résultats et des `instructions`. Captain aussi : le kit chief of staff fait tourner Claude Code (`docs/examples/chief-of-staff/`, modèle `sonnet` par défaut), donc les outils sont chargés à la demande. Avec le préréglage `chief-of-staff`, il voit 67 outils (~56 Ko, ~16 k tokens s'ils étaient chargés d'office). Pour Captain, le levier est donc la taille des résultats : une session Telegram longue les accumule. Pour un client qui charge tout (ChatGPT, un agent maison), 30 k tokens fixes par tour justifient la passerelle. Ordre de grandeur côté API : la recherche d'outils devient rentable au-delà de ~10 k tokens de schémas. Kebab en pèse trois fois plus. |
| « Une partie du contexte fixe est en cache » | **Juste, à condition qu'il soit stable** | Le cache est un préfixe : `tools`, puis `system`, puis messages. Tout changement de la liste d'outils ou des `instructions` invalide le cache. Kebab reconstruit le serveur à chaque requête (`app/api/[transport]/route.ts`, `buildHandler`) ; l'ordre est stable, mais une modification de skill change les `instructions`. Une passerelle doit donc garder **une liste fixe** : pas d'outils qui apparaissent au fil de la conversation. |

**Abonnement ou API.** Sur un abonnement claude.ai, il n'y a pas de facture au token, mais le contexte compte dans les limites d'usage, et un contexte lourd atteint la limite plus tôt. Sur l'API, c'est de l'argent. C'est le cas de Captain s'il s'authentifie avec `ANTHROPIC_API_KEY` plutôt qu'avec `CLAUDE_CODE_OAUTH_TOKEN` : chaque tour d'un agent qui tourne en continu repaie son contexte.

## 2. Vision cible

```
               ┌──────────── un espace / un appareil ────────────┐
client IA ───▶ │ surface : complète │ choisie │ passerelle        │
               │ budget de sortie : compact / normal / brut       │
               └──────────────────────────────────────────────────┘
                          │  même porte, mêmes droits, même audit
                          ▼
             connecteurs ─▶ projection par outil ─▶ budget ─▶ cadrage « untrusted » ─▶ client
                                                     └─▶ suite paginée (kebab_more)
```

Principes :

- **Une seule mécanique de droits.** La passerelle n'est pas une porte dérobée : `kebab_call` exécute exactement le gestionnaire de l'outil appelé (porte d'accès, portée des connecteurs, outils désactivés, chemin `assist`, approbations, audit, cadrage du contenu tiers). Elle ne réimplémente rien.
- **Rien de nouveau à configurer.** La surface et le budget sont deux réglages de l'appareil (puis de l'espace). Valeurs par défaut : surface *complète*, budget *normal*. Aucune instance ne change de comportement sans action.
- **La sobriété se voit.** Chaque espace affiche son poids (« 41 outils, ≈ 9 k tokens par tour ») et le tableau de bord montre les outils dont les résultats pèsent le plus.
- **Une voie par service.** Kebab signale les doublons (deux connecteurs pour LinkedIn dans le même espace) et dit quoi couper quand le client a déjà le connecteur natif.

### 2.1 La surface passerelle

Quatre outils, toujours les mêmes, en plus des outils épinglés de l'espace :

| Outil | Rôle | Annotations |
| --- | --- | --- |
| `kebab_find` | Cherche parmi les outils que **ce** client a le droit d'utiliser (mots-clés sur nom, titre, description, connecteur ; accents ignorés). Renvoie au plus 8 outils : nom, une ligne de description et le schéma d'entrée complet, pour que l'appel suivant soit juste. | lecture seule |
| `kebab_read` | Appelle un outil **de lecture** par son nom. Refuse tout outil qui a un effet. | `readOnlyHint: true` |
| `kebab_act` | Appelle un outil **qui a un effet** (écriture, envoi, externe). | `destructiveHint: true` |
| `kebab_more` | Lit la suite d'un résultat coupé par le budget (voir 2.2). | lecture seule |

Pourquoi deux outils d'appel et non un seul : claude.ai et la plupart des clients demandent une confirmation pour un outil qui n'est pas en lecture seule. Un `kebab_call` unique, forcément marqué destructif, ferait confirmer chaque lecture. Avec la séparation, les lectures passent sans confirmation et les écritures restent confirmées.

**Outils épinglés** : une liste courte, gardée en direct parce qu'elle sert à presque chaque tour (par défaut : `memory_recall`, `vault_search`, `skill_load`). Le client garde ainsi un appel au lieu de deux sur l'usage courant.

### 2.2 Le budget de sortie

Une étape unique dans `route.ts`, après le gestionnaire et avant `frameUntrustedResult` :

1. **JSON compact** : plus d'indentation dans le texte renvoyé au modèle. Le gain va de 20 à 30 % sur les charges Apify et Unipile, sans perte d'information.
2. **Projection par outil** (facultative, déclarée dans le manifeste : `compact?: (raw) => ToolResult`). Elle garde les champs utiles. Exemples : profil LinkedIn → nom, titre, entreprise, lieu, URL, résumé (300 caractères), 5 dernières expériences ; messages → `{from, date, text}` ; résultats web → titre, URL, extrait.
3. **Plafond** par résultat, selon le budget de l'appareil : *compact* 8 000 caractères, *normal* 24 000, *brut* sans plafond (pour le débogage). Au-delà, le résultat est coupé à une frontière propre (ligne, élément de liste), suivi d'une ligne `[suite : kebab_more {"cursor":"…"} — 3 pages restantes]`. La suite est gardée 15 minutes dans la base, liée au jeton qui l'a demandée.
4. **Champ `response_format`** sur les outils de lecture qui ont une projection : `"concise"` (défaut sous budget compact) ou `"detailed"`. Le modèle peut demander le détail quand il en a besoin.

Le cadrage « untrusted » s'applique à chaque page, y compris celles lues par `kebab_more`.

## 3. Exigences

### Lot 0 — Mesurer (taille S)

| ID | P. | Exigence | Critères d'acceptation |
| --- | --- | --- | --- |
| TOK-00 | M | **Script de poids** `scripts/token-budget.ts` : construit `tools/list` et `instructions` comme le transport, pour toute l'instance et pour chaque appareil (portée, liste d'outils, niveau d'accès), et affiche nombre d'outils, octets et tokens estimés, par connecteur et pour les 15 outils les plus lourds. | Sortie lisible et `--json`. Le chiffre d'aujourd'hui est écrit dans ce document **avant** tout changement. |
| TOK-01 | M | **Budget en CI**, sur le modèle de `contract-test.ts` : fichier `scripts/token-budget.json` (poids total, poids max par outil). La CI échoue si un changement dépasse le budget sans mise à jour du fichier. | Test : une description gonflée de 2 Ko fait échouer la CI. |
| TOK-02 | M | **Taille des résultats dans l'audit** : chaque appel enregistre la taille du texte renvoyé (octets) dans `call-audit` et les compteurs d'usage. Seulement la taille, jamais le contenu. | Tests ; l'export de l'audit contient la colonne. |
| TOK-03 | S | **Écran** : dans *Activity*, un bloc « Ce qui pèse » avec les 10 outils aux résultats les plus lourds sur 7 jours (taille médiane et maximale) et le poids fixe par client. | Test UI ; 0 violation axe ; pas de défilement horizontal à 390 px. |

### Lot 1 — Sorties compactes (taille M, deux PR)

| ID | P. | Exigence | Critères d'acceptation |
| --- | --- | --- | --- |
| OUT-01 | M | **JSON compact partout** : les `JSON.stringify(…, null, 2)` des résultats d'outils (une trentaine dans `src/connectors/`) passent par un utilitaire commun `toolJson()` (sans indentation). Les sorties lisibles par un humain (exports, sauvegardes) ne changent pas. | Test de non-régression sur les outils concernés ; règle ESLint qui interdit l'indentation dans `src/connectors/*/tools/`. |
| OUT-02 | M | **Étape de budget** dans `route.ts` (section 2.2, points 3 et 4), réglage `outputBudget` de l'appareil : `compact` / `normal` (défaut) / `raw`. | Tests : un résultat de 100 Ko sous budget normal donne 5 pages, toutes lisibles avec `kebab_more` ; un curseur d'un autre jeton est refusé ; un curseur expiré donne une erreur claire. |
| OUT-03 | M | **Projections** pour les résultats les plus lourds : les 6 outils LinkedIn d'Apify, `apify_run_actor` (les N premiers items et la liste des champs), la lecture de messages LinkedIn et WhatsApp, `slack_read` / `slack_thread`, `web_extract`, `read_paywalled`. | Sur un jeu de réponses enregistrées (`tests/fixtures/`) : au moins −60 % de caractères en mode concis, et les champs d'une liste de contrôle par outil toujours présents. |
| OUT-04 | S | **Courriels** : `gmail_read` coupe les citations des réponses précédentes (`> …`, « Le … a écrit : ») et les signatures longues en mode concis, avec une ligne qui dit ce qui a été retiré. | Tests sur 10 courriels réels anonymisés. |
| OUT-05 | S | `structuredContent` et `content[]` ne portent pas deux fois le même gros contenu : quand un outil déclare un `outputSchema`, le texte devient un résumé d'une ligne. Ce point est à vérifier d'abord : on ne le fait que si un client courant transmet les deux au modèle. | Note de décision. |

### Lot 2 — Régime des définitions (taille S)

| ID | P. | Exigence | Critères d'acceptation |
| --- | --- | --- | --- |
| DEF-01 | M | **Descriptions** : 400 caractères maximum par outil. Les détails partent dans les descriptions des champs, ou dans le résultat de `kebab_find`. Le champ `account`, répété sur Google, Notion, Slack…, prend une description courte commune. Priorité aux 15 outils les plus lourds (TOK-00). | Poids total −30 % mesuré par TOK-00, sans régression sur les évaluations existantes. |
| DEF-02 | M | **Catalogue de skills dans les `instructions`** : une ligne par skill avec le nom et 80 caractères au plus (au lieu de 200), 3 000 caractères au total. Pour un client de la génération 2026 qui déclare l'extension skills, le catalogue n'est **pas** répété dans les `instructions` : une phrase renvoie au canal natif. | Tests : client 2025, la liste est présente ; client 2026 avec l'extension, la phrase seule. |
| DEF-03 | M | **Outils `skill_<id>` hérités** : l'onglet Skills compte les skills encore exposées en outil et propose « Ne plus exposer en outil » (en lot, réversible). Défaut des nouvelles instances : aucune. | Test UI ; le contrat liste les outils retirés. |
| DEF-04 | S | **Stabilité pour le cache** : `tools/list` et `instructions` sont identiques octet pour octet d'une requête à l'autre tant que rien n'a changé (ordre trié, pas d'horodatage, pas de compteur). | Test : deux requêtes successives donnent des octets identiques. |

### Lot 3 — Surface passerelle (taille M)

| ID | P. | Exigence | Critères d'acceptation |
| --- | --- | --- | --- |
| GW-01 | M | Réglage `toolSurface` de l'appareil : `full` (défaut) / `listed` (la liste d'outils actuelle) / `gateway`. Il est repris tel quel par l'espace quand le lot Espaces arrive. | Tests de migration : aucun appareil existant ne change. |
| GW-02 | M | En `gateway`, `tools/list` contient `kebab_find`, `kebab_read`, `kebab_act`, `kebab_more` et les outils épinglés, rien d'autre. Les `instructions` ajoutent trois lignes : comment chercher, puis appeler. | Poids fixe ≤ 3 000 tokens pour un appareil qui a accès à tout (TOK-00). |
| GW-03 | M | `kebab_find` ne renvoie que les outils que la porte autorise pour ce client (`isToolAllowedForAccess`), avec leur schéma complet. Recherche par mots-clés avec accents et racines, en réutilisant `search-rank`. | Tests : un outil hors portée n'apparaît jamais ; « envoyer un message LinkedIn » trouve `linkedin_send_message` en premier. |
| GW-04 | M | `kebab_read` / `kebab_act` appellent **le même gestionnaire** que l'appel direct (les `loggedHandler` construits dans `buildHandler`, indexés par nom), donc la même porte, le même audit, les mêmes approbations (`preview_id` transmis) et le même cadrage. `kebab_read` refuse un outil qui a un effet ; `kebab_act` refuse un outil de lecture (le modèle est renvoyé vers le bon). L'audit note l'outil réel, pas la passerelle. | Tests de contrat : pour 10 outils, appel direct et appel par passerelle donnent les mêmes décisions (autorisé, refusé, proposé) et les mêmes lignes d'audit. |
| GW-05 | S | Outils épinglés réglables par appareil (5 au plus). Défaut : `memory_recall`, `vault_search`, `skill_load`. | Test UI. |
| GW-06 | M | **Évaluation** `tests/evals/gateway/` : 20 tâches réelles du propriétaire, jouées en surface `full` puis `gateway`, avec le même modèle. Mesures : réussite, nombre d'appels, tokens d'entrée totaux. | La passerelle est proposée par défaut aux nouveaux clients « agent » seulement si la réussite est égale, s'il y a au plus un appel de plus en médiane et au moins 40 % de tokens en moins. |

### Lot 4 — Une voie par service (taille S)

| ID | P. | Exigence | Critères d'acceptation |
| --- | --- | --- | --- |
| ONE-01 | M | Chaque manifeste déclare les **services** qu'il couvre (`services: ["linkedin"]` pour Apify et Unipile, `["notion"]`, `["slack"]`…). Quand deux connecteurs actifs dans la portée d'un même client couvrent le même service, l'écran du client le signale et propose d'en garder un. | Test UI ; aucun blocage, seulement un avertissement. |
| ONE-02 | S | Page « Connecter un client » : pour Claude et ChatGPT, une ligne « Si vous avez déjà le connecteur Notion / Slack natif dans ce client, retirez-le de cet espace ». | Relecture. |

## 4. Règles de sûreté

- La passerelle n'ajoute aucun droit : la liste de `kebab_find` et chaque appel passent par `decideToolAccess`. Un jeton `read` ne voit pas `kebab_act`.
- Une suite paginée (`kebab_more`) est liée au jeton et au locataire, expire en 15 minutes et ne contient que ce que l'outil a déjà renvoyé à ce jeton.
- Les projections ne suppriment jamais un signal de sécurité : provenance externe, marqueur de troncature Notion (`TRUNCATION_WARNING_PREFIX`), mention de proposition en attente.
- Le cadrage « untrusted » reste la dernière étape, après le budget.

## 5. Ordre

1. Lot 0 (mesurer). Le chiffre de départ est écrit ici.
2. Lot 1 (sorties), puis lot 2 (définitions), en parallèle possible.
3. Lot 3 (passerelle), après le lot 1 : `kebab_more` y est partagé.
4. Lot 4 à tout moment ; il se range sous les Espaces s'ils sont livrés avant.

Taille totale : M+. Quatre à cinq PR.

## 6. Hors Kebab : ce que le propriétaire peut faire tout de suite

| Action | Gain | Où |
| --- | --- | --- |
| Désactiver les plugins Sales (~40 skills) et Marketing (~8) s'ils ne servent pas chaque jour | Leurs descriptions quittent chaque session, y compris les projets perso | claude.ai → Plugins |
| Choisir **une voie par service et par client** : dans un même client, Notion par Kebab **ou** natif, LinkedIn par Unipile **ou** Apify **ou** Linked, Slack par Kebab **ou** natif. « Jamais les deux » vaut par client, pas pour toute l'instance : Captain n'a pas accès aux connecteurs du compte claude.ai (recette T3), donc il garde Slack et Notion par Kebab, même si claude.ai les a en natif. | Une liste d'outils en moins par doublon | claude.ai → Connecteurs, et dashboard Kebab → portée de chaque appareil |
| Restreindre chaque client à ses connecteurs (portée par appareil, déjà disponible). Un client branché sur la clé principale voit les 132 outils. | Le poids fixe tombe au prorata des connecteurs gardés | Dashboard → appareil → connecteurs |

## 7. Ce qu'il faut du propriétaire

Ce qui se trouve dans le repo ou se mesure n'est pas demandé. Restent :

1. **Trois exports de l'instance**, lus avec le jeton admin. Ils ne contiennent ni arguments ni textes, seulement des noms, des niveaux et des cibles (chemins du vault, hôtes), à relire avant de les transmettre :
   - `GET /api/admin/devices` : les clients, leur niveau, leur portée et leur liste d'outils. Cela dit qui voit les 132 outils.
   - `GET /api/admin/connector-status` : les connecteurs actifs.
   - `GET /api/admin/audit/devices?limit=1000` : les appels réels (lectures sur 14 jours, écritures sur 90). On en tire les outils épinglés de la passerelle et un premier jet des 20 tâches de GW-06, que le propriétaire valide au lieu de les écrire.
2. **Captain** : le kit tel quel ou modifié (Hermes, autre) ; l'authentification (`CLAUDE_CODE_OAUTH_TOKEN` ou `ANTHROPIC_API_KEY`) ; `CLAUDE_MODEL` ; s'il a sa propre clé `assist` ou la clé principale ; et si `ENABLE_TOOL_SEARCH` est forcé quelque part.
3. **Le compte Claude du fil d'origine.** Le compte de cette session n'a ni plugin activé, ni Notion natif, ni Linked, ni Kebab en connecteur. Il a Cadens MCP (~190 outils), Slack et Vercel. Il faut savoir où vivent Kebab, les plugins Sales et Marketing, Notion natif et Linked.
4. **ChatGPT** : est-il branché sur Kebab et utilisé chaque semaine ? Sinon, le lot 3 (passerelle) passe après les lots 1 et 2, et ne sert d'abord qu'aux agents maison.
5. **Les décisions par service**, proposition à valider : LinkedIn par Unipile, Apify gardé pour l'enrichissement d'entreprises seulement ; Notion et Slack par Kebab pour Captain, en natif dans claude.ai.
