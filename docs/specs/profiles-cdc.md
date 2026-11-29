# Cahier des charges — Profiles

> Statut : **v2, relue trois fois** (produit, sécurité, faisabilité), **amendée par les retours du propriétaire du 30/11** (section suivante) ; v3 à écrire. Rédigée le 29/11/2026. Base : `main` @ `9d43b5b` (v0.1.22).
> Vision : [`profiles-brief.md`](./profiles-brief.md). Remplace `espaces-cdc.md`.
> Vocabulaire produit en anglais : **About you**, **Profile**, **AI client** (une connexion), **Workspace** (réservé à l'équipe, plus tard).
> Contrainte dure : aucun droit élargi par la migration ; aucun changement de comportement pour une instance existante, sauf les deux durcissements listés au §4.6.
> Ce lot n'est pas lancé. L'ordre proposé est au §7.

## Retours du propriétaire sur la v2 (30/11/2026) — v3 à écrire

La v2 ci-dessous est **dépassée sur quatre points**. Elle reste la référence pour la migration (§4), les invariants de sécurité 3, 5, 6 et 7 (§2.4) et le découpage. Une v3 sera écrite puis relue (sécurité, faisabilité) une fois la question ouverte tranchée.

| Sujet                | v2                                        | Retour du propriétaire, retenu pour la v3                                                                                                                                                                                                 |
| -------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Où vivent les droits | Sur le client (Acts directly, Asks first) | **Sur le profil**, capacité par capacité, avec quelques droits transverses (mémoire, About you, skills, budgets)                                                                                                                          |
| Taxonomie            | Deux niveaux + « Limit this client »      | Celle de Claude, par outil : **Always allow · Needs approval · Blocked**, réglable par groupe (« Read-only tools », « Write tools »). Les quatre niveaux actuels deviennent quatre **préréglages au même rang** qui remplissent la grille |
| Page Profiles        | Pas d'onglet, carte dans AI clients       | **Une page Profiles** : liste, et pour chaque profil ses connecteurs et permissions, ses skills, sa mémoire, ses clients                                                                                                                  |
| Profil par défaut    | Fixe, toujours complet                    | Complet par défaut, **modifiable** comme les autres                                                                                                                                                                                       |

Ce que cela implique, à instruire dans la v3 :

- « Needs approval » s'appuie sur la validation générique du transport (`src/core/approval-gate.ts`, `transportApproval` dans `src/core/tool-access.ts`), aujourd'hui réservée aux envois d'un client `assist`. Il faut l'étendre à tout outil qui écrit. La validation est celle du propriétaire (lien ou Inbox), pas une fenêtre dans le client.
- Les réglages propres à un assistant autonome (règles, dossier de travail, budgets, liste d'outils) retournent sur le profil. Les documents `asks-first` et le dossier de travail « sur le client » de la v2 disparaissent.
- Une clé qui ouvre le dashboard n'est limitée par aucun profil (invariant 4, inchangé). Un profil ne limite donc vraiment que les clients qui ont leur propre connexion : connexion OAuth ou clé dédiée.
- **Question ouverte** : un même assistant utilisé sous surveillance (Claude Desktop) et seul (bot). Option A, recommandée : deux profils, le parcours « bot » crée le sien avec le préréglage « Ask before acting ». Option B : un seul profil, et un client peut être réglé plus strict que son profil, jamais plus large.
- Nom du profil par défaut : « Lead dog » proposé par le propriétaire, à décider avec le chantier de nom du produit. Le nom reste un champ libre.

## 0. En bref

1. **Un profil est le brief qu'une IA reçoit de ton cerveau** : le rôle qu'elle joue pour toi, des instructions en plus de About you, et les apps et comptes qu'elle peut utiliser.
2. **Chaque client IA utilise un profil.** Le premier s'appelle comme ton assistant (« Captain ») et a toujours accès à tout. Les autres profils (« Dev », « Work ») retirent des choses.
3. **Visible dès le premier jour, sans nouvelle page.** La page **AI clients** range les clients dans une carte par profil : avec un seul profil, tu vois une carte « Captain » et tes clients dedans.
4. **Ce qu'un client fait sans te demander se règle sur le client**, pas sur le profil : **Acts directly** ou **Asks first**. Deux limites existent en plus : **Notes only** et **Read only**.
5. **Aucune question de plus pour connecter un client.** Le profil et la confiance sont déduits du chemin choisi, annoncés en une phrase, avec un lien « Change ».
6. **Seul le propriétaire, dans son navigateur, rattache un client à un profil.** Les restrictions d'un profil valent pour les clés dédiées et les connexions OAuth. La clé principale, elle, ouvre le dashboard : elle garde toujours tout, et l'écran le dit.
7. **La mécanique de sécurité ne change pas** (niveaux, effets, zones, budgets, audit). Le dossier de travail d'un assistant reste un réglage du client.

## 1. Ce que les relectures ont changé

| Sujet                                       | v1                                             | v2                                                                                                                   | Pourquoi                                                                                                                                        |
| ------------------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Place dans l'interface                      | Nouvel onglet **Profiles**                     | Pas d'onglet : **AI clients** groupée par profil                                                                     | Trois clients, un profil : un onglet de plus n'apporte rien et le lien client ↔ profil se lit mieux au même endroit                             |
| Formulation                                 | « as Captain »                                 | Le client est **dans la carte Captain** ; ailleurs : « uses Captain »                                                | « as Captain » laisse croire que Claude devient Captain                                                                                         |
| Questions à la connexion                    | Profil + confiance, deux fois (chooser, OAuth) | Aucune : une phrase et « Change »                                                                                    | Le chooser ne crée pas de clé pour le parcours OAuth : ses réponses n'arrivaient même pas à la page de connexion                                |
| Niveaux affichés                            | Quatre, en échelle                             | Deux (**Acts directly**, **Asks first**) + un réglage « Limit this client » (**Notes only**, **Read only**)          | Ce n'est pas une échelle : `memory` écrit About you directement, `assist` ne fait que proposer                                                  |
| Éditeur de profil                           | Cinq blocs                                     | Nom et rôle · Extra instructions · Apps and accounts · Used by · aperçu                                              | Skills, dossiers de mémoire et interrupteur About you n'ont pas d'usage concret aujourd'hui ; les champs existent pour la migration, sans écran |
| Profil par défaut                           | Restreignable, changeable                      | **Fixe (`default`) et toujours complet**                                                                             | Modèle mental simple (« Captain a tout, les autres retirent »), migration sûre, pas de verrouillage accidentel                                  |
| Dossier de travail                          | Sur le profil                                  | **Sur le client**, comme aujourd'hui                                                                                 | Sur le profil, il donnait un droit d'écriture à des clients `assist` qui n'en ont pas, et reliait un agent autonome aux clients surveillés      |
| Règles de l'assistant autonome              | Non traité (`cos-rules` sans place)            | Un profil a des **instructions servies seulement aux clients Asks first**                                            | Les règles du bot (horaires, quand demander) ne doivent pas arriver dans Claude Desktop                                                         |
| Invariant « seul le propriétaire rattache » | Affirmé                                        | **Appliqué** : session navigateur exigée ; clé principale toujours sur `default`                                     | Sur une instance `/welcome`, la clé principale est aussi le jeton admin : un client qui la détient pouvait tout réattribuer par l'API           |
| Comptes par profil                          | Défaut + liste permise, 3 connecteurs          | Une liste permise par connecteur, vérifiée sur le compte **résolu**, Unipile compris ; limite affichée pour le reste | La v1 retombait sur le compte par défaut de l'instance, même non permis                                                                         |
| Rôle servi au client                        | En-tête dans `my_context`                      | Dans `initialize.instructions` et les projections ; `my_context` inchangé                                            | Un client qui n'appelle jamais `my_context` ne voyait pas le rôle ; et `my_context` reste identique à l'octet près                              |
| Écritures de contexte                       | `my_context_update` redirigé (PRF-08)          | **Reporté** ; un seul durcissement (§4.6)                                                                            | La v1 détournait l'écriture par défaut de tous les clients existants, `kebab_setup` compris                                                     |
| Découpage                                   | 3 PR                                           | 4 PR, chacune publiable seule                                                                                        | Après la PR 1 de la v1, `main` migrait sans interface                                                                                           |

## 2. Modèle

### 2.1 Les trois objets

```
You (un seul)
 ├─ About you        ton contexte et tes préférences (l'actuelle page Profile)
 ├─ Skills           une bibliothèque
 ├─ Connectors       apps et comptes
 └─ Memory           notes et faits

Profile (1 à 20 ; "default" est fixe et complet)
 ├─ name, role       « Captain » · « chief of staff »
 ├─ instructions     en plus de About you, pour tous les clients du profil
 ├─ solo rules       servies seulement aux clients Asks first
 └─ apps, accounts   tout, ou une sélection (jamais sur "default")

AI client (une connexion : clé principale, clé dédiée, connexion OAuth)
 ├─ profile          le profil utilisé
 ├─ trust            Acts directly · Asks first   (limites : Notes only · Read only)
 ├─ en Asks first    outils permis sans demander, budgets, durée des aperçus, dossier de travail
 └─ accès            renommer, suspendre, expirer, faire tourner, révoquer
```

La phrase qui explique le modèle, affichée en tête de **AI clients** :

> A profile is the brief an AI gets from your brain: the role it plays for you, and which apps it may use. Every AI client uses one.

### 2.2 Le profil, en données

```ts
interface BrainProfile {
  id: string; // "default", ou slug a-z0-9-, ≤ 40 ; "m-<8 hex>" pour un profil né de la migration
  name: string; // "Captain"
  role?: string; // "chief of staff", ≤ 80 ; vide = aucune ligne de rôle servie
  context: { doc: string; when: "always" | "asks-first" }[]; // ordonné, ≤ 5, "default" = About you
  connectors: "all" | string[];
  accounts: Record<string, string[]>; // comptes permis par connecteur ; absent = tous
  skills: "all" | { ids: string[]; tags: string[] }; // union ; pas d'écran d'édition en v1
  memoryRead: "all" | string[]; // dossiers ; pas d'écran d'édition en v1
  origin: "builtin" | "owner" | "migration";
  createdAt: string;
  updatedAt: string;
}
```

- Store : `src/core/brain-profiles.ts`, clés `brainprofile:<id>`, espace racine. Le profil `default` est synthétisé s'il manque (jamais un 401 faute de `default`).
- `default` : `context` contient toujours `{ doc: "default", when: "always" }` ; `connectors`, `skills`, `memoryRead` valent `"all"` et ne sont pas modifiables.
- **Les documents de contexte sont les « profils nommés » d'aujourd'hui** (`src/core/profiles.ts`, clés `context:profile:<name>`, avec leur historique). Le code garde leur nom ; l'interface les présente comme _Extra instructions_ et _Rules when it works on its own_. Plafond de documents nommés inchangé (20).
- L'entrée d'appareil gagne `profileId?: string` (`src/core/devices.ts`, validateurs `AGENT_FIELD_VALIDATORS`, les cinq écrivains). Pas de réglage d'instance : la clé principale n'a pas besoin d'être rattachée (§2.4, invariant 3).
- Un identifiant supprimé est gardé dans `brainprofile:tombstones` : il ne peut pas être recréé, ni par l'interface ni par un import.

### 2.3 La confiance, en mots

| Libellé           | Niveau   | Sous-titre affiché                                                                                                                       |
| ----------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Acts directly** | `full`   | Uses the tools of its profile without asking. Emails and messages still follow your "Review before sending" setting.                     |
| **Asks first**    | `assist` | Reads, writes only in its own folder, proposes changes to your brain, asks before sending. The tools you list for it run without asking. |
| **Notes only**    | `memory` | (limite) Reads, saves notes and facts, edits About you. Cannot act in your apps.                                                         |
| **Read only**     | `read`   | (limite) Reads.                                                                                                                          |

- Les niveaux, leurs règles et leurs défauts ne changent pas (CDC personal brain §7.2). Seuls les libellés changent : « Everything » → **Acts directly**, « Unattended assistant » → **Asks first**, « Read + profile and notes » → **Notes only**. Source unique : `src/core/access-levels.ts` et `src/core/config-proposals.ts`.
- Les sous-titres ne promettent que ce que le code garantit : en `full`, seuls les envois passent par le mode de validation choisi ; un événement d'agenda, une issue GitHub ou Linear, une action Composio s'exécutent directement. En `assist`, un outil listé s'exécute sans demander, même s'il sort des données.
- **Quand choisir Asks first** : dès qu'un client agit sans que tu voies ses appels d'outils avant qu'ils s'exécutent (bot Telegram, agent programmé, script). Tu peux être en train de lui parler : ce qui compte, c'est que personne ne regarde ce qu'il lit et déclenche.
- **Défaut selon le chemin, inchangé** : connexion OAuth → Notes only ; clé → Acts directly ; bot → Asks first. L'écran l'annonce au lieu de le demander.
- **Lever une limite au bon moment** : quand un client Notes only ou Read only se voit refuser un outil à cause de son niveau, une carte arrive dans l'Inbox : « Claude tried to create a calendar event. Let it act directly? ». Une carte par client, pas plus d'une par semaine, « Keep it limited » la fait taire. Jamais pour un client Asks first.

### 2.4 Invariants

1. Un profil **retire** ; il n'accorde rien. `default` ne retire rien.
2. Le niveau de confiance et la zone d'écriture vivent sur le client et décident seuls de ce qui s'exécute sans validation.
3. Rattacher un client à un profil, changer sa confiance ou ses exceptions exige une **session navigateur du propriétaire** (cookie + origine identique, `browserSessionStep`). Un jeton admin en en-tête est refusé (403). Le rattachement à un profil ne passe par aucun outil MCP, aucun paramètre de requête, aucune proposition. Un changement de confiance proposé par `kebab_config` reste possible : il n'existe qu'une fois validé par le propriétaire dans son navigateur, comme aujourd'hui.
4. Une clé qui peut ouvrir le dashboard (la clé principale d'une instance sans `ADMIN_AUTH_TOKEN`) est toujours servie avec `default`. L'interface le dit : « This is your main key: it always gets everything. To limit a client, give it its own key. »
5. Un client dont le profil n'existe plus est **refusé** (401), jamais servi avec `default`. Supprimer un profil utilisé est refusé ; « utilisé » = toute entrée non révoquée, suspendue comprise.
6. Les champs historiques d'un appareil restent le **miroir** des restrictions de son profil : un retour à la version précédente, ou la perte de `profileId`, ne donne jamais plus que le profil (limite : §4.5).
7. Les profils sont une donnée d'autorisation : ni `mcp_backup_import` ni l'import complet ne les créent, ne les modifient, ne les suppriment (`AUTHZ_KEY_PREFIXES`).
8. Une bibliothèque de skills, une mémoire, un About you.

### 2.5 Ce qu'un profil ne fait pas

- **Il ne cache pas About you.** Un profil migré peut ne pas servir About you dans son contexte ; si le client lit la mémoire, il peut le retrouver. C'est de la pertinence, pas du secret. Pour cacher, on limite les apps, les comptes et les dossiers.
- **Il ne porte ni le ton ni le rythme d'un canal.** Le profil dit le rôle et les priorités. La cadence, les horaires et le ton Telegram restent dans le kit du runtime (`docs/examples/chief-of-staff/`) et dans les _solo rules_.
- **Il ne limite pas les comptes de tous les connecteurs.** Google, Slack, Notion et Unipile : oui. Composio, API connections, navigateur : marche/arrêt seulement, et l'écran le dit.

## 3. Résolution d'une requête

Une seule fonction (`resolveCallerSettings`, dans `src/core/token-scope.ts`) remplace les quatre lectures actuelles (`token-scope.ts:127,158,240,355`). Elle est appelée aux quatre points d'entrée (`pipeline/auth-step.ts`, transport, bundle de skills, projections) et pose le résultat dans le contexte que lisent déjà les skills, le vault, la mémoire et l'exécuteur de Custom Tools.

| Réglage effectif                             | Client avec `profileId`                                                                                                                                                                                | Client sans `profileId`      |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------- |
| Contexte (`my_context`)                      | `profile.context`, filtré par `when` (les documents `asks-first` seulement en `assist`), **rendu par la fonction actuelle** avec la liste obtenue                                                      | Champs historiques, inchangé |
| Ligne de rôle                                | Si `role` est renseigné : dans `initialize.instructions` et dans les projections. Jamais dans `my_context`                                                                                             | Aucune                       |
| Skills visibles                              | `profile.skills` (union des identifiants et des tags)                                                                                                                                                  | `skillTags`, inchangé        |
| Connecteurs                                  | `profile.connectors`, plus les connecteurs de base toujours présents ; `admin` seulement s'il est listé ou si `"all"`                                                                                  | `connectors`, inchangé       |
| Compte d'un connecteur                       | Sans argument : le défaut de l'instance s'il est permis, sinon le premier permis. Avec argument : refusé s'il n'est pas permis, le message nomme les comptes permis. Contrôle sur l'identifiant résolu | Inchangé                     |
| Lecture de la mémoire                        | `profile.memoryRead`, plus la zone d'écriture du client                                                                                                                                                | `vaultRead ∪ vaultWrite`     |
| Écriture, outils, budgets, durée des aperçus | Le client, exactement comme aujourd'hui (la liste d'outils s'applique à tous les niveaux), puis ∩ connecteurs du profil                                                                                | Inchangé                     |

Règles de bord :

- Document de contexte manquant : il est sauté. Il n'est **jamais** remplacé par About you (durcissement, §4.6). Supprimer un document utilisé par un profil est refusé.
- La liste filtrée d'un client de `default` qui ne contient que About you passe par le chemin « sans liaison » actuel : la sortie est identique à l'octet près à celle d'aujourd'hui.
- `profileId` inconnu ou mal formé ⇒ 401. Entrée sans `profileId` ⇒ champs historiques (qui sont le miroir, invariant 6), et la prochaine passe de migration la reprend.
- Tenants : les profils vivent à la racine. Un client rattaché à un profil qui présente un en-tête de tenant ⇒ 403. Un jeton historique avec en-tête de tenant reste servi comme aujourd'hui (`tests/regression/personal-brain-transport.test.ts`).
- Dans Activity et l'Inbox, le profil affiché est résolu à l'affichage depuis l'identifiant du client ; les événements d'audit ne changent pas de format.

## 4. Migration

### 4.1 Déroulé

Paresseuse et rejouable : les clients non migrés se résolvent comme aujourd'hui, donc rien ne presse. Elle s'exécute, attendue, à l'ouverture de **AI clients** et à chaque écriture d'un profil, sous un verrou (`setIfNotExists`). Chaque passe examine toutes les entrées racine sans `profileId` : un marqueur global ne suffit pas, car une version antérieure qui réécrit une entrée lui fait perdre `profileId`.

1. `default` existe (synthétisé). Nom : « Assistant » tant que le propriétaire ne l'a pas nommé (§5.3).
2. Pour chaque entrée racine, non révoquée, lisible, sans entrée jumelle dans un tenant, calculer l'**empreinte** : liste ordonnée brute des documents de contexte, `skillTags` (absent ≠ vide), `connectors` (absent ≠ vide), `vaultRead`.
   - Empreinte vide → `default`.
   - Client `assist` dont la seule particularité est de servir `["default", X]` → `default`, avec `{ doc: X, when: "asks-first" }` ajouté au profil. Deux conditions : `default` n'a pas déjà un autre document `asks-first`, et tous les clients `assist` qui rejoignent `default` servent ce même document (sinon l'un d'eux recevrait des règles qu'il n'avait pas). À défaut, règle générale ci-dessous. C'est le cas du préréglage « chief of staff » et de son document `cos-rules` : le bot devient un client de Captain, sans que ses règles arrivent chez les autres clients.
   - Sinon → le profil `m-<8 premiers hex du SHA-256 de l'empreinte>`, créé au besoin. Nom : celui du document nommé s'il y en a un seul, sinon le libellé du premier client. Les clients de même empreinte le partagent.
3. Tout le reste ne bouge pas : niveau, liste d'outils, zones d'écriture, budgets, durée des aperçus, suspension, expiration.
4. Les champs historiques ne sont pas effacés et restent tenus à jour (miroir).
5. L'écriture n'ajoute que `profileId`, après relecture de l'entrée : si elle a changé entre-temps (suspension, révocation), la passe recommence pour cette entrée.

### 4.2 Ce qui n'est pas migré

Une entrée illisible, une entrée qui a une jumelle dans un tenant, ou toute entrée au-delà de 20 profils **n'est pas touchée** : elle garde la résolution historique. **AI clients** l'affiche hors des cartes, sous « Custom settings », avec « Move to a profile » (qui liste ce que le client gagne ou perd).

### 4.3 Sort des actions et écrans actuels

| Aujourd'hui                                                                                                | Après la PR C                                                                                                                                             |
| ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Actions admin `set-profile`, `set-profiles`, `set-skill-tags`, `set-connectors` (`admin/devices/route.ts`) | Refusées (410) pour un client rattaché à un profil ; conservées pour « Custom settings »                                                                  |
| `set-access`, `set-vault-zones`                                                                            | Conservées, session navigateur exigée (invariant 3)                                                                                                       |
| `set-profile-id` (nouveau)                                                                                 | Session navigateur ; confirmation qui liste gains et pertes                                                                                               |
| Champs de pertinence de `invite`, `create-preset`, `createManagedDevice`                                   | Remplacés par `profileId` ; le préréglage ne lie plus `cos-rules` lui-même, il l'ajoute au profil                                                         |
| `/api/config/profiles` et le sous-onglet « Other profiles » de la page Profile                             | Sous-onglet retiré ; les documents s'éditent depuis le profil qui les utilise ; un document orphelin reste listé sous About you → « Unused instructions » |
| `device.profile` dans `kebab_config`                                                                       | Retiré, à tous les niveaux                                                                                                                                |
| Page de connexion OAuth : champs libellé, tags de skills, profil nommé                                     | Retirés ; `profileId` obligatoire (400 sinon), présélectionné sur `default`                                                                               |

### 4.4 Test de migration

Sur un KV d'exemple, pour chaque clé et chaque outil du registre : décision de la porte, sortie de `my_context`, skills listées, dossiers lisibles, compte résolu sont **identiques avant et après**. Deux passes donnent le même état. Cas couverts :

1. aucune restriction ; 2. jeton sans entrée ; 3. `assist` avec zone ; 4. `assist` **sans** zone (n'écrit toujours rien) ; 5. `assist` OAuth ; 6. OAuth `read` ; 7. deux clients identiques ; 8. un seul profil nommé lié (About you non servi) ; 9. profils composés dont `default` n'est pas premier ; 10. cinq documents ; 11. document lié supprimé ; 12. About you en mode vault ; 13. préréglage chief of staff (`default` + `cos-rules`) à côté d'un client `full` ; 14. entrée illisible (non touchée) ; 15. jeton géré ; 16. client suspendu, client révoqué ; 17. entrée jumelle dans un tenant, et jeton avec en-tête de tenant ; 18. plus de 20 empreintes ; 19. retour arrière, modification sous l'ancienne version, puis remise à jour.

### 4.5 Retour arrière

Revenir à la version précédente rétablit le comportement d'avant, grâce au miroir. Une seule restriction n'a pas de champ historique : les **comptes permis**. Elle n'existe pas dans l'ancienne version, et la note de version le dit. À la remise à jour, un client qui a perdu son `profileId` retrouve le profil de son empreinte ; si plusieurs profils correspondent, il prend celui qui permet le moins de comptes et sa ligne affiche « Check this client's profile ».

### 4.6 Les deux durcissements assumés

1. **Écrire les instructions d'un profil.** Un document de contexte autre que About you, dès qu'un profil l'utilise, ne s'écrit directement que depuis un client Acts directly. En dessous, `my_context_update` crée une proposition dans l'Inbox. Aujourd'hui, un client Notes only lié à un profil nommé l'écrit directement : il pourrait réécrire les règles que suit le bot. About you ne change pas.
2. **Document de contexte manquant.** Il n'est plus remplacé par About you pour un client rattaché à un profil.

## 5. Interface

### 5.1 Navigation

```
Overview
Inbox
YOUR BRAIN     About you · Skills · Memory
CONNECTIONS    Connectors · AI clients
Activity
Settings
```

Seul changement : « Profile » devient **About you** (URL `?tab=profile` conservée). Pas de nouvel onglet. Un profil s'ouvre depuis sa carte : `?tab=devices&profile=<id>`.

### 5.2 Écrans

| Écran                       | Contenu                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **AI clients**              | La phrase du §2.1. Une carte par profil : nom, rôle, résumé (« Gets everything in your brain » ou « 4 apps · work accounts only »), « Edit ». Dans la carte : ses clients (nom détecté, confiance en mots, dernier appel) et « Connect a client ». Sous les cartes, discret : « New profile ». Hors cartes, s'il y en a : « Custom settings » (§4.2).        |
| Clé partagée                | Quand une clé sert plusieurs clients détectés : « Claude, ChatGPT and Captain bot share your main key: same profile, same trust. Give one its own key to set it apart. » avec le bouton correspondant.                                                                                                                                                       |
| **Un profil**               | Name et role (une ligne) · Extra instructions (une zone de texte) · Rules when it works on its own (visible si le profil a un client Asks first ou un document de ce type) · Apps and accounts (absent pour `default` : « Captain always gets everything ») · Used by · **Preview what this profile sends** (lecture seule : ligne de rôle, contexte, apps). |
| Apps and accounts           | Une ligne par app connectée : interrupteur, puis « All accounts / Only… » pour Google, Slack, Notion, Unipile. Pour les autres : interrupteur seul et « Account limits are not available for this app ».                                                                                                                                                     |
| Réglages migrés             | Si un profil migré limite les skills ou les dossiers de mémoire : bloc en lecture seule « Migrated settings » et « Reset to everything ».                                                                                                                                                                                                                    |
| Enregistrer un profil       | Toute modification qui **retire ou ajoute** quelque chose à des clients les liste avant d'enregistrer. Ajouter est le sens dangereux : il est confirmé comme retirer.                                                                                                                                                                                        |
| **New profile**             | Copie `default`, puis on retire. Deux points de départ : **Dev** (tout sauf mail, agenda et messageries ; About you gardé) et **Work** (choix des comptes).                                                                                                                                                                                                  |
| **Connect a client**        | Étape 1 inchangée (Claude ou ChatGPT · un outil avec une clé · un bot ou un agent programmé). Ensuite une phrase : « Will use **Captain** · **Asks first**. Change ». Le parcours bot garde : nom, dossier de travail. Aucune question de profil tant qu'il n'y en a qu'un.                                                                                  |
| **Page de connexion OAuth** | « **Claude** will use your **Captain** profile. It can read your brain and take notes. Change » puis « Allow ». « Change » ouvre le choix du profil et de la limite.                                                                                                                                                                                         |
| Un client (ligne ouverte)   | Profil (« Move to another profile », avec gains et pertes), confiance, « Limit this client », et pour Asks first : outils permis, budgets, dossier de travail, durée des aperçus. Clé principale : message de l'invariant 4.                                                                                                                                 |
| **Overview**                | La carte « Your assistants » prend le nom du profil : « Captain », ses clients, ce qu'il attend de toi. Une carte par profil qui a un client actif.                                                                                                                                                                                                          |
| **Activity, Inbox**         | Chaque ligne nomme le profil et le client : « Captain · Railway bot proposed a fact ».                                                                                                                                                                                                                                                                       |

### 5.3 Le nom de l'assistant

- **Nouvelle installation** : une étape « Name your assistant » (préremplie « Captain », rôle « chief of staff »). `kebab_setup` pose la même question et ne peut écrire le nom que s'il n'a jamais été choisi, depuis un client Acts directly.
- **Instance existante** : une carte unique dans l'Overview après la mise à jour : « Your AI clients now share a profile. Name it. » avec les deux champs. Si un client autonome est détecté sur la clé principale, la carte ajoute : « Your bot shares your main key. Give it its own key. » Tant que la carte n'est pas validée : nom « Assistant », pas de rôle, donc aucune ligne de rôle servie et aucun changement de comportement.
- **Ligne de rôle** servie au client : `You work as <displayName>'s <role>. <displayName> calls this role "<name>".` Elle ne dit jamais « You are Captain » : ChatGPT ne doit pas se présenter sous ce nom.

### 5.4 D'un client à l'autre

Depuis Claude Desktop, « où en est le bot ? » doit avoir une réponse. `kebab_status` gagne une section par autre client du même profil : dernier appel, validations et propositions en attente (titres), cinq dernières actions. Les données viennent de l'audit et de l'Inbox, pas des notes du bot. Les notes écrites par un client Asks first restent encadrées comme contenu non fiable quand un autre client les lit, **quel que soit leur dossier** (le marqueur `agent:` fait foi, pas le chemin `Agents/`).

## 6. Exigences

### PR A — Les mots (taille S, publiable seule)

| ID     | P.  | Exigence                                                                                                                                 | Critères d'acceptation                                              |
| ------ | --- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| PRF-A1 | M   | Libellés du §2.3 partout, textes lus par les modèles compris (« Unattended assistant » : 22 fichiers `src`, 15 `app`, 13 tests, 9 docs). | Recherche des anciens libellés vide ; tests de libellés mis à jour. |
| PRF-A2 | M   | « Profile » → **About you** dans la navigation, les textes et les docs ; URL conservée.                                                  | Tests de navigation.                                                |
| PRF-A3 | M   | Sous-titres du §2.3 affichés là où un niveau se choisit.                                                                                 | Test qui vérifie les deux réserves (envois ; outils listés).        |

### PR B — Le socle (taille L, sans effet visible)

| ID      | P.  | Exigence                                                                                                                                                                                                | Critères d'acceptation                                                                                   |
| ------- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| PRF-B1  | M   | Store des profils (§2.2) : validation, 20 au plus, `default` synthétisé et non modifiable hors nom, rôle et documents ; tombstones.                                                                     | Tests store ; contrat `kv-allowlist`.                                                                    |
| PRF-B2  | M   | `profileId` sur l'entrée d'appareil, préservé par les cinq écrivains et la rotation.                                                                                                                    | Un test par écrivain.                                                                                    |
| PRF-B3  | M   | Résolution unique du §3 aux quatre points d'entrée ; `isSkillVisible` adapté. Rien ne pose encore `profileId`.                                                                                          | Un test par ligne du tableau §3 ; `tests/regression/*` verts sans modification.                          |
| PRF-B4  | M   | Invariant 5 dans `resolveTokenStanding` : profil inconnu ou mal formé ⇒ 401 sur toutes les routes à jeton MCP.                                                                                          | Tests transport, bundle, projections.                                                                    |
| PRF-B5  | M   | Invariant 3 : `browserSessionStep` sur toute écriture de profil, de rattachement, de confiance et d'exception. Invariant 4 : clé qui ouvre le dashboard ⇒ `default`.                                    | Jeton admin en en-tête sur `set-access`, `set-vault-zones`, `set-profile` ⇒ 403 ; test de l'invariant 4. |
| PRF-B6  | M   | Comptes permis : contrôle sur l'identifiant résolu dans `resolveConnectorAccount` et dans le résolveur Unipile ; pas de repli sur un compte non permis ; l'aperçu d'un envoi fixe et affiche le compte. | Tests Google, Slack, Notion, Unipile ; test de l'aperçu.                                                 |
| PRF-B7  | M   | Invariant 7 : `brainprofile:` dans `AUTHZ_KEY_PREFIXES` ; l'import complet n'écrase ni ne recrée un profil.                                                                                             | Tests d'import (fusion, remplacement, identifiant supprimé).                                             |
| PRF-B8  | M   | `device.profile` retiré de `kebab_config`.                                                                                                                                                              | Refusé aux quatre niveaux.                                                                               |
| PRF-B9  | M   | Durcissements du §4.6.                                                                                                                                                                                  | Quatre niveaux × (About you, document d'un profil) ; document manquant.                                  |
| PRF-B10 | M   | Miroir (invariant 6) : toute écriture d'un profil ou d'un rattachement met à jour les champs historiques des clients concernés.                                                                         | Test : résolution par profil = résolution par champs historiques, hors comptes.                          |

### PR C — Interface et migration (taille L)

| ID     | P.  | Exigence                                                                                                                                      | Critères d'acceptation                                                      |
| ------ | --- | --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| PRF-C1 | M   | Migration du §4.1 et §4.2.                                                                                                                    | Test du §4.4, les 19 cas.                                                   |
| PRF-C2 | M   | Routes admin des profils et action `set-profile-id` (pipeline ou `withAdminAuth`, session navigateur pour écrire) ; sort des actions du §4.3. | Tests de routes ; contrats `pipeline-coverage`, `route-rehydrate-coverage`. |
| PRF-C3 | M   | **AI clients** par carte de profil, clé partagée, « Custom settings » (§5.2).                                                                 | Tests UI ; 0 violation axe ; pas de défilement horizontal à 390 px.         |
| PRF-C4 | M   | Écran d'un profil, aperçu compris ; confirmation dans les deux sens.                                                                          | Tests UI ; l'aperçu égale la sortie réelle pour un client du profil.        |
| PRF-C5 | M   | **Connect a client** : une phrase et « Change » ; le préréglage bot ajoute ses règles au profil en `asks-first`.                              | Tests UI des trois chemins ; test du préréglage.                            |
| PRF-C6 | M   | Page de connexion OAuth du §5.2 ; `profileId` absent ou inconnu ⇒ 400 ; défaut Notes only inchangé.                                           | Tests de la page et de la route.                                            |
| PRF-C7 | M   | Supprimer un profil utilisé : refusé, l'écran propose de déplacer ses clients. Supprimer un document utilisé : refusé.                        | Tests.                                                                      |
| PRF-C8 | S   | « New profile » avec les points de départ Dev et Work.                                                                                        | Test UI.                                                                    |
| PRF-C9 | M   | Retrait du sous-onglet « Other profiles » ; documents orphelins sous About you.                                                               | Test UI.                                                                    |

### PR D — Nom, rôle, continuité, docs (taille M)

| ID     | P.  | Exigence                                                                                                                                                                                                                              | Critères d'acceptation                                                                        |
| ------ | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| PRF-D1 | M   | Nom de l'assistant : étape d'installation, `kebab_setup` (texte « hats » retiré), carte après mise à jour (§5.3).                                                                                                                     | Tests du parcours ; `wizard-steps` et `welcome.spec` mis à jour.                              |
| PRF-D2 | M   | Ligne de rôle dans `initialize.instructions` et les projections (`CLAUDE.md`, `AGENTS.md`, `SOUL.md`), seulement si `role` est renseigné.                                                                                             | Tests par format ; sans rôle, sorties identiques à aujourd'hui.                               |
| PRF-D3 | M   | Overview par profil ; Activity et Inbox nomment profil et client.                                                                                                                                                                     | Tests UI.                                                                                     |
| PRF-D4 | S   | Carte « Let it act directly? » au premier refus (§2.3).                                                                                                                                                                               | Tests : une carte par client, limite hebdomadaire, jamais en `assist`.                        |
| PRF-D5 | S   | `kebab_status` : section des autres clients du profil ; encadrement par le marqueur `agent:` (§5.4).                                                                                                                                  | Un test par outil de lecture du vault ; test de `kebab_status`.                               |
| PRF-D6 | M   | Docs : README, `docs/CLIENTS.md`, `docs/SECURITY.md` (invariants du §2.4, limites du §2.5), `docs/CHIEF-OF-STAFF.md`, `docs/API.md`, `docs/ARCHITECTURE.md`, `content/docs/*`, README du kit, note de version (retour arrière, §4.5). | `test:doc-counts` vert ; chaque invariant du §2.4 cité dans `SECURITY.md` renvoie à son test. |

## 7. Ordre

1. **PR A** quand on veut : elle ne dépend de rien et règle déjà la question « Unattended assistant, c'est quoi ? ».
2. **PR B**, **C**, **D** dans cet ordre, après le lot Mémoire. Avant, si un deuxième profil devient un besoin concret (Dev pour Cursor, Work pour Cadens).
3. Chaque PR est publiable seule : après B, rien ne change à l'écran ; après C, tout fonctionne avec le nom « Assistant ».

## 8. Hors périmètre de la v1

| Sujet                                                       | Pourquoi plus tard                                                                   |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Choisir les skills d'un profil ; skills propres à un profil | Aucun besoin concret ; deux endroits pour régler la visibilité d'une skill           |
| Limiter les dossiers de mémoire d'un profil                 | Peu d'usage du vault par les clients aujourd'hui ; le champ existe pour la migration |
| Interrupteur « Include About you »                          | Ce n'est pas du secret (§2.5) ; Dev garde About you                                  |
| `my_context_update` vers les instructions du profil         | Change l'écriture par défaut de tous les clients                                     |
| Dossier de travail partagé par les clients d'un profil      | Donne des droits et relie agent autonome et clients surveillés                       |
| Proposer « Dev » à la première connexion d'un outil de code | Interrompt le parcours ; « New profile » suffit                                      |
| Changer de profil en cours de conversation, ou par l'URL    | Contredit l'invariant 3                                                              |
| Changer le profil par défaut                                | `default` est fixe                                                                   |

## 9. Risques

| Risque                                                        | Parade                                                                                      |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| La migration élargit un droit                                 | Test d'égalité des 19 cas ; miroir ; entrées non représentables laissées telles quelles     |
| Un client se réattribue un profil plus large                  | Invariants 3 et 4, testés avec un jeton admin en en-tête                                    |
| Élargir un profil partagé expose un compte à un client oublié | Confirmation qui liste les clients, dans les deux sens                                      |
| Les règles du bot arrivent dans Claude Desktop                | Documents `asks-first`                                                                      |
| ChatGPT se présente comme « Captain »                         | Formulation de la ligne de rôle (§5.3)                                                      |
| Deux sens du mot « profile » dans le code                     | Le store existant reste « documents de contexte » ; le nouveau s'appelle `BrainProfile`     |
| Un concept de plus                                            | Pas d'onglet, une carte, zéro question à la connexion                                       |
| Retour arrière                                                | Miroir ; limite des comptes écrite dans la note de version (§4.5)                           |
| L'API admin par jeton est utilisée par des scripts            | `docs/API.md` et la note de version listent les actions qui exigent désormais le navigateur |

## 10. Décisions à valider par le propriétaire

1. **Captain a toujours tout** ; seuls les autres profils retirent des choses. (Recommandé.)
2. **Pas d'onglet Profiles** : les profils se voient dans AI clients, une carte par profil. (Recommandé.)
3. **Aucune question à la connexion** : une phrase et « Change ». (Recommandé.)
4. **La clé principale ne se limite pas** : pour limiter un client, on lui donne sa clé. (Imposé par la sécurité.)
5. **Un durcissement** : un client Notes only ne réécrit plus directement les instructions d'un profil ; il propose. (Recommandé.)
6. **Nom proposé à la mise à jour** : « Captain », rôle « chief of staff ». (À confirmer.)
7. **Ordre** : PR A maintenant ou avec le reste ; B à D après le lot Mémoire. (À confirmer.)

## 11. Mesures de succès

- Connecter un client : moins d'une minute, zéro question obligatoire.
- Le propriétaire explique le modèle en une phrase après deux minutes sur AI clients.
- Tout client autonome a sa propre clé en Asks first ; sinon l'Overview le signale.
- Après migration : zéro différence de droits effectifs (test des 19 cas) ; une seule carte proposée au propriétaire, aucune action obligatoire.
