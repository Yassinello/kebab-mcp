# Cahier des charges — Profiles

> Statut : **v1, en relecture** (29/11/2026). Base : `main` @ `9d43b5b` (v0.1.22).
> Vision : [`profiles-brief.md`](./profiles-brief.md). Remplace `espaces-cdc.md`.
> Vocabulaire produit en anglais : **About you**, **Profile**, **AI client** (une connexion), **Workspace** (réservé à l'équipe, plus tard).
> Contrainte dure : aucune régression pour une instance existante ; aucun droit élargi par la migration.

## 0. En bref

1. **Un profil dit à une IA qui elle est pour toi et ce qu'elle a sous la main** : un nom et un rôle (« Captain, chief of staff »), du contexte en plus de About you, une sélection de skills, de connecteurs et de comptes, des dossiers de mémoire lisibles, un dossier de travail.
2. **Un client IA se connecte toujours « as » un profil.** Par défaut, le profil de ton assistant. C'est visible dès le premier jour, discrètement : chaque client affiche « as Captain ».
3. **Ce qu'un client peut faire sans te demander se règle sur la connexion, pas sur le profil.** Deux choix mis en avant : **Acts directly** et **Asks first**.
4. **Le lien entre une connexion et son profil n'est modifiable que par toi**, depuis le dashboard ou la page de connexion OAuth. Un client ne change pas de profil tout seul. Les restrictions d'un profil sont donc réelles.
5. **Rien de nouveau dans la mécanique de sécurité.** Les niveaux d'accès, effets, zones, budgets et l'audit du lot A restent tels quels ; ce lot les range.
6. **La migration replie les réglages actuels sans rien changer aux droits effectifs**, clé par clé, outil par outil.

## 1. Ce qui a changé depuis le brief

| Sujet                             | Brief                         | Ce CDC                                             | Pourquoi                                                                                                                                        |
| --------------------------------- | ----------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Noms de l'autonomie               | « With you » / « On its own » | **Acts directly** / **Asks first**                 | Les premiers décrivent une situation ambiguë (sur Telegram, tu parles à Captain : est-il « avec toi » ?). Les seconds décrivent ce qui se passe |
| Visibilité des profils            | Cachés jusqu'au deuxième      | **Visibles dès le premier**, discrètement          | Il faut voir « Claude est connecté as Captain » pour comprendre qu'un autre client peut l'être autrement                                        |
| Choix du profil par l'URL         | Plus tard                     | **Écarté**                                         | Si un client peut choisir son profil, les restrictions d'un profil ne valent rien                                                               |
| Dossier de travail                | Sur la connexion              | **Sur le profil**                                  | Le journal et l'état de Captain sont partagés par tous les clients qui parlent as Captain                                                       |
| Masquer des sections de About you | Plus tard                     | Remplacé par un interrupteur **Include About you** | Plus simple, et nécessaire pour migrer sans changer le comportement (§4)                                                                        |

## 2. Modèle

### 2.1 Les trois objets

```
You (un seul)
 ├─ About you        ton contexte et tes préférences (l'actuelle page Profile)
 ├─ Skills           une bibliothèque
 ├─ Connectors       services et comptes
 └─ Memory           notes et faits

Profile (1 à 10, dont un par défaut)
 ├─ name, role       « Captain » · « Yassine's chief of staff »
 ├─ context          instructions et règles propres à ce rôle
 ├─ includeAboutYou  oui par défaut
 ├─ skills           toutes, ou une sélection ; + skills propres à ce profil
 ├─ connectors       tous, ou une sélection ; compte par défaut et comptes permis
 ├─ memoryRead       tout, ou des dossiers
 └─ workFolder       où ce rôle tient ses notes de travail (ex. Captain/)

AI client (une connexion : la clé principale, une clé dédiée, une connexion OAuth)
 ├─ profile          as Captain
 ├─ trust            Acts directly · Asks first · (Read and take notes · Read only)
 ├─ en Asks first    outils permis sans demander, budgets, durée des aperçus
 └─ accès            renommer, suspendre, expirer, faire tourner, révoquer
```

### 2.2 Le profil, en données

```ts
interface BrainProfile {
  id: string; // slug stable, a-z0-9-, ≤ 40 ; "default" pour le profil par défaut
  name: string; // affiché partout : "Captain"
  role?: string; // une ligne, ≤ 200 caractères
  contextDocs: string[]; // documents de contexte servis après About you, dans l'ordre (≤ 4)
  includeAboutYou: boolean;
  skills: "all" | { ids: string[]; tags: string[] };
  connectors: "all" | string[];
  accounts: Record<string, { default?: string; allowed?: string[] }>;
  memoryRead: "all" | string[]; // dossiers, avec barre finale
  workFolder: string; // jamais Memory/ ni le chemin du profil en mode vault
  createdAt: string;
  updatedAt: string;
}
```

- Clé KV : `brainprofile:<id>`, espace racine. Profil par défaut : réglage d'instance `defaultProfileId`.
- **Les documents de contexte sont les « profils nommés » d'aujourd'hui** (`src/core/profiles.ts`, clés `context:profile:<name>`, avec leur historique). Ils ne sont pas renommés dans le code ; dans l'interface, ils deviennent le champ _Context_ d'un profil. « About you » est le document `default`.
- Une skill gagne un champ facultatif `onlyProfiles: string[]` : absente d'un profil qui prend « toutes » s'il n'est pas dans la liste.

### 2.3 La confiance, en mots

| Libellé                 | Niveau technique | Ce que le client peut faire                                                                                                                                               |
| ----------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Read only**           | `read`           | Lire                                                                                                                                                                      |
| **Read and take notes** | `memory`         | Lire ; écrire le profil, les notes et les faits                                                                                                                           |
| **Asks first**          | `assist`         | Lire ; écrire dans le dossier de travail de son profil ; **proposer** tout changement du cerveau ; **demander ta validation** pour tout ce qui sort ; rien d'irréversible |
| **Acts directly**       | `full`           | Tout ; les messages sortants passent toujours par ton lien de validation                                                                                                  |

Les niveaux, leurs règles et leurs défauts ne changent pas (CDC personal brain §7.2). Seuls les libellés changent : « Everything » devient « Acts directly », « Unattended assistant » devient « Asks first ».

**Quand choisir Asks first :** dès qu'un client agit sans que tu voies ses appels d'outils avant qu'ils s'exécutent. Un bot Telegram, un agent programmé, un script. Tu peux être en train de lui parler : ce qui compte, c'est que personne ne regarde ce qu'il lit et déclenche.

### 2.4 Invariants

1. Un profil **restreint** ce que You contient ; il n'accorde rien de plus.
2. Le niveau de confiance vit sur la connexion et lui seul décide de ce qui s'exécute sans validation.
3. Le profil d'une connexion ne change que par une action du propriétaire en session navigateur admin. Aucun outil MCP, aucun paramètre de requête, aucune proposition d'un client `assist` ne le change.
4. Une connexion dont le profil a disparu est **refusée** (401), jamais servie avec le profil par défaut.
5. Une bibliothèque de skills, une mémoire, un About you.
6. Le profil par défaut ne se supprime pas.

## 3. Résolution d'une requête

Dans `src/core/token-scope.ts` et `src/core/tool-gate-context.ts`, une seule fonction calcule les réglages effectifs d'un appelant :

| Réglage effectif                     | Source                                                                                                             |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Contexte servi par `my_context`      | About you si `includeAboutYou`, puis l'en-tête de rôle si `role` est renseigné, puis `contextDocs`                 |
| Skills visibles                      | `profile.skills`, moins les skills réservées à d'autres profils                                                    |
| Connecteurs                          | `profile.connectors`                                                                                               |
| Compte d'un connecteur multi-comptes | l'argument `account` s'il est dans `allowed` ; sinon `profile.accounts[c].default` ; sinon le défaut de l'instance |
| Lecture de la mémoire                | `profile.memoryRead`                                                                                               |
| Écriture de la mémoire               | selon le niveau ; en `assist`, seulement `profile.workFolder`                                                      |
| Outils                               | porte du lot A avec le niveau de la connexion ; en `assist`, la liste de la connexion ∩ les connecteurs du profil  |
| Budgets, durée des aperçus           | la connexion                                                                                                       |

Compatibilité : une connexion **sans** `profileId` garde exactement la résolution actuelle, champ par champ. Entre l'espace racine et un tenant, le plus restrictif gagne, comme aujourd'hui.

`my_context` : si le profil n'a ni rôle ni document de contexte, la sortie est identique à l'octet près à celle d'aujourd'hui.

## 4. Migration

Idempotente, au premier démarrage de la version, journalisée, sans suppression.

1. Créer le profil `default`. Son nom : le réglage d'instance s'il existe ; sinon le libellé de l'unique appareil `assist` s'il y en a exactement un ; sinon « Assistant ». `includeAboutYou: true`, tout le reste à « all », `workFolder` : le premier dossier d'écriture de cet appareil `assist`, sinon `Agents/assistant/`.
2. Pour chaque appareil, calculer l'empreinte de ses réglages de pertinence : documents de contexte servis, tags de skills, connecteurs, dossiers de lecture.
   - Empreinte vide → profil `default`.
   - Sinon → un profil créé pour cette empreinte, nommé d'après le libellé du premier appareil qui la porte. Les appareils de même empreinte le partagent.
   - `includeAboutYou` vaut vrai seulement si l'appareil servait déjà le document `default`. Aujourd'hui, un appareil lié à un seul profil nommé ne reçoit **pas** le profil par défaut : ce comportement est conservé.
3. Les réglages de confiance restent sur l'appareil : niveau, liste d'outils, budgets, durée des aperçus, suspension, expiration.
4. Un dossier d'écriture d'appareil différent du `workFolder` de son profil reste sur l'appareil comme exception (visible sous « Advanced »).
5. Les champs historiques ne sont pas effacés : revenir à la version précédente rétablit le comportement d'avant.

**Test de migration** : sur un KV d'exemple couvrant 8 cas (aucune restriction ; `assist` avec zone ; OAuth `read` ; deux appareils identiques ; un seul profil nommé lié ; profils composés ; appareil corrompu ; jeton géré), pour chaque clé et chaque outil du registre, la décision de la porte, le contexte servi, les skills listées et les dossiers lisibles sont identiques avant et après. Deux exécutions donnent le même état.

## 5. Interface

### 5.1 Navigation

```
Overview
Inbox
YOUR BRAIN     About you · Skills · Memory
CONNECTIONS    Connectors · Profiles · AI clients
Activity
Settings
```

« Profile » devient **About you** (URL `?tab=profile` conservée). **Profiles** est présent dès l'installation, avec un seul profil.

### 5.2 Écrans

| Écran                       | Contenu                                                                                                                                                                                                                                         |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Profiles**                | Une carte par profil : nom, rôle, « Used by Claude (web), ChatGPT, Captain bot », résumé en une ligne (« All skills · 4 connectors · reads everything »). Bouton « New profile ».                                                               |
| **Un profil**               | Cinq blocs, chacun avec un résumé en une phrase et « Everything » par défaut : Identity (name, role, context, Include About you) · Skills · Connectors and accounts · Memory (reads, work folder) · Used by (les clients, avec leur confiance). |
| **AI clients**              | Chaque ligne : client détecté, **as Captain**, confiance (Acts directly / Asks first), dernier appel. Changer de profil ou de confiance passe par une confirmation qui liste ce que le client gagne ou perd.                                    |
| **Connect a client**        | 1. Quel client (Claude ou ChatGPT · un outil avec une clé · un bot ou un agent programmé). 2. As which profile (présélectionné). 3. Confiance (présélectionnée : Asks first pour un bot, sinon le défaut actuel).                               |
| **Page de connexion OAuth** | Choix du profil (présélectionné) et de la confiance. Le défaut actuel (« Read and take notes ») ne change pas.                                                                                                                                  |
| **Overview**                | « Your assistants » : une carte par profil, avec les clients où il vit et ce qu'il attend de toi.                                                                                                                                               |
| **Activity, Inbox**         | Chaque ligne nomme le profil et le client : « Captain (Railway bot) proposed a fact ». Une proposition dit si elle touche About you ou le contexte d'un profil.                                                                                 |
| **Installation**            | Une étape « Name your assistant » (défaut « Chief of staff »). `kebab_setup` pose la même question.                                                                                                                                             |

## 6. Exigences

### PR 1 — Modèle, résolution, migration (taille M)

| ID     | P.  | Exigence                                                                                                                                                                                                                                                      | Critères d'acceptation                                                                                                                      |
| ------ | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| PRF-01 | M   | Store des profils (`src/core/brain-profiles.ts`) : CRUD, validation, 10 au plus, profil par défaut non supprimable, `workFolder` jamais sous `Memory/` ni sur le chemin du profil en mode vault. Exclu de l'export des secrets, inclus dans l'export complet. | Tests store ; contrat `kv-allowlist`.                                                                                                       |
| PRF-02 | M   | Champ `profileId` sur l'entrée d'appareil, préservé par tous les écrivains (`copyAgentFields`). La clé principale porte un `profileId` dans un réglage d'instance.                                                                                            | Test de préservation par écrivain.                                                                                                          |
| PRF-03 | M   | Résolution du §3, utilisée par le transport, l'exécuteur de Custom Tools, le bundle de skills, l'extension Skills, les projections et `my_context`. Connexion sans `profileId` : résolution actuelle inchangée.                                               | Un test par ligne du tableau §3. `tests/regression/*` verts sans modification. `my_context` identique à l'octet près sans rôle ni contexte. |
| PRF-04 | M   | Invariant 4 : profil introuvable ⇒ 401, sur toutes les routes qui acceptent un jeton MCP.                                                                                                                                                                     | Tests transport, bundle, projections.                                                                                                       |
| PRF-05 | M   | Comptes par profil : défaut et liste permise, appliqués dans `resolveConnectorAccount`. Un compte hors liste est refusé avec un message qui nomme les comptes permis.                                                                                         | Tests Google, Slack, Notion.                                                                                                                |
| PRF-06 | M   | `onlyProfiles` sur une skill ; filtre appliqué à tous les canaux (outils, prompts, ressources, extension, bundle).                                                                                                                                            | Tests par canal.                                                                                                                            |
| PRF-07 | M   | Migration du §4.                                                                                                                                                                                                                                              | Test de migration du §4.                                                                                                                    |
| PRF-08 | M   | `my_context_update` vise le contexte du profil de l'appelant par défaut, ou About you avec `target: "about"`. En `assist`, proposition dans les deux cas, et l'Inbox dit laquelle.                                                                            | Tests des quatre niveaux × deux cibles.                                                                                                     |

### PR 2 — Interface (taille M)

| ID     | P.  | Exigence                                                                                                                                                                                          | Critères d'acceptation                                              |
| ------ | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| PRF-10 | M   | Routes admin des profils ; les écritures exigent la session navigateur admin.                                                                                                                     | Tests ; jeton MCP refusé.                                           |
| PRF-11 | M   | Écrans **Profiles** et **un profil** (§5.2).                                                                                                                                                      | Tests UI ; 0 violation axe ; pas de défilement horizontal à 390 px. |
| PRF-12 | M   | **AI clients** : « as <profile> », confiance en mots, confirmation au changement. Les réglages de pertinence par appareil disparaissent de cette page ; les exceptions restent sous « Advanced ». | Tests UI.                                                           |
| PRF-13 | M   | **Connect a client** en trois questions (§5.2) ; le parcours bot crée une clé gérée en Asks first.                                                                                                | Tests UI des trois chemins.                                         |
| PRF-14 | M   | Page de connexion OAuth : profil et confiance ; défauts inchangés.                                                                                                                                | Tests de la page et de la route.                                    |
| PRF-15 | M   | Renommer « Profile » en **About you** partout (navigation, textes, docs), URL conservée. Libellés de confiance du §2.3 partout, via le glossaire.                                                 | Tests de navigation ; recherche de l'ancien libellé vide.           |
| PRF-16 | M   | Supprimer un profil utilisé est refusé ; l'écran propose de déplacer ses clients.                                                                                                                 | Test.                                                               |

### PR 3 — Assistant par défaut, activité, docs (taille S)

| ID     | P.  | Exigence                                                                                                                                | Critères d'acceptation              |
| ------ | --- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| PRF-20 | M   | Étape « Name your assistant » à l'installation et dans `kebab_setup` ; renommable depuis Profiles.                                      | Tests du parcours.                  |
| PRF-21 | M   | L'en-tête de rôle dans `my_context` et dans les projections (`CLAUDE.md`, `AGENTS.md`, `SOUL.md`).                                      | Tests par format.                   |
| PRF-22 | M   | Overview « Your assistants » par profil ; Activity et Inbox nomment profil et client.                                                   | Tests UI.                           |
| PRF-23 | M   | Docs : README, `docs/CLIENTS.md`, `docs/SECURITY.md` (invariants du §2.4), `docs/CHIEF-OF-STAFF.md`, `docs/API.md`.                     | Relecture ; `test:doc-counts` vert. |
| PRF-24 | S   | Proposer le profil « Dev » (sans About you, skills de code, sans messageries) quand on connecte un outil de code pour la première fois. | Test UI.                            |

## 7. Risques

| Risque                                                                     | Parade                                                                                                                           |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| La migration élargit un droit                                              | Test d'égalité clé par clé et outil par outil ; champs historiques conservés                                                     |
| Deux sens du mot « profile » dans le code                                  | Le store existant garde son nom et devient « documents de contexte » dans les commentaires ; le nouveau s'appelle `BrainProfile` |
| Resserrer un profil partagé surprend ses clients                           | L'écran liste les clients concernés avant d'enregistrer                                                                          |
| Un concept de plus                                                         | Un seul profil au départ, tout à « Everything » ; les clients affichent seulement « as Captain »                                 |
| Le rôle ajouté à `my_context` change le comportement des clients existants | Aucun rôle tant que le propriétaire n'en saisit pas un                                                                           |

## 8. Questions ouvertes

1. **Profile ou Assistant ?** Le profil par défaut étant « ton assistant », l'objet pourrait s'appeler Assistant. « Profile » est retenu pour l'instant (mot du propriétaire, plus neutre pour « Dev »).
2. Place de **Profiles** dans la navigation : groupe « Connections » (retenu) ou « Your brain » ?
3. Faut-il qu'un client `Acts directly` puisse changer de profil en cours de conversation ? Écarté en v1.

## 9. Mesures de succès

- Connecter un client : moins d'une minute, zéro réglage obligatoire.
- Le propriétaire explique le modèle en une phrase après deux minutes sur l'écran Profiles.
- Aucune connexion qui tourne seule en Acts directly sans alerte.
- Après migration : zéro différence de droits effectifs (test), zéro action demandée au propriétaire.
