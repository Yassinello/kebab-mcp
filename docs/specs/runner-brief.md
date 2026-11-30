# Brief — Doggybrain Runner : ton assistant, allumé même quand tu dors

> Statut : **brief de vision**, décisions prises le 30/11/2026 ([ADR 0007](../adr/0007-runner-native-connectors-cloud.md)). Aligné sur **Profiles v3** (`main` @ v0.1.24, [`profiles-cdc.md`](./profiles-cdc.md)). Remplace, une fois livré, le kit `docs/examples/chief-of-staff/`.
> Le CDC détaillé (exigences, tests) sera écrit après le prototype du lot R0.

## 0. En bref

1. **Captain est ton assistant, et il vit déjà partout** : Claude, ChatGPT, Cursor utilisent le profil Captain, le profil par défaut de Profiles v3.
2. **Le Runner est optionnel.** Il ajoute deux choses : joindre Captain sur Telegram, et le faire travailler à heure fixe (brief de 9h, revue du lundi).
3. **Une image, aucun repo chez l'utilisateur.** Le Runner tourne dans la même image que Kebab (un service Railway, un volume), ou seul à côté d'une instance Vercel.
4. **Tout se règle dans le cockpit** : connecter Claude, appairer Telegram, choisir les rituels. Pas de terminal, pas de tmux.
5. **Par défaut, le Runner utilise les connecteurs claude.ai de l'utilisateur** (Gmail, Agenda…). Il prépare des brouillons ; il n'envoie, ne supprime et ne publie rien. Il n'atteint Kebab que par sa propre clé, rattachée à un profil Asks first.

## 1. Pour qui, et les deux paliers

Le public visé : un bricoleur qui a un abonnement Claude, souvent ChatGPT aussi, mais ni GitHub ni Vercel.

```
 PALIER 1 · le brain                       Vercel (gratuit) ou Railway
   Captain dans Claude, ChatGPT, Cursor…   ← le pitch « assistant » est déjà là

 PALIER 2 · + le Runner (optionnel)        Telegram et rituels
   ┌─ instance sur Railway (image unique) ──► un interrupteur dans le cockpit
   └─ instance sur Vercel ─────────────────► bouton « Déployer le Runner » :
                                             un service Railway qui pointe vers ton Vercel
```

## 2. Où se place le Runner dans le modèle Profiles

Dans Profiles v3, le profil porte tout (instructions, apps, comptes, une permission par outil) et chaque client en choisit un. Un même rôle utilisé sous surveillance et seul demande donc **deux profils qui partagent les mêmes instructions** :

```
          INSTRUCTIONS DE CAPTAIN (un document, édité une fois dans le cockpit)
        rôle · règles personnelles · heures calmes · adresses · clients
                     │                                        │
        PROFIL « Captain »                       PROFIL « Captain · Telegram »
        Acts directly                            Asks first
        (ou Custom : quelques outils             dossier de travail Captain/
         en Needs approval)                      budgets quotidiens
                     │                                        │
   Claude Desktop · ChatGPT · Claude mobile           Doggybrain Runner (Telegram, rituels)
```

- Le Runner est **un client de plus**, avec une clé gérée, rattachée au profil « Captain · Telegram ». Le parcours « Connect a client → bot » de v0.1.24 crée déjà ce profil, sa clé et son dossier de travail.
- Son `CLAUDE.md` est la **projection de son profil** (ligne de rôle et instructions, profiles-cdc §3), suivie des règles du Runner. Les règles personnelles vivent dans le document d'instructions partagé, édité dans le cockpit. L'image ne contient rien de personnel.
- Le journal et l'état de Captain sont dans `Captain/`, inscriptible par le profil Telegram et lisible par tous les clients. Les notes qu'il y écrit restent encadrées comme contenu d'agent quand un autre client les lit.
- Ce que le Runner fait par Kebab passe par les permissions de son profil : Needs approval dans l'Inbox, Blocked, comptes permis. Ce qu'il fait par les connecteurs natifs claude.ai n'y passe pas (§6).

## 3. Architecture

```
 ┌─────────── 1 service Railway (image kebab-house, Runner activé) ────────────┐
 │                                                                             │
 │   ┌─────────────────────┐   MCP en local     ┌───────────────────────────┐  │
 │   │   Kebab House       │ ◄────────────────  │  Doggybrain Runner        │  │
 │   │   brain + cockpit   │   clé Asks first   │  Claude Code --channels   │  │
 │   │   (URL publique)    │                    │  Telegram · cron rituels  │  │
 │   └─────────┬───────────┘ ──── pilote ─────► │  superviseur              │  │
 │             │            (session admin)     └─────────────┬─────────────┘  │
 │   ┌─────────▼──────────────────────────────────────────────▼─────────────┐  │
 │   │ volume /data : base Kebab (fichier) · login Claude · appairage bot   │  │
 │   └──────────────────────────────────────────────────────────────────────┘  │
 └─────────────────────────────────────────────────────────────────────────────┘
   Connecteurs claude.ai (Gmail, Agenda, Drive…) : appelés par le Runner, via le compte Claude
   Mise à jour : un nouveau tag d'image. Pas de git merge upstream
```

- **Image unique** : Kebab utilise sa base sur fichier (mode Docker une réplique, `docs/HOSTING.md`), donc sans Upstash. La base de l'image passe d'Alpine à Debian slim, car Claude Code, Bun et Chromium y sont plus simples.
- **Runner seul** : la même image, avec Kebab désactivé et `KEBAB_MCP_URL` qui pointe vers l'instance Vercel. Dans ce mode, le cockpit ne pilote pas le Runner. Il affiche seulement son état (dernier appel, dernier rituel) et la marche à suivre.

## 4. Le parcours

| #   | Étape                                                                                                                                   | Durée visée |
| --- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| 1   | Bouton « Deploy on Railway » sur le site ; créer un compte Railway                                                                      | 2 min       |
| 2   | Le cockpit s'ouvre ; choisir un mot de passe ; nommer son assistant (étape « Name your assistant » de v0.1.24, « Captain » par exemple) | 1 min       |
| 3   | Claude : Réglages → Connecteurs → URL ; ChatGPT : pareil ; « Set up my Kebab House »                                                    | 3 min       |
| 4   | Cockpit → Captain → Telegram → **Activer**                                                                                              | —           |
| 5   | **Connecter Claude** : le cockpit affiche le lien de connexion, tu valides, tu colles le code                                           | 1 min       |
| 6   | BotFather → `/newbot` sur le téléphone ; coller le jeton dans le cockpit                                                                | 2 min       |
| 7   | Écrire « salut » au bot ; le cockpit affiche la demande d'appairage → **Approuver**                                                     | 1 min       |
| 8   | Choisir les rituels (brief à 9h, revue le lundi) et les heures calmes                                                                   | 1 min       |

L'objectif est de passer d'« une à deux heures en ligne de commande » à **moins de 15 minutes, sans terminal**.

## 5. L'écran Runner du cockpit

| Bloc            | Contenu                                                                                             |
| --------------- | --------------------------------------------------------------------------------------------------- |
| État            | En ligne / sourd / arrêté ; dernier message ; dernier rituel ; version de Claude Code et de l'image |
| Claude          | Connecté ou non, quel compte, abonnement ou clé API ; « Reconnecter »                               |
| Telegram        | Bot, appairage, liste blanche ; « Approuver » une demande en attente                                |
| Rituels         | Skills `chief-of-staff-brief` et `chief-of-staff-review`, heures, modèle (par défaut `sonnet`)      |
| Comportement    | Modèle de la session, heures calmes, add-ons (vocal, navigateur), connecteurs natifs autorisés      |
| Journaux        | Les 200 dernières lignes du superviseur et des rituels, sans aucun secret                           |
| Arrêt d'urgence | Arrêter le Runner ; suspendre sa clé Kebab (déjà existant)                                          |

## 6. Les règles de sûreté fixées dans l'image

1. **Mode `dontAsk`.** Ce qui n'est pas autorisé est refusé, personne n'est sollicité.
2. **Connecteurs natifs : une liste d'autorisations outil par outil, par nom exact**, pour les connecteurs officiels (Gmail, Google Calendar, Google Drive, Notion, Slack…). La lecture et les brouillons sont permis ; envoi, suppression, partage, publication et création d'événement sont refusés. Pas de joker `mcp__claude_ai_*`.
3. **Le connecteur Kebab de claude.ai est toujours refusé.** Le Runner n'atteint Kebab que par `mcp__kebab__*`, avec sa clé Asks first.
4. **Connecteurs personnalisés de l'utilisateur** : refusés tant qu'il ne les autorise pas un par un dans l'écran Runner.
5. **Pas de shell**, sauf le script de transcription des vocaux, limité aux fichiers de l'inbox Telegram, avec une clé qui passe par l'entrée standard (modèle : `scripts/transcribe.sh` de Captain).
6. **Secrets** dans `/run`, jamais sur le volume ni dans la ligne de commande. Lecture interdite de `/proc`, `/run`, des identifiants Claude et du fichier du bot.
7. **Les rituels coupent le plugin Telegram** pendant `claude -p` (`enabledPlugins` à `false`). Sinon le plugin tue l'écoute principale du bot, et l'échec reste en cache 15 minutes.
8. **Navigateur (Playwright) et GitHub** : des add-ons désactivés par défaut.

## 7. Ce qu'on reprend, et d'où

| Élément                                                                                                                 | Source                    |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| `CLAUDE.md` construit depuis la projection ; rituels en skills ; clé Asks first                                         | Kit lot E                 |
| Claude Code épinglé ; onboarding et confiance du dossier pré-acceptés                                                   | Kit lot E                 |
| Superviseur : alerte Telegram si le plugin ne tourne pas, ralentissement en cas de boucle, changement de modèle annoncé | Captain (`supervise.sh`)  |
| Rituels qui coupent le plugin Telegram                                                                                  | Captain (`brief.sh`)      |
| Vocal par Groq Whisper, script gardé                                                                                    | Captain (`transcribe.sh`) |
| Continuité : « En cours » repris au démarrage ; rappels persistés et recréés                                            | Captain (`CLAUDE.md`)     |
| Réponse longue dans un document ou un fichier, puis résumé                                                              | Captain (`CLAUDE.md`)     |
| Fusion des réglages au démarrage, en gardant ce que Claude Code a écrit                                                 | Captain (`start.sh`)      |
| Dépannage : 409 Conflict, cache d'échec du plugin, écrans au démarrage                                                  | Captain (`README.md`)     |

## 8. Lots

| Lot | Contenu                                                                                    | Taille | Porte de sortie                                                   |
| --- | ------------------------------------------------------------------------------------------ | ------ | ----------------------------------------------------------------- |
| R0  | **Prototype** : connexion de Claude Code et appairage Telegram pilotés depuis une page web | S      | Les deux marchent sans terminal ; sinon on revoit le parcours     |
| R1  | Image Runner : reprise du §7, règles du §6, publication GHCR par release-please, mode seul | M      | Construction en CI ; `shellcheck` ; ta prod tourne dessus 5 jours |
| R2  | Image unique Kebab + Runner (Debian), base sur fichier, un volume                          | M      | Template Railway déployé de bout en bout                          |
| R3  | Écran Runner du cockpit (§5), parcours du §4                                               | M      | Un bricoleur fait le parcours en moins de 15 minutes              |
| R4  | Bouton Railway sur le site ; docs ; retrait du kit `docs/examples/chief-of-staff/`         | S      | README et `docs/CHIEF-OF-STAFF.md` à jour                         |

Dépendance : Profiles v3, livré en v0.1.24 (profils, projection par profil, parcours bot, nom de l'assistant). Rien ne bloque R0.

## 9. À vérifier avant de lancer

1. **Connexion de Claude Code sans écran** (R0) : faire tourner le flux de `/login` et en relayer le lien et le code dans une page web. Tout le parcours en dépend.
2. **Format du fichier d'accès du plugin Telegram** (`access.json`) et façon dont il enregistre une demande d'appairage.
3. **Tâches planifiées de Claude** : peuvent-elles exécuter le brief avec le connecteur Kebab, sans serveur ? Si oui, le palier 1 a aussi ses rituels.
4. **Railway** : modes d'inscription (sans GitHub), prix d'un petit service avec volume, templates avec image et volume.
5. **Conditions d'Anthropic** : usage d'un abonnement par son titulaire sur son serveur ; interdiction probable de faire tourner l'abonnement de tiers (impact sur Kebab Cloud).
6. **Channels** est en research preview : vérifier à chaque montée de version de Claude Code (recette T1 à T10).

## 10. Mesures de succès

- Le parcours du §4 en moins de 15 minutes, sans terminal, par quelqu'un qui n'a jamais ouvert Railway.
- Cinq jours de suite : le brief arrive seul, le bot répond après un redéploiement, rien n'est parti sans un « go ».
- Ta propre prod tourne sur l'image publiée, sans repo `captain`.
