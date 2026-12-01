# Cahier des charges — Profiles (v3)

> Statut : **v3, en cours de réalisation** (30/11/2026). Base : `main` @ v0.1.23.
> Vision : [`profiles-brief.md`](./profiles-brief.md). Remplace `espaces-cdc.md` et les v1/v2 de ce document (historique git).
> Vocabulaire produit en anglais : **About you**, **Profile**, **AI client**, **Workspace** (réservé à l'équipe, plus tard).
> Contraintes dures : aucun droit élargi par la migration ; une instance existante continue de fonctionner sans action.

## 0. En bref

1. **Le profil est l'objet central.** Il porte tout ce qu'une IA reçoit et peut faire : nom et rôle, instructions, apps et comptes, skills visibles, notes lisibles et inscriptibles, et **une permission par outil**. Un même profil sert autant de clients qu'on veut.
2. **Connecter un client, c'est choisir son profil.** Le client lui-même ne porte plus que son identité et son cycle de vie : nom, connexion (clé ou OAuth), suspendre, expirer, faire tourner, révoquer.
3. **Les permissions se règlent comme dans Claude** : pour chaque outil, **Always allow**, **Needs approval** ou **Blocked**, avec un réglage par groupe (« Read-only tools », « Write tools ») et par connecteur.
4. **Quatre points de départ au même rang** : **Acts directly**, **Asks first**, **Notes only**, **Read only**. Choisir l'un remplit la grille ; modifier une ligne fait passer le profil en « Custom ».
5. **Needs approval veut dire : toi, dans Kebab.** Le client reçoit un aperçu et un lien ; tu valides dans l'Inbox (ou par le lien) ; le client rappelle et Kebab exécute **exactement** ce que tu as vu. Ça marche pour tous les outils et tous les clients, plus seulement pour les envois d'un assistant autonome. Depuis le §2.4, un client qui sait te demander (élicitation MCP, protocole 2026) te montre la demande dans la conversation ; l'Inbox reste le repli, et la seule voie en Asks first.
6. **Le profil par défaut** (ton assistant, nommé à l'installation) est complet au départ et modifiable comme les autres. Il ne se supprime pas.
7. **Une page Profiles** liste les profils ; chaque profil a sa page.

## 1. Modèle

### 1.1 Les trois objets

```
You (un seul)                    About you · Skills (bibliothèque) · Connectors · Memory

Profile (1 à 20, dont "default")
 ├─ identity       name · role · instructions (documents de contexte)
 ├─ mode           Acts directly | Asks first | Notes only | Read only
 ├─ permissions    une règle par outil : allow | approval | blocked (sinon : défaut du mode)
 ├─ apps           connecteurs actifs · comptes permis par connecteur
 ├─ skills         toutes | par tags
 ├─ notes          lecture : tout | dossiers · écriture : selon le mode | dossiers
 └─ limits         budgets quotidiens · durée de vie des aperçus   (Asks first)

AI client                        name · profile · key | OAuth · suspend · expire · rotate · revoke
```

### 1.2 Le profil, en données

```ts
type ToolRule = "allow" | "approval" | "blocked";

interface BrainProfile {
  id: string; // "default" | slug a-z0-9- ≤ 40 | "m-<8 hex>" (migration)
  name: string; // "Captain", ≤ 60
  role?: string; // "chief of staff", ≤ 80 ; vide = aucune ligne de rôle servie
  mode: AccessLevel; // "full" | "assist" | "memory" | "read" (Acts directly … Read only)
  rules: Record<string, ToolRule>; // nom d'outil → règle ; absent = défaut du mode
  // Les champs ci-dessous ont exactement la forme et le sens des champs d'appareil actuels
  // (src/core/devices.ts), qu'ils remplacent pour un client rattaché :
  tools: string[] | null; // liste d'outils historique (migration) ; null pour un profil neuf
  connectors: string[] | null; // null = tous
  accounts: Record<string, string[]>; // connecteur → comptes permis ; absent = tous
  skillTags: string[] | null; // null = toutes
  contextDocs: string[]; // documents servis par my_context, dans l'ordre (≤ 5) ; [] = About you seul
  vaultRead: string[] | null;
  vaultWrite: string[] | null; // en Asks first : le dossier de travail
  budgets: DeviceBudgets | null;
  approvalTtlSeconds: number | null;
  approvalChannel?: "client" | "inbox"; // §2.4 ; absent = "client" ; jamais "client" en Asks first
  origin: "builtin" | "owner" | "migration";
  createdAt: string;
  updatedAt: string;
}
```

- Store `src/core/brain-profiles.ts`, clés `brainprofile:<id>`, espace racine ; `brainprofile:tombstones` (identifiants supprimés, jamais recréés).
- `default` est synthétisé s'il manque (mode `full`, tout à `null`, nom « Assistant »). Jamais de 401 faute de `default`.
- **Choix d'architecture** : un profil a les mêmes champs de réglage qu'un appareil aujourd'hui. Pour un client rattaché, la résolution lit ces champs **sur le profil au lieu de l'appareil**, avec le code existant, puis applique `rules`. La sémantique de chaque champ est donc celle qui est déjà testée.
- Les documents de contexte restent les « profils nommés » actuels (`src/core/profiles.ts`) ; l'interface les appelle **Instructions**. Le sous-onglet « Other profiles » de la page Profile disparaît : on les édite depuis le profil qui les utilise.
- L'entrée d'appareil gagne `profileId?: string`, préservé par tous les écrivains et la rotation.

### 1.3 Les modes (points de départ)

| Libellé           | `mode`   | Sous-titre                                                                                                          |
| ----------------- | -------- | ------------------------------------------------------------------------------------------------------------------- |
| **Acts directly** | `full`   | Uses every tool without asking. Emails and messages still follow "Review before sending".                           |
| **Asks first**    | `assist` | For a client nobody watches (a bot, a scheduled agent). Reads freely; asks you before changing or sending anything. |
| **Notes only**    | `memory` | Reads, and saves notes, facts and About you. Cannot act in your apps.                                               |
| **Read only**     | `read`   | Reads your brain and apps. Changes nothing.                                                                         |

Le mode garde tous ses comportements actuels (lot A et lot B) : en Asks first, audit écrit avant chaque action, budgets, contenu externe encadré, notes d'agent séparées. Les règles affinent outil par outil, dans les limites du §1.5.

### 1.4 Une règle par outil

État affiché d'un outil, pour un profil :

| Règle stockée | État                                                                                                                                                      |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `allow`       | **Always allow** : s'exécute.                                                                                                                             |
| `approval`    | **Needs approval** : voir §2.                                                                                                                             |
| `blocked`     | **Blocked** : absent de `tools/list`, refusé à l'appel avec un message qui nomme le profil.                                                               |
| aucune        | Le **défaut du mode**, calculé par la porte actuelle (`decideToolAccess`) : refusé → Blocked ; mis sous validation → Needs approval ; sinon Always allow. |

Cas particuliers affichés tels quels :

- Un outil d'envoi qui a sa propre validation (`approval: "own"` : Gmail, Slack, Unipile…) en mode lien : « Needs approval · Review before sending » quelle que soit la règle ; `blocked` reste possible.
- Les outils qui modifient ton cerveau et savent **proposer** (`my_context_update`, `memory_remember`, `skill_propose`) : en Needs approval, ils créent une proposition dans l'Inbox (mécanique du lot B), au lieu d'un aperçu.

### 1.5 Limites dures (non modifiables, affichées « locked » avec la raison)

1. Un outil réservé au propriétaire (`adminOnly`) n'est jamais Always allow ni Needs approval hors mode `full`.
2. En **Asks first** :
   - un outil `open` (supprimer, agir sans limite) reste Blocked ;
   - un outil `outbound` n'est jamais Always allow ;
   - un outil qui écrit les notes n'est Always allow qu'avec un dossier d'écriture, et seulement dans ce dossier ;
   - un outil qui écrit le cerveau et ne sait pas proposer (`skill_template_install`…) reste Blocked.
3. En mode `confirm` (`KEBAB_APPROVAL_MODE=confirm`), Needs approval est impossible : l'outil est refusé avec un message qui l'explique, et la page du profil affiche un bandeau.
4. Dans une étape de Custom Tool, un outil en Needs approval est refusé (« appelle-le directement ») ; Blocked reste Blocked.

Une règle qui viole une limite est refusée à l'enregistrement (400) et ignorée à la lecture (le défaut du mode s'applique).

## 2. Needs approval, partout (le cœur du lot)

### 2.1 Parcours

1. Le client appelle l'outil. Kebab n'exécute rien : il stocke les arguments exacts et répond `approval_required`, `preview_id`, `approval_url`, et une phrase : « Ask the owner to approve it in Kebab (Inbox), then call this tool again with this preview_id. »
2. La demande apparaît dans **Inbox** (carte existante `inbox-approval-card.tsx`) avec : le profil et le client, l'outil, le connecteur, les arguments lisibles, la date d'expiration. Le lien ouvre la même carte.
3. Tu approuves ou refuses. Rien ne part tant que tu n'as pas approuvé.
4. Le client rappelle avec `preview_id`. Kebab exécute **les arguments stockés**, une seule fois ; les arguments passés au rappel sont ignorés et listés en retour. En attente, refusé, expiré ou déjà utilisé : refus explicite.

### 2.2 Exigences de sûreté

- Une approbation est liée au client qui l'a demandée (`requesterDeviceIdOf`) et à l'outil.
- Expiration : `approvalTtlSeconds` du profil, sinon 15 minutes.
- Pièces jointes : épinglées par SHA-256, comme aujourd'hui.
- Chaque demande, décision et exécution est tracée dans l'audit (sans contenu).
- Le transport ajoute `preview_id` au schéma d'entrée d'un outil en Needs approval, pour ce client seulement ; le manifeste et le snapshot de contrat ne changent pas.
- L'Inbox signale une demande nouvelle par le compteur existant.

### 2.3 Implémentation

- `decideToolAccess` reçoit les règles du profil et renvoie `{ allowed: true, approval: boolean }`.
- Le transport fait passer **tout** appel `approval: true` (quel que soit le mode) par un chemin unique, généralisé depuis `runAssistToolCall` et `gateTransportOutbound` : audit écrit avant, aperçu stocké, exécution sur `preview_id`.
- `needsTransportApproval` devient « la porte a dit approval et l'outil n'a pas sa propre validation ».
- Les outils qui proposent lisent une seule fonction `shouldPropose(toolName)` (mode `assist` **ou** règle `approval`) au lieu de `access === "assist"`.

### 2.4 Décision (01/12/2026) : approuver dans le client IA (élicitation MCP)

**Besoin.** Le propriétaire veut valider dans la conversation (Claude, ChatGPT, Hermes…), l'Inbox restant le repli.

**Transport.** `/api/mcp` est sans état (un serveur par requête HTTP, serverless). Une élicitation 2025 (`elicitation/create` serveur→client dans le flux SSE du `tools/call`) ne peut pas recevoir sa réponse : elle arrive dans un autre POST, sur une autre instance (le SDK le dit : « per-request legacy serving cannot receive server-to-client requests »). On s'appuie donc sur les **requêtes multi-allers-retours du protocole 2026-07-28** (MRTR) :

1. premier `tools/call` : l'aperçu est stocké **exactement comme pour l'Inbox** (arguments exacts, lié au client, durée de vie, trace) ; si la requête porte l'enveloppe `_meta` 2026 et déclare `elicitation` (formulaire) dans `clientCapabilities`, la réponse est `input_required` avec une `elicitation/create` (le résumé : outil, compte, destinataire, détails, texte exact, caractères invisibles rendus visibles ; un booléen `approve` requis) et un `requestState` signé (HMAC : tenant, client, aperçu, SHA-256 des arguments montrés, date) ;
2. le client montre la demande, puis **rejoue le même `tools/call`** avec la réponse : `accept` + `approve: true` ⇒ aperçu approuvé (canal « in client » dans l'audit et l'index) puis exécuté par `executeApproved` (arguments stockés, une fois, ce client seulement) ; `decline` / `cancel` ⇒ aperçu refusé, le modèle est prévenu que rien n'a été fait ; pas de réponse, réponse après 10 minutes, profil passé à l'Inbox entre-temps ⇒ la réponse « en attente d'approbation » d'aujourd'hui (Inbox) ; état falsifié, autre client, arguments différents ⇒ refus, rien ne s'exécute.

Tout autre client (2025, sans élicitation, bot) garde le parcours §2.1 inchangé.

**Réglage par profil** `approvalChannel` : « Where do I approve? » — _In the AI client (recommended)_ (`"client"`, défaut, migration comprise : champ absent) ou _In the Inbox_ (`"inbox"`). Composant autonome `app/config/tabs/profile-approval-channel.tsx` (onglet Permissions), enregistré tout de suite par `PATCH /api/admin/profiles/<id>`.

**Asks first ⇒ Inbox seulement.** Ce mode existe pour les clients que personne ne regarde (bot, agent planifié) : une élicitation y serait répondue par le logiciel même qui a demandé. Le store refuse `"client"` sur un profil Asks first (400), l'efface quand un profil passe en Asks first, et la porte traite tout appelant `assist` comme « inbox » quoi qu'il soit stocké.

**Jamais dans le client** : les décisions réservées au propriétaire dans le navigateur — changements de réglages proposés par un agent (`kebab_config`, appliqués depuis `/approve/<id>`), changements de profil ou de permissions (session navigateur, §4) — et les propositions (About you, faits, skills), qui ne sont pas des aperçus.

**Hypothèse de confiance** (docs/SECURITY.md §2b) : la réponse vient de l'interface du client, pas du modèle ; un client malveillant ou compromis pourrait accepter seul. D'où le réglage par profil et l'Inbox imposée en Asks first.

## 3. Résolution d'une requête

Une seule fonction, `resolveCallerSettings` (`src/core/token-scope.ts`), appelée aux points d'entrée existants (pipeline d'authentification, transport, bundle de skills, projections) :

1. Client sans entrée ou sans `profileId` : résolution actuelle, inchangée.
2. Client avec `profileId` :
   - profil introuvable ou mal formé ⇒ **401** ;
   - en-tête de tenant présent ⇒ **403** ;
   - sinon, `CallerMeta` est construit à partir des champs du profil par le code actuel, puis `rules`, `accounts` et `mode` sont ajoutés.
3. La clé principale (jeton de bootstrap ou `MCP_AUTH_TOKEN`) est rattachée à `default`, via une entrée `devices:<tokenId>` comme aujourd'hui possible.

Comptes : si le profil limite les comptes d'un connecteur, le compte résolu (argument, défaut du connecteur ou de l'instance) doit être dans la liste. Sinon : sans argument, le premier compte permis ; avec argument, refus qui nomme les comptes permis. Google, Slack, Notion et Unipile ; pour les autres connecteurs, la page dit que la limite n'existe pas.

`my_context` : la sortie pour un client de `default` sans instructions ni rôle est identique à l'octet près à celle d'aujourd'hui. La ligne de rôle n'apparaît que si `role` est renseigné, dans `initialize.instructions` et dans les projections (`CLAUDE.md`, `AGENTS.md`, `SOUL.md`) : `You work as <displayName>'s <role>. <displayName> calls this role "<name>".`

## 4. Sécurité

1. **Rattacher un client à un profil, et modifier un profil**, exige une session navigateur du propriétaire (`browserSessionStep` : cookie admin et origine identique). Un jeton admin en en-tête est refusé (403) sur ces écritures.
2. Aucun outil MCP ne change le profil d'un client ni le contenu d'un profil : `device.profile` est retiré de `kebab_config` ; `brainprofile:` rejoint `AUTHZ_KEY_PREFIXES` (`src/core/backup.ts`) : ni `mcp_backup_import` ni l'import complet ne les écrivent ni ne les suppriment.
3. Profil introuvable ⇒ 401, jamais `default`. Supprimer un profil utilisé (client non révoqué, suspendu compris) est refusé.
4. **La clé principale ouvre aussi le dashboard** : un client qui la détient peut défaire les limites de son profil. La page AI clients le dit pour chaque client qui l'utilise, avec « Give it its own connection » (OAuth pour Claude et ChatGPT, clé dédiée sinon).
5. **Miroir** : à chaque écriture d'un profil ou d'un rattachement, les champs historiques de chaque client rattaché sont réécrits avec les valeurs du profil ; une règle non représentable est reportée du côté sûr (Needs approval et Blocked ⇒ outil absent de la liste `tools`). Revenir à la version précédente ne donne jamais plus que le profil, sauf la limite des comptes (écrite dans la note de version).
6. Une écriture de règle est validée contre les limites dures (§1.5) côté serveur.

## 5. Migration

Paresseuse et rejouable, attendue, sous verrou (`setIfNotExists`), lancée à l'ouverture des pages Profiles et AI clients et à chaque écriture de profil. Chaque passe traite toutes les entrées racine sans `profileId`.

1. `default` existe (synthétisé). La clé principale est rattachée à `default` **seulement si** son entrée n'a aucun réglage (sinon règle 2).
2. Pour chaque entrée racine non révoquée, lisible, sans jumelle dans un tenant : **empreinte** = `access`, `tools`, `connectors` (absent ≠ vide), `skillTags` (absent ≠ vide), documents servis (liste ordonnée brute, `profile` et `profiles`), `vaultRead`, `vaultWrite`, `budgets`, `approvalTtlSeconds`.
   - Empreinte égale à celle de `default` ⇒ `default`.
   - Sinon ⇒ profil `m-<8 hex du SHA-256 de l'empreinte>`, créé au besoin avec exactement ces valeurs, `rules: {}`. Nom : le libellé du mode si l'empreinte n'a que le mode (« Notes only »), sinon le libellé du premier client.
3. L'écriture n'ajoute que `profileId`, après relecture de l'entrée ; si elle a changé entre-temps, la passe recommence pour elle.
4. Entrée illisible, jumelle de tenant, ou au-delà de 20 profils : **non touchée** ; AI clients l'affiche sous « Custom settings » avec « Move to a profile ».

**Test d'égalité** : sur un KV d'exemple, pour chaque clé et chaque outil du registre, décision de la porte, besoin de validation, sortie de `my_context`, skills listées, dossiers lisibles et inscriptibles, budgets : identiques avant et après ; deux passes donnent le même état. Cas : sans restriction ; jeton sans entrée ; `assist` avec et sans zone ; `assist` OAuth ; OAuth `read` et `memory` ; deux clients identiques ; un document nommé seul ; documents composés où `default` n'est pas premier ; cinq documents ; document lié supprimé ; About you en mode vault ; préréglage chief of staff ; entrée illisible ; jeton géré ; suspendu ; révoqué ; jumelle de tenant ; plus de 20 empreintes ; retour arrière puis remise à jour.

## 6. Interface

### 6.1 Navigation

```
Overview · Inbox
YOUR BRAIN     About you · Skills · Memory
CONNECTIONS    Connectors · Profiles · AI clients
Activity · Settings
```

« Profile » devient **About you** (URL `?tab=profile` conservée). **Profiles** : `?tab=profiles`, un profil : `?tab=profiles&id=<id>`.

### 6.2 Écrans

| Écran                         | Contenu                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Profiles**                  | Phrase d'explication : « A profile is the brief an AI gets from your brain: the role it plays for you, what it may use, and what it must ask you first. Every AI client uses one. » Une carte par profil : nom, rôle, mode (ou « Custom · based on … »), résumé, clients. « New profile ».                                                                                                                                                                                            |
| **New profile**               | Nom, puis l'un des quatre modes (cartes au même rang, avec leur sous-titre). Créé, il s'ouvre.                                                                                                                                                                                                                                                                                                                                                                                        |
| **Un profil — en-tête**       | Nom, rôle (éditables), mode, nombre de clients. Bandeau si le mode `confirm` empêche Needs approval.                                                                                                                                                                                                                                                                                                                                                                                  |
| **Instructions**              | Les documents servis, dans l'ordre : About you (case « Include About you »), puis les instructions propres (éditeur existant). Aperçu en lecture seule : « Preview what this profile sends ».                                                                                                                                                                                                                                                                                         |
| **Permissions**               | Les quatre modes en tête (choisir réinitialise la grille, avec confirmation). Puis, par connecteur actif, deux groupes **Read-only tools** et **Write tools** ; chaque groupe a un réglage « Mixed / Always allow / Needs approval / Blocked » ; chaque ligne : nom, description courte, état, icône de verrou avec sa raison si la limite est dure. Un groupe **Your brain** en premier (About you, faits, skills, notes). Un interrupteur par connecteur pour le retirer du profil. |
| **Accounts**                  | Pour Google, Slack, Notion, Unipile : « All accounts / Only… ». Les autres : « Account limits are not available for this app ».                                                                                                                                                                                                                                                                                                                                                       |
| **Notes**                     | Lecture : tout ou dossiers. Écriture (Asks first) : dossier de travail, avec détection d'un dossier existant au nom du profil.                                                                                                                                                                                                                                                                                                                                                        |
| **Skills**                    | Toutes, ou par tags.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **Limits** (Asks first)       | Budgets quotidiens, durée de vie des aperçus.                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Clients**                   | Les clients du profil, avec « Move to another profile ».                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Enregistrer                   | Toute modification qui change ce que des clients peuvent faire les liste avant d'enregistrer, dans les deux sens.                                                                                                                                                                                                                                                                                                                                                                     |
| **AI clients**                | Une ligne par client : nom détecté, **profil** (lien), dernier appel, état. « Change profile » (confirmation : ce que le client gagne et perd). Plus aucun réglage de permission ici. Clé partagée par plusieurs clients et clé principale : message du §4.4.                                                                                                                                                                                                                         |
| **Connect a client**          | 1. Quel client (Claude ou ChatGPT · outil avec clé · bot ou agent programmé). 2. **Quel profil** (liste, « New profile »). Le parcours bot présélectionne un profil Asks first, ou propose d'en créer un (« Captain », dossier de travail).                                                                                                                                                                                                                                           |
| **Connexion OAuth**           | « **Claude** will connect to your brain with the profile **[Captain ▾]** — Acts directly » puis « Allow ». Plus de libellé, ni de tags, ni de niveau.                                                                                                                                                                                                                                                                                                                                 |
| **Overview, Activity, Inbox** | Chaque ligne nomme le profil et le client : « Captain · Railway bot asked to create an event ».                                                                                                                                                                                                                                                                                                                                                                                       |
| **Après la mise à jour**      | Carte unique dans l'Overview : « Your AI clients now use profiles. Name your main profile. » Et si un bot utilise la clé principale : « Your bot shares your main key. Give it its own profile and key. »                                                                                                                                                                                                                                                                             |
| **Installation**              | Étape « Name your assistant » (nom du profil `default`, rôle).                                                                                                                                                                                                                                                                                                                                                                                                                        |

### 6.3 API admin

Toutes sous `withAdminAuth` ; écritures sous `browserSessionStep`.

| Route                                        | Méthode              | Rôle                                                                                                             |
| -------------------------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `/api/admin/profiles`                        | GET / POST           | Liste (avec clients) ; création `{ name, mode }`                                                                 |
| `/api/admin/profiles/[id]`                   | GET / PATCH / DELETE | Lecture ; modification partielle (validée, miroir) ; suppression (refusée si utilisé)                            |
| `/api/admin/profiles/[id]/permissions`       | GET                  | La grille : connecteurs → groupes → outils `{ name, description, state, rule, locked, lockReason, ownApproval }` |
| `/api/admin/profiles/[id]/diff`              | POST                 | Ce que des clients gagnent et perdent avec un brouillon de modification                                          |
| `/api/admin/devices` action `set-profile-id` | POST                 | Rattacher un client (session navigateur)                                                                         |

Les actions `set-access`, `set-tools`, `set-vault-zones`, `set-profile`, `set-profiles`, `set-skill-tags`, `set-connectors`, `set-budgets`, `set-approval-ttl` sur un client rattaché répondent 409 « This client uses the profile X: change the profile ». Elles restent pour les clients « Custom settings ».

## 7. Exigences

| ID     | Exigence                                                                                                                                                                      | Critères d'acceptation                                                                                                                      |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| PRF-01 | Store des profils (§1.2), validation, tombstones, `default` synthétisé.                                                                                                       | Tests store ; contrat `kv-allowlist`.                                                                                                       |
| PRF-02 | `profileId` sur l'appareil, préservé partout.                                                                                                                                 | Un test par écrivain et pour la rotation.                                                                                                   |
| PRF-03 | Résolution du §3.                                                                                                                                                             | Un test par cas ; `tests/regression/*` verts sans modification.                                                                             |
| PRF-04 | Règles par outil et limites dures (§1.4, §1.5) dans la porte unique, pour la liste, l'appel et les Custom Tools.                                                              | Matrice : 4 modes × 3 règles × classes d'outils ; liste et appel concordent.                                                                |
| PRF-05 | Needs approval généralisé (§2), propositions pour les outils qui proposent.                                                                                                   | Tests transport : demande, approbation, refus, expiration, réutilisation, arguments ignorés, client différent ; `full` et `memory` compris. |
| PRF-06 | Comptes permis (§3).                                                                                                                                                          | Tests Google, Slack, Notion, Unipile.                                                                                                       |
| PRF-07 | Sécurité §4 (session navigateur, backup, `kebab_config`, 401, suppression, miroir).                                                                                           | Un test par point.                                                                                                                          |
| PRF-08 | Migration §5.                                                                                                                                                                 | Test d'égalité, tous les cas.                                                                                                               |
| PRF-09 | API admin §6.3, 409 sur les anciennes actions.                                                                                                                                | Tests de routes ; contrats `pipeline-coverage` et `route-rehydrate-coverage`.                                                               |
| PRF-10 | Page Profiles et page d'un profil (§6.2), grille comprise.                                                                                                                    | Tests UI ; 0 violation axe ; pas de défilement horizontal à 390 px.                                                                         |
| PRF-11 | AI clients, Connect a client, connexion OAuth (§6.2).                                                                                                                         | Tests UI des trois chemins et de la page OAuth ; `profileId` absent ou inconnu ⇒ 400.                                                       |
| PRF-12 | Libellés : « About you », modes, états d'outil ; « Unattended assistant » et « Everything » disparaissent partout, textes lus par les modèles compris.                        | Recherche des anciens libellés vide.                                                                                                        |
| PRF-13 | Ligne de rôle, carte d'après mise à jour, étape d'installation, Overview/Activity/Inbox nomment le profil.                                                                    | Tests.                                                                                                                                      |
| PRF-14 | Docs : README, `docs/SECURITY.md`, `docs/CLIENTS.md`, `docs/CHIEF-OF-STAFF.md`, `docs/API.md`, `docs/ARCHITECTURE.md`, `content/docs/*`, kit chief of staff, note de version. | `test:doc-counts` vert ; chaque point du §4 cité dans `SECURITY.md`.                                                                        |

## 8. Hors périmètre

Profil choisi par l'URL ou en cours de conversation ; skills propres à un profil ; masquer des sections d'About you ; dossier de travail partagé par des profils différents ; workspace d'équipe ; validation dans une fenêtre du client (MCP elicitation).

## 9. Risques

| Risque                                        | Parade                                                                 |
| --------------------------------------------- | ---------------------------------------------------------------------- |
| La migration élargit un droit                 | Test d'égalité ; entrées non représentables laissées telles quelles    |
| Un client se réattribue un profil plus large  | §4.1, §4.2 ; testé avec un jeton admin en en-tête                      |
| Needs approval rend un client inutilisable    | Message clair au client ; carte dans l'Inbox ; Always allow en un clic |
| Grille de 130 outils illisible                | Groupes, réglage par groupe, connecteurs inactifs repliés              |
| Retour arrière                                | Miroir côté sûr ; limite des comptes dans la note de version           |
| Scripts qui utilisaient l'API admin par jeton | `docs/API.md` et note de version                                       |
