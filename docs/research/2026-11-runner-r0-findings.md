# Runner R0 : connecter Claude Code et appairer Telegram sans terminal

> Recherche du 30/11/2026 pour le lot R0 du [brief Runner](../specs/runner-brief.md) (points 1 et 2 du §9) et l'[ADR 0007](../adr/0007-runner-native-connectors-cloud.md). Le prototype qui en découle est dans [`runner/`](../../runner/README.md).
> Méthode : **Claude Code 2.1.332** installé dans le conteneur de travail, lancé avec un `HOME` et un `CLAUDE_CONFIG_DIR` vides et un environnement nettoyé (`env -i`). On a observé la sortie, les fichiers ouverts (`strace`), les codes de sortie et le code embarqué dans le binaire (`strings`), **sans jamais finir une vraie connexion** (pas de compte ici). Le plugin Telegram a été lu dans sa source officielle, `anthropics/claude-plugins-official`, commit `0fbfda5` du 25/11/2026, plugin **v0.0.7**, puis installé et lancé pour de vrai avec un faux jeton. Chaque affirmation porte **(v)** pour vérifié ici, **(src)** pour lu dans le code source ou le binaire, **(s)** pour supposé.

## 0. En bref

1. **La connexion de Claude Code se pilote depuis une page web.** `claude auth login --claudeai` fonctionne **sans terminal**, avec de simples tuyaux : il écrit le lien de connexion sur stdout, attend le code sur stdin, répond `Login successful.` (code 0) ou `Couldn't log in: …` (code 1). Pas besoin de `node-pty`. **(v)**, sauf la branche « succès », lue dans le binaire **(src)**.
2. **`claude setup-token` ne convient pas** : il exige un vrai terminal (interface Ink), et en cas de succès il affiche le jeton d'un an à l'écran, qu'il faudrait capturer. Et un jeton `setup-token` ne donne pas les connecteurs claude.ai, qui sont le défaut du Runner (ADR 0007). **(v)**
3. **Le fichier d'accès du plugin Telegram est connu exactement** : `access.json` (politique, liste blanche, demandes en attente avec code à 6 caractères hexadécimaux, valable 1 h) et un dossier `approved/` que le plugin surveille pour envoyer « Paired! ». Le prototype écrit ce que fait `/telegram:access pair`. **(src)** ; pas encore essayé avec un vrai bot.
4. **La session `--channels` exige un terminal.** `script` (util-linux, déjà dans Debian slim) lui en donne un, sans dépendance. L'installation du plugin se fait sans interaction. **(v)**
5. **Porte R0 : franchissable**, sous réserve du test manuel du propriétaire avec son compte et un vrai bot (voir `runner/README.md`).

## 1. Connexion de Claude Code (brief §9, point 1)

### 1.1 Les commandes

| Commande                                      | Sans terminal (tuyaux)                     | Ce qu'elle produit                                                                                              |
| --------------------------------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `claude auth login` (`--claudeai` par défaut) | **Oui** **(v)**                            | Identifiants dans `$CLAUDE_CONFIG_DIR/.credentials.json` **(src, s)**. Options `--console`, `--sso`, `--email`. |
| `claude auth status --json` (ou `--text`)     | Oui **(v)**                                | JSON ; code 0 si connecté, 1 sinon **(src)**                                                                    |
| `claude auth logout`                          | Oui **(s)**                                | Efface la connexion                                                                                             |
| `claude setup-token`                          | **Non** : rien sur stdout sans TTY **(v)** | Interface Ink ; affiche un jeton d'un an à copier dans `CLAUDE_CODE_OAUTH_TOKEN`                                |
| `/login` dans une session interactive         | Non (session interactive)                  | Même connexion que `auth login`                                                                                 |

### 1.2 Le dialogue de `claude auth login`, mot pour mot (v)

```
stdout  Opening browser to sign in…
stdout  If the browser didn't open, visit:
stdout  https://claude.ai/oauth/authorize?z-05t3gbByjEgsT_yBvGmRqqCE8BitGPDFqlBI-A-Pij0
stdout  Paste code here if prompted >            ← attend une ligne sur stdin
```

- **Format du code** : `<code>#<state>`. Une ligne vide ou sans `#` donne sur stderr `That doesn't look like the full code. Copy all of it, including the # in the middle.` et la question revient, dans le même processus **(v)**.
- **Code refusé** : stderr `Couldn't log in: That code wasn't accepted. It may be incomplete, expired, already used, or from an earlier sign-in attempt. Sign in again to get a new code.`, **code de sortie 1** **(v)**. Il faut relancer la commande pour avoir un nouveau lien.
- **Succès** : stdout `Login successful.`, `hasCompletedOnboarding` passé à `true`, **code de sortie 0** **(src)**, non observé faute de compte.
- **Le lien** est, en 2.1.332, une forme courte et opaque (`/oauth/authorize?<jeton>`), et non la longue URL documentée (`client_id`, `code_challenge`, `state`…). Le prototype accepte les deux, à condition que l'hôte soit `claude.ai`, `claude.com`, `console.anthropic.com` ou `platform.claude.com` et le chemin `/oauth/…`.
- Le binaire ouvre aussi un **écouteur local** pour recevoir la redirection ; sur un serveur distant, le navigateur du propriétaire ne l'atteint pas, d'où le chemin « coller le code » **(src)**. Une variante du message existe : `Paste code here > ` **(src)**, reconnue aussi.
- `BROWSER` pointé vers une commande qui ne fait rien n'empêche pas l'affichage du lien **(v)**.

### 1.3 Les fichiers (v, par `strace`)

- Avec `CLAUDE_CONFIG_DIR=/data/claude` : `.claude.json` et `backups/` y sont écrits à chaque lancement ; les identifiants sont lus dans **`/data/claude/.credentials.json`**. Sans la variable : `~/.claude.json` et `~/.claude/.credentials.json` **(s, documentation)**.
- Le contenu de `.credentials.json` (jetons OAuth d'accès et de rafraîchissement) n'a pas été observé **(s)** : le prototype ne le lit jamais et laisse la CLI le gérer.
- **Piège de l'environnement de test** : dans ce conteneur cloud, `auth status` répond `loggedIn: true` même avec une configuration vide, parce que la CLI lit un jeton propre à l'environnement (`/home/claude/.claude/remote/.oauth_token`). Dans l'image Runner, ce fichier n'existe pas.

### 1.4 `claude auth status --json` (src)

Champs toujours présents : `loggedIn`, `authMethod`, `apiProvider`, `analyticsDisabled`, `projectsDirectory`, `configDirectory`, `loginExpiresAt`. Pour une connexion claude.ai (`authMethod: "claude.ai"`) s'ajoutent **`email`, `orgId`, `orgName`, `subscriptionType`, `planTier`** : de quoi afficher « quel compte, quel abonnement » (brief §5). Avec une clé API : `apiKeySource`.

### 1.5 Variables qui court-circuitent la connexion (src)

`ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN` et `CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR` passent avant la connexion enregistrée. Le superviseur ne les transmet jamais à ses processus.

## 2. Le plugin Telegram (brief §9, point 2)

Source : `external_plugins/telegram/` (`server.ts`, `ACCESS.md`, skills `configure` et `access`), plugin `telegram@claude-plugins-official` v0.0.7. Son serveur MCP tourne sous **Bun**.

### 2.1 Où vit l'état (src, v)

```
<state> = $TELEGRAM_STATE_DIR  sinon  ${CLAUDE_CONFIG_DIR:-~/.claude}/channels/telegram
<state>/.env            TELEGRAM_BOT_TOKEN=<jeton>   (sans guillemets ; mode 600, remis à 600 par le serveur)
<state>/access.json     politique, liste blanche, demandes ; mode 600 ; écrit via .tmp + rename
<state>/approved/<id>   contenu = chatId ; le serveur le lit, envoie « Paired! Say hi to Claude. », l'efface
<state>/bot.pid         pid du serveur ; sert à tuer un ancien poller (409 Conflict)
<state>/inbox/          photos et fichiers reçus
```

Vérifié en vrai : avec `CLAUDE_CONFIG_DIR` sur le volume, le plugin lancé par `--channels` a bien créé `channels/telegram/` et `bot.pid` à cet endroit **(v)**. Une variable `TELEGRAM_BOT_TOKEN` de l'environnement passe avant le fichier `.env` **(src)**. Le jeton n'est lu qu'au démarrage : le changer impose de relancer la session **(src)**.

### 2.2 `access.json` (src)

```json
{
  "dmPolicy": "pairing",
  "allowFrom": ["412587349"],
  "groups": { "-1001654782309": { "requireMention": true, "allowFrom": [] } },
  "pending": {
    "a4f91c": {
      "senderId": "412587349",
      "chatId": "412587349",
      "createdAt": 1796060000000,
      "expiresAt": 1796063600000,
      "replies": 1
    }
  },
  "mentionPatterns": ["^hey claude\\b"],
  "ackReaction": "👀",
  "replyToMode": "first",
  "textChunkLimit": 4096,
  "chunkMode": "newline"
}
```

- **Fichier absent** = `{dmPolicy: "pairing", allowFrom: [], groups: {}, pending: {}}`.
- **Une demande d'appairage** naît quand un inconnu écrit au bot en privé, en politique `pairing` : code = 3 octets aléatoires en hexadécimal (**6 caractères `0-9a-f`**), valable **1 heure**, **3 demandes en attente au plus** (les suivantes sont ignorées), **2 réponses au plus** par expéditeur (le code, puis un rappel). Les demandes expirées sont purgées à chaque message.
- **Pas de nom d'utilisateur** dans la demande : seulement les identifiants numériques. L'écran ne peut montrer que l'identifiant et l'heure.
- **Approuver** (`/telegram:access pair <code>`) : relire le fichier, vérifier que le code existe et n'a pas expiré, ajouter `senderId` à `allowFrom` sans doublon, supprimer `pending[code]`, réécrire (JSON indenté de 2 espaces), puis écrire `approved/<senderId>` avec le `chatId`.
- **Refuser** : supprimer `pending[code]`. **Verrouiller** : `dmPolicy: "allowlist"`, que la skill recommande dès que le propriétaire est appairé.
- Le serveur **relit le fichier à chaque message** : pas besoin de redémarrer après une approbation. Un fichier illisible est déplacé (`access.json.corrupt-<ms>`) et remplacé par les valeurs par défaut. `TELEGRAM_ACCESS_MODE=static` fige le fichier et désactive l'appairage.
- La skill interdit d'approuver une demande arrivée **par un message du canal** (injection) : l'approbation doit venir du propriétaire. Le bouton de la page, derrière le mot de passe d'administration, joue le rôle du terminal.

### 2.3 Installer et lancer (v)

- `claude plugin marketplace add anthropics/claude-plugins-official` puis `claude plugin install telegram@claude-plugins-official` : **sans interaction**, code 0, clone HTTPS de GitHub (il faut `git` dans l'image).
- `claude --channels plugin:telegram@claude-plugins-official` est une **session interactive** : sans terminal elle ne démarre pas. Sous `script -qfec "<commande>" /dev/null` (pseudo-terminal d'util-linux), elle démarre ; les écrans de bienvenue et de confiance du dossier sont évités en pré-remplissant `.claude.json` (`hasCompletedOnboarding`, `projects[<dossier>].hasTrustDialogAccepted`), comme le kit du lot E.
- **Fermer son entrée standard équivaut à Ctrl-D** : la session s'arrête. Le superviseur garde donc le tuyau ouvert, sans jamais y écrire.
- Arrêt : SIGTERM au groupe de `script`, qui termine la session ; le serveur du plugin s'arrête de lui-même quand son stdin se ferme (pas d'orphelin observé, donc pas de 409 au redémarrage).
- Dans ce conteneur, la session affiche `--channels waiting for your organization's policy` : l'environnement n'a pas d'abonnement claude.ai. Le kit du lot E avait vu la même chose avec une clé API. **À vérifier par le propriétaire avec son abonnement.**

## 3. Ce que le prototype en tire

| Question                      | Choix R0                                                                                                    |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Quelle connexion ?            | `claude auth login --claudeai`, équivalent de `/login` : elle donne les connecteurs claude.ai (ADR 0007)    |
| PTY ?                         | Non pour la connexion (tuyaux). Oui pour la session `--channels`, via `script` ; **pas de `node-pty`**      |
| Où sont les identifiants ?    | Là où la CLI les met : `CLAUDE_CONFIG_DIR=/data/claude` sur le volume ; le superviseur ne les lit jamais    |
| Compte et abonnement affichés | `claude auth status --json` : `email`, `orgName`, `subscriptionType`, `planTier`                            |
| Jeton du bot                  | `<state>/.env`, mode 600, jamais réaffiché ; vérifié par `getMe` côté serveur (jamais en ligne de commande) |
| Appairage                     | Lecture de `pending`, bouton Approuver = la procédure de `/telegram:access pair`, écrite à l'identique      |

## 4. Vérifié ou supposé

| Point                                                                                   | Statut                                     |
| --------------------------------------------------------------------------------------- | ------------------------------------------ |
| `auth login` sans TTY : lien sur stdout, code sur stdin, refus d'un code → code 1       | **(v)**                                    |
| Succès → `Login successful.`, code 0, identifiants dans `.credentials.json`             | (src) + (s) : test du propriétaire         |
| Champs de `auth status --json` pour une connexion claude.ai                             | (src)                                      |
| `setup-token` exige un TTY et affiche le jeton                                          | **(v)**                                    |
| Emplacement et format de `.env`, `access.json`, `approved/`                             | (src) ; emplacement **(v)** par `bot.pid`  |
| Installation du plugin sans interaction                                                 | **(v)**                                    |
| Session `--channels` sous `script`, sans écran bloquant                                 | **(v)** jusqu'à « waiting for policy »     |
| Appairage de bout en bout avec un vrai bot (code reçu, Approuver, « Paired! »)          | **(s)** : test du propriétaire             |
| `--channels` accepté avec une connexion d'abonnement                                    | **(s)** : test du propriétaire             |
| Durée de vie de la connexion `auth login` sur un serveur (rafraîchissement automatique) | **(s)** : à suivre en R1 (5 jours de prod) |

## 5. Risques pour R1

1. **Channels est en research preview** : la forme de `access.json`, le format du lien de connexion (déjà changé : forme courte en 2.1.332) et l'accueil de `--channels` peuvent bouger à chaque version. Garder Claude Code épinglé, et refaire la recette (brief §9, point 6) à chaque montée.
2. **Écriture concurrente d'`access.json`** : le plugin y écrit à chaque message d'un inconnu. Comme la skill officielle, le prototype relit juste avant d'écrire, mais une fenêtre de perte reste possible. Risque faible (3 demandes au plus) ; un verrou n'existe pas côté plugin.
3. **Session interactive dans un pseudo-terminal** : un nouvel écran au démarrage (mise à jour des conditions, choix de thème, avertissement) bloquerait la session sans que la page le montre autrement que dans le journal. R1 doit détecter « session muette » (le superviseur de Captain le fait) et, au besoin, prévoir des réponses fixes à des écrans connus, jamais un clavier libre.
4. **Secrets dans `/run`** (brief §6, règle 6) : en R0 le mot de passe d'administration vient de l'environnement et le jeton du bot est sur le volume, à l'emplacement imposé par le plugin. Pour R1 : passer `TELEGRAM_BOT_TOKEN` par l'environnement de la session (il passe avant `.env`) depuis un fichier de `/run`, et interdire la lecture du dossier d'état aux outils de l'agent.
5. **Rafraîchissement de la connexion** : si la connexion expire la nuit, le bot devient sourd. R1 doit surveiller `auth status` et prévenir sur Telegram (modèle : `supervise.sh` de Captain).
6. **Conditions d'Anthropic** (brief §9, point 5) : inchangé, à vérifier avant toute offre hébergée.
7. **Railway** : le volume est monté en root ; l'image démarre en root le temps de donner `/data` à l'utilisateur `runner`, puis abandonne ses droits (`setpriv`). À valider sur Railway en R2.

## Sources

- Claude Code 2.1.332 : `claude --help`, `claude auth --help`, `claude auth login|status|logout --help`, `claude plugin --help` ; essais en conteneur (sorties copiées dans `runner/test/fixtures/`) ; `strace -e openat` de `claude auth status` ; chaînes du binaire (`auth status`, `Login successful.`, `Couldn't log in:`, `Paste code here`).
- `anthropics/claude-plugins-official`, commit `0fbfda5a91f4adc311daca25acc99132f40f0b6e`, `external_plugins/telegram/` : `server.ts` (lignes 27-55 état et jeton, 155-290 `access.json` et appairage, 335-360 `approved/`, 655-680 arrêt), `ACCESS.md`, `README.md`, `skills/access/SKILL.md`, `skills/configure/SKILL.md`.
- Kit du lot E : `docs/examples/chief-of-staff/start.sh` (pré-acceptation de l'accueil et de la confiance, emplacement `.env`), `README.md` (Channels et clé API).
