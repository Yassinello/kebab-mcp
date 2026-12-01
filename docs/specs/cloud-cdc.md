# Cahier des charges — Doggybrain Cloud (multi-utilisateurs)

> Statut : **v1, à valider** (01/12/2026). Base : `main` @ v0.1.35.
> Sources : audit interne du 30/11/2026 (sections « Vision cible de l'offre freemium », « Architecture cloud », « Secrets et données sensibles », « Le chemin », « Décisions à prendre ») ; [ADR 0007](../adr/0007-runner-native-connectors-cloud.md) ; [`docs/SECURITY.md`](../SECURITY.md) ; code multi-tenant actuel (`src/core/tenant.ts`, `request-context.ts`, `tenant-cache.ts`, `secret-box.ts`, `credential-store.ts`, `kv-store.ts`).
> **Ce CDC remplace le choix « une cellule par utilisateur » de l'audit** : le gratuit tourne sur **une application partagée** (décision du propriétaire, §0). Le reste de l'audit (secrets, promesse, phases) est repris et adapté.
> Contraintes dures : l'auto-hébergement reste complet et inchangé pour l'utilisateur ; aucune donnée d'un tenant n'est lisible ni modifiable par un autre ; aucun identifiant de tenant ne vient du client.

## Décisions du propriétaire (01/12/2026)

1. **Gratuit sur une seule application partagée.** Une cellule par utilisateur coûte trop cher pour des centaines ou des milliers de gratuits. Un **Pro** pourra offrir plus tard une **instance dédiée** (même image, ses propres ressources).
2. **Licence.** Le cœur reste **AGPL**. Des fonctions **propriétaires réservées au cloud** sont possibles plus tard ; un **CLA** est en cours de mise en place.
3. **Hébergeurs** : **Vercel + Upstash** pour l'application partagée, **Railway** pour les Runners. **OVH** (VPS ou dédié) seulement plus tard, si les coûts l'imposent. Aucun autre fournisseur d'hébergement.
4. **Stockage des notes** : **GitHub** (dépôt de l'utilisateur) est le stockage recommandé au lancement. **Google Drive reste « alpha »** (mode développeur, console Google Cloud de l'utilisateur) ; l'application Google de l'éditeur (`drive.file`) viendra plus tard.
5. **Modèle de sécurité de l'application partagée** : les huit règles du §4, chacune avec exigences et tests.
6. Le mode multi-tenant actuel (en-tête `x-kebab-tenant`) **n'est pas une frontière de sécurité** : il est **refondu** (§4.2), pas réutilisé tel quel.

## 0. En bref

1. **Doggybrain Cloud** : le même logiciel, hébergé. Inscription Google, stockage dans ton dépôt GitHub, Claude et ChatGPT connectés par OAuth, **en 5 minutes**.
2. **Une application partagée** (Vercel + Upstash) sert tous les gratuits. L'isolation entre utilisateurs devient **la** propriété de sécurité du produit : elle est construite (identité côté serveur, couche d'accès unique, chiffrement par tenant) et **prouvée** (suite d'isolation qui bloque chaque version).
3. **On garde le minimum** : les notes vivent chez l'utilisateur ; le cloud garde un compte, des réglages, des secrets chiffrés par une clé propre à l'utilisateur, des journaux courts et un index effaçable.
4. **Le tenant n'est jamais déclaré par la requête.** Il est dérivé de la session navigateur ou de la clé du client IA, et lié à chaque jeton à sa création.
5. **Pro plus tard** : facturation, recherche par le sens incluse, Runner déployé par l'utilisateur sur Railway, puis instance dédiée.
6. **Six phases avec portes de sortie** (§11). Pas de bêta publique sans test d'intrusion.

## 1. Offres

|                                          | Auto-hébergement                      | Cloud gratuit               | Cloud Pro (plus tard, prix à tester)                 |
| ---------------------------------------- | ------------------------------------- | --------------------------- | ---------------------------------------------------- |
| Pour qui                                 | Techniques, défiants                  | Bricoleurs qui essaient     | Usage quotidien                                      |
| Où tourne Doggybrain                     | Tes comptes (Vercel, Docker, Railway) | Application partagée        | Application partagée, puis instance dédiée en option |
| Où vivent les notes                      | Base, GitHub ou Drive                 | **GitHub** (Drive en alpha) | GitHub ou Drive                                      |
| Clients IA                               | Illimités                             | 3                           | Illimités                                            |
| Profils, règles par outil, Inbox         | Oui                                   | Oui                         | Oui                                                  |
| Recherche                                | Mots-clés ; sens avec tes clés        | Mots-clés                   | Mots-clés + sens (quota §4.6)                        |
| Connecteurs à coût (Unipile, navigateur) | Tes clés                              | Non                         | Inclus dans une limite                               |
| Historique d'activité                    | Tu choisis                            | 30 jours                    | 1 an                                                 |
| Runner (Telegram, rituels)               | Oui                                   | Non                         | Déployé par toi sur Railway (§9)                     |
| Sortir                                   | —                                     | `.dbrain` à tout moment     | Idem                                                 |
| Prix                                     | 0 €                                   | 0 €                         | 6 à 9 € / mois (hypothèse)                           |

**Fonctions coupées en cloud** (toutes offres de l'application partagée, contrôlées par `DOGGYBRAIN_CLOUD=1`) :

- stockage des notes dans la base Doggybrain (backend KV du vault) : les notes vont chez l'utilisateur ;
- `/api/config/env`, `env-export`, `?reveal=1`, écriture de variables d'environnement, mises à jour de l'instance (`/api/config/update`, cron `update-check`), API Vercel ;
- connecteurs à cookies de session (Medium, Substack) et à jetons personnels larges (Slack, Notion par clé) : passer par les connecteurs natifs de claude.ai (ADR 0007) ;
- scopes Gmail et Agenda côté Doggybrain : connecteurs natifs de claude.ai ;
- skills distantes rafraîchies sans revue (B-06), import `.dbrain` en mode « replace » sans diff des droits (B-04).

## 2. Ce que le cloud stocke

| Compartiment          | Exemples                                                                 | Cloud                                                                                                                |
| --------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| Contenu               | notes, `Memory/`, About you, skills                                      | **Chez l'utilisateur** (GitHub, Drive). Cible phase 5 : About you et skills en fichiers chez lui (lot S4 de l'audit) |
| Compte                | identifiant de tenant, `sub` Google, e-mail, offre, dates                | Stocké, en clair (registre §5.1)                                                                                     |
| Réglages              | profils, clients IA, règles, budgets, choix du stockage                  | Stocké, espace du tenant                                                                                             |
| Secrets               | jeton Drive (alpha), identifiant d'installation GitHub, clés tierces Pro | **Chiffrés** par la clé du tenant (§4.4) ; GitHub App ⇒ aucun jeton stocké                                           |
| Jetons des clients IA | OAuth, clés d'appareil                                                   | **Hash** seulement                                                                                                   |
| Journaux              | audit, propositions, aperçus d'envoi                                     | Courts (§7), chiffrés pour les aperçus                                                                               |
| Index                 | mots-clés, passages du sens                                              | Effaçable, reconstructible, cloisonné (§4.6) ; texte en clair à supprimer en phase 5                                 |

Promesse affichée tant que la phase 5 n'est pas franchie : **« chiffré, cloisonné et effaçable »**, jamais « on ne stocke rien ». Un serveur MCP lit les notes pour répondre : on promet de ne rien **garder**, pas de ne rien **voir**.

## 3. Parcours d'inscription (5 minutes)

| Étape | Écran                                                                                            | Ce qui se passe côté serveur                                                                                                                                                                                                                |
| ----- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | « Continue with Google »                                                                         | OIDC, scopes `openid email profile` seulement. Création du tenant (identifiant opaque, §4.2), de sa clé de données (§4.4), de la session.                                                                                                   |
| 2     | « Where should your notes live? » — **GitHub (recommended)** ; Drive (alpha, avec avertissement) | GitHub : installation de l'**application GitHub Doggybrain** sur **un seul dépôt** (existant ou créé vide). On stocke l'identifiant d'installation et le dépôt, jamais de jeton ; jetons d'installation d'une heure fabriqués à la demande. |
| 3     | « Name your assistant »                                                                          | Profil par défaut (Profiles v3), mode Asks first proposé.                                                                                                                                                                                   |
| 4     | « Connect Claude » / « Connect ChatGPT »                                                         | Une seule URL MCP pour tous (`https://<domaine>/api/mcp`). Le client ouvre l'OAuth ; la page `authorize` exige la session Google ; le jeton émis est lié au tenant et au profil choisi.                                                     |
| 5     | « Try it »                                                                                       | Une phrase à coller dans le client (« Note that I prefer tea »), la note apparaît dans le dépôt, l'écran passe au vert.                                                                                                                     |

Mesure : temps médian de l'étape 1 au premier appel réussi, par tenant (§7.1), sans contenu.

## 4. Modèle de sécurité de l'application partagée

### 4.1 Minimum de données (règle 1)

| ID     | P.  | Exigence                                                                                                                                                                                                     | Critères d'acceptation                                                                              |
| ------ | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| CLD-01 | M   | En mode cloud, le backend KV du vault est refusé : un tenant sans stockage GitHub ou Drive n'a pas d'outil d'écriture de notes.                                                                              | Test : `vault_write` sans stockage ⇒ message « connect your storage » ; aucune clé `vault:*` créée. |
| CLD-02 | M   | Les fonctions de la liste « coupées en cloud » (§1) répondent 404 ou sont absentes du registre en mode cloud.                                                                                                | Test par route et par outil ; contrat qui liste ces surfaces.                                       |
| CLD-03 | M   | Inventaire du KV d'un tenant de test (après le scénario complet : inscription, notes, recherche, validation) : aucune chaîne « canari » écrite dans les notes n'apparaît hors des préfixes d'index déclarés. | Test `cloud-kv-inventory` ; la liste des préfixes autorisés est versionnée.                         |
| CLD-04 | S   | Phase 5 : index sans texte en clair (termes et positions, extrait relu chez l'utilisateur), aperçus et propositions chiffrés par la clé du tenant.                                                           | Même test, sans exception d'index.                                                                  |

### 4.2 Identité côté serveur (règle 2)

Aujourd'hui `getTenantId()` lit `x-kebab-tenant` (ou `x-mymcp-tenant`) dans la requête, et un jeton global vaut pour tous les tenants : c'est ce qui est retiré.

**Sources d'identité, et seulement celles-là :**

1. **Session navigateur** : cookie `HttpOnly`, `Secure`, `SameSite=Lax` pour la page OAuth et `Strict` ailleurs, qui porte un identifiant de session aléatoire ; l'enregistrement serveur `session:<hash>` donne le tenant. Créée après connexion Google (fournisseur d'inscription : Google d'abord, autres à trancher, §12).
2. **Jeton OAuth d'un client IA** : l'enregistrement du jeton (par hash) porte `tenantId`, `deviceId`, `profileId`, fixés à l'émission depuis la session de l'étape `authorize`.
3. **Clé d'un client IA** (clé dédiée, Runner) : même chose, par hash.

**Identifiant de tenant** : généré par le serveur, opaque (`t_` + 26 caractères base32 aléatoires), jamais dérivé de l'e-mail ; il reste conforme à `TENANT_ID_RE`.

| ID     | P.  | Exigence                                                                                                                                                                                                                                     | Critères d'acceptation                                                                                                       |
| ------ | --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| CLD-10 | M   | En mode cloud, toute requête qui porte `x-kebab-tenant` ou `x-mymcp-tenant` est refusée (400) ; l'en-tête n'est jamais lu pour choisir un espace.                                                                                            | Test sur chaque route (via la suite §4.5).                                                                                   |
| CLD-11 | M   | Le tenant d'une requête est posé **une seule fois**, par l'étape d'authentification (`runWithTenant`), depuis la session ou l'enregistrement du jeton ; aucune autre étape ne le change.                                                     | Contrat : `runWithTenant` n'est appelé que depuis le module d'authentification.                                              |
| CLD-12 | M   | En mode cloud, un contexte sans tenant (`getCurrentTenantId() === null`) sur une donnée d'utilisateur lève une erreur (fail closed) au lieu de lire l'espace racine.                                                                         | Test : outil appelé hors contexte ⇒ erreur, aucune lecture racine.                                                           |
| CLD-13 | M   | Les jetons (session, OAuth, clé, code d'autorisation, lien de validation, jeton d'installation GitHub en cache) sont liés au tenant à la création ; un jeton présenté avec une ressource d'un autre tenant est refusé (401/404, jamais 200). | Tests : code OAuth de A échangé avec une session de B ; lien `/approve` de A ouvert par B ; `preview_id` de A rappelé par B. |
| CLD-14 | M   | Pas de clé admin globale en cloud : l'administration de son espace passe par la session ; `ADMIN_AUTH_TOKEN`, `MCP_AUTH_TOKEN` et `KEBAB_ADMIN_TOKEN_FALLBACK` sont refusés au démarrage en mode cloud.                                      | Test de démarrage ; test « jeton admin en en-tête ⇒ 401 ».                                                                   |
| CLD-15 | M   | Opérateur (nous) : console séparée, authentification forte (passkey), droits limités au registre, aux quotas et à la suspension ; aucune lecture de secrets ni de réglages détaillés ; chaque action est journalisée.                        | Test : la console n'expose aucune route qui renvoie un secret ou un contenu.                                                 |
| CLD-16 | S   | Auto-hébergement : le mode en-tête est déprécié (avertissement dans Health), puis retiré dans une version annoncée.                                                                                                                          | Note de version ; `docs/SECURITY.md` à jour.                                                                                 |

### 4.3 Une seule couche d'accès aux données (règle 3)

Aujourd'hui `getContextKVStore()` préfixe les clés par tenant, mais `getKVStore()` reste appelable depuis une trentaine de fichiers listés dans `tests/contract/kv-allowlist.test.ts`.

| ID     | P.  | Exigence                                                                                                                                                                                                                                    | Critères d'acceptation                                                                    |
| ------ | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| CLD-20 | M   | Module unique `src/core/data/` : `tenantStore()` (espace du tenant courant, vérifié) et `globalStore` limité à des préfixes nommés (registre, index d'identité, index de jetons, quotas). Aucun autre module n'obtient de handle KV.        | Revue de code ; contrat ci-dessous.                                                       |
| CLD-21 | M   | Règle ESLint (`no-restricted-imports`) sur `getKVStore`, `getTenantKVStore` et les clients Upstash hors de `src/core/data/` ; contrat `kv-allowlist` réduit à ce module (et aux migrations), sans exception ajoutée sans revue de sécurité. | CI rouge si un nouvel appel apparaît.                                                     |
| CLD-22 | M   | `globalStore` refuse toute clé hors des préfixes déclarés, et aucun de ses préfixes ne contient de donnée d'utilisateur hors identifiants.                                                                                                  | Test unitaire par préfixe ; test qui tente `tenant:<autre>:…` via `globalStore` ⇒ erreur. |
| CLD-23 | M   | `scan`, `mget`, suppression par motif : bornés au préfixe du tenant ; un motif contenant `:` en tête ou `*` hors suffixe est refusé.                                                                                                        | Tests d'évasion de préfixe.                                                               |
| CLD-24 | M   | Caches en mémoire : tout cache de niveau module qui contient une donnée d'utilisateur passe par `TenantCache` ou `tenantCacheKey` (`tenant-cache.ts`). Contrat qui repère `new Map(` / `new LRU` au niveau module hors liste revue.         | Contrat `module-cache-tenant`.                                                            |
| CLD-25 | M   | Index du sens, compteurs, files et crons passent par la même couche : le filtre de tenant est ajouté par la couche, jamais par l'appelant (§4.6).                                                                                           | Contrat : aucun appel `SEARCH.QUERY` hors de la couche.                                   |

### 4.4 Chiffrement par tenant (règle 4)

Existant réutilisé : `secret-box.ts` crée déjà une **clé de données par tenant** (`secretbox:datakey` dans l'espace du tenant), enveloppée par la clé maîtresse `DOGGYBRAIN_MASTER_KEY`, avec le nom du secret, le tenant et l'identifiant de clé en données associées.

| ID     | P.  | Exigence                                                                                                                                                                                                                                                                                                     | Critères d'acceptation                                                          |
| ------ | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| CLD-30 | M   | Mode cloud : la boîte doit être à l'état `on` ; tout autre état bloque le démarrage (pas d'écriture en clair, jamais).                                                                                                                                                                                       | Test de démarrage pour `off`, `missing-key`, `wrong-key`, `bad-key`.            |
| CLD-31 | M   | Clé maîtresse : variable sensible de l'hôte (Vercel, non lisible après création), jamais dans Upstash, jamais dans les journaux ; rotation documentée (ré-enveloppe des clés de données, sans re-chiffrer les secrets). Un KMS remplace la variable si l'un des hébergeurs retenus en offre un adapté (§12). | Procédure `docs/OPERATIONS.md` ; test de rotation sur deux tenants.             |
| CLD-32 | M   | Chaque secret est déchiffré au moment de l'usage, dans le connecteur qui en a besoin ; plus de chargement de tous les secrets à chaque requête (`hydrateCredentialsFromKV`) en mode cloud.                                                                                                                   | Test : un appel d'outil vault ne déchiffre aucun autre secret.                  |
| CLD-33 | M   | Aperçus d'envoi, propositions et extraits d'audit chiffrés par la clé du tenant.                                                                                                                                                                                                                             | Inventaire CLD-03 sans canari en clair.                                         |
| CLD-34 | M   | Suppression de compte = destruction de la clé de données enveloppée, puis effacement de l'espace (§7.3). Les sauvegardes Upstash contiennent encore la clé enveloppée jusqu'à leur expiration : la durée de rétention des sauvegardes est fixée et affichée (cible ≤ 30 jours).                              | Test : après suppression, un secret relu depuis un export brut ne s'ouvre plus. |
| CLD-35 | M   | Test « aucun secret en clair » : vide le KV d'un environnement de test et échoue sur un motif de jeton connu (`ghp_`, `ghs_`, `ya29.`, `xoxb-`, `sk-`, …).                                                                                                                                                   | Job CI.                                                                         |

### 4.5 Suite d'isolation entre tenants (règle 5)

**Principe** : deux tenants A et B, créés par le parcours réel. A remplit chaque type de donnée avec des canaris uniques. B, avec ses propres identifiants, tente de lire et d'écrire chez A par **toutes les routes de `app/api` et tous les outils du registre**.

| ID     | P.  | Exigence                                                                                                                                                                                                                                                   | Critères d'acceptation                                                                             |
| ------ | --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| CLD-40 | M   | Fixtures : A possède au moins un objet de chaque sorte (profil, client IA, note, proposition, aperçu, validation, audit, skill, Custom Tool, index, budget, secret). Identifiants de A connus de B (le pire cas).                                          | Fixture versionnée.                                                                                |
| CLD-41 | M   | Pour chaque route et chaque outil, B tente : lecture par identifiant de A ; écriture ou suppression sur un objet de A ; en-tête `x-kebab-tenant: <A>` ; jeton de A rejoué avec la session de B, et l'inverse ; listes et recherches (aucun résultat de A). | Réponse ≠ 2xx avec donnée de A ; aucun canari de A dans la réponse, les journaux ni l'espace de B. |
| CLD-42 | M   | Après la suite, l'espace de A est identique à son instantané (diff des clés et des valeurs déchiffrées).                                                                                                                                                   | Diff vide.                                                                                         |
| CLD-43 | M   | Contrat de couverture : une route ou un outil sans cas d'isolation déclaré fait échouer la CI (sur le modèle de `pipeline-coverage`).                                                                                                                      | Ajout d'une route sans cas ⇒ rouge.                                                                |
| CLD-44 | M   | Cas de concurrence : A et B en parallèle sur une même instance chaude (caches, `AsyncLocalStorage`, crons).                                                                                                                                                | 1 000 appels entrelacés sans fuite.                                                                |
| CLD-45 | M   | La suite est un **job requis** : aucune version déployée sur l'application partagée sans elle au vert.                                                                                                                                                     | Protection de branche + étape du déploiement.                                                      |
| CLD-46 | S   | La suite tourne aussi chaque nuit contre la préproduction réelle (Vercel + Upstash), pas seulement en mémoire.                                                                                                                                             | Job planifié ; alerte en cas d'échec.                                                              |

### 4.6 Quotas, limites et index du sens partagé (règle 6)

**Limites par tenant** (valeurs de départ, hypothèses à mesurer en bêta) :

| Ressource                   | Gratuit                               | Pro                              | Au dépassement                                        |
| --------------------------- | ------------------------------------- | -------------------------------- | ----------------------------------------------------- |
| Requêtes MCP                | 60 / min, 3 000 / jour                | 120 / min, 20 000 / jour         | 429 avec l'heure de reprise                           |
| Écritures de notes          | 500 / jour (budget `vaultWrites`)     | 2 000 / jour                     | Refus, message clair                                  |
| Clients IA                  | 3                                     | Illimités (plafond technique 50) | Refus à la création                                   |
| Espace KV du tenant         | 5 Mo                                  | 50 Mo                            | Écritures refusées, lectures permises                 |
| Passages de l'index du sens | 0 (mots-clés seuls)                   | 20 000                           | Indexation arrêtée, recherche par mots-clés maintenue |
| Historique                  | 30 jours                              | 1 an                             | Purge                                                 |
| Inscriptions                | 10 / heure / IP, compte Google requis | —                                | 429                                                   |

**Index du sens partagé.** En auto-hébergement, l'index intégré utilise Redis Search sur la base Upstash de l'instance, plafonné à 10 000 passages sur l'offre gratuite d'Upstash (`REDIS_FREE_MAX_DOCUMENTS`). En cloud, la base est celle de l'éditeur, sur une offre payante ; le plafond devient un quota par tenant.

- **Partition** : un index partagé (`vsem-doggybrain`) ; chaque document a la clé `vsem:<hash du tenant>:…` et un champ `tenant` (HMAC du tenant). C'est déjà le schéma du code ; la couche d'accès le rend obligatoire.
- **Filtre** : la couche ajoute `tenant = <hash courant>` à chaque requête, puis revérifie chaque résultat (préfixe et champ stocké) avant les filtres de dossiers du profil.
- **Quota** : compteur `quota:<tenant>:passages` tenu par la couche à chaque ajout et suppression, réconcilié chaque nuit par comptage.
- **Répartition** : si la capacité ou la latence d'un index ne suffit plus, plusieurs index (`vsem-doggybrain-<n>`), le registre attribue un index à chaque tenant ; jamais un index par tenant gratuit.

| ID     | P.  | Exigence                                                                                                                               | Critères d'acceptation                                                                       |
| ------ | --- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| CLD-50 | M   | Limites ci-dessus appliquées par tenant, compteurs dans `globalStore`, erreur de compteur ⇒ refus (fail closed).                       | Tests par limite ; test de panne du compteur.                                                |
| CLD-51 | M   | Limites par IP fondées sur l'adresse fournie par Vercel (pas une valeur choisie par le client) et, pour OAuth, par `client_id` (A-05). | Test : un client qui envoie 60 requêtes ne bloque pas un autre.                              |
| CLD-52 | M   | Index du sens : filtre ajouté par la couche, revérification de chaque résultat, quota par tenant.                                      | Tests d'isolation dédiés (requête de B, documents de A proches sémantiquement ⇒ 0 résultat). |
| CLD-53 | S   | Écran Usage dans le cockpit : consommation du tenant contre ses limites.                                                               | Test UI.                                                                                     |
| CLD-54 | S   | Lots JSON-RPC comptés par message, pas par requête HTTP (A-06).                                                                        | Test.                                                                                        |

### 4.7 Test d'intrusion et signalement (règle 7)

| ID     | P.  | Exigence                                                                                                                                                                 | Critères d'acceptation                               |
| ------ | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| CLD-60 | M   | Test d'intrusion externe avant la bêta publique, périmètre : isolation entre tenants, OAuth, session, console opérateur, import `.dbrain`, SSRF.                         | Rapport ; Critique et Élevée corrigées et retestées. |
| CLD-61 | M   | Politique de signalement simple : `SECURITY.md` + `/.well-known/security.txt`, adresse dédiée, accusé de réception sous 72 h, publication dans `SECURITY-ADVISORIES.md`. | Fichiers en ligne ; essai à blanc.                   |
| CLD-62 | S   | Revue de sécurité de chaque PR qui touche `src/core/data/`, l'authentification ou la suite d'isolation (CODEOWNERS).                                                     | Règle de dépôt.                                      |

### 4.8 Instance dédiée (règle 8, Pro, plus tard)

| ID     | P.  | Exigence                                                                                                                                                   | Critères d'acceptation                    |
| ------ | --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| CLD-70 | C   | Une instance dédiée = la même image, un projet Vercel et une base Upstash propres, créés, mis à jour et détruits par script ; compte rattaché au registre. | Script de bout en bout sans intervention. |
| CLD-71 | C   | Passage partagée → dédiée par export/import `.dbrain` + bascule du stockage, sans reconnexion des clients IA si possible (sinon guidée).                   | Test de migration.                        |

## 5. Plan de contrôle (périmètre minimal)

Dans l'application partagée, le plan de contrôle n'est pas un service séparé : ce sont des modules et des routes de la même application, rangés à part.

### 5.1 Contenu

- **Registre** : `acct:<tenant>` → `{ googleSub, email, plan, createdAt, status, storageKind, deletedAt? }` ; index `ident:google:<sub>` → tenant.
- **Cycle de vie** : inscription, suspension (abus, impayé plus tard), suppression (§7.3).
- **Quotas** : lecture et ajustement par l'opérateur (§4.6).
- **Ce qu'il ne contient pas** : facturation (Pro, plus tard), création de cellules, sous-domaines par utilisateur.

| ID     | P.  | Exigence                                                                                                                              | Critères d'acceptation         |
| ------ | --- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| CLD-80 | M   | Inscription idempotente : un même `sub` Google retrouve son tenant ; un nouvel e-mail sur un `sub` connu met à jour l'enregistrement. | Tests.                         |
| CLD-81 | M   | Suspension : toutes les requêtes du tenant ⇒ 403 avec un message ; données intactes.                                                  | Test.                          |
| CLD-82 | S   | Conditions d'utilisation, politique de confidentialité, lien **Source** vers le commit déployé (AGPL §13) dans le pied de page.       | Pages en ligne ; test du lien. |
| CLD-83 | C   | Facturation Pro (fournisseur à choisir, §12) : abonnement, passage d'offre, quotas mis à jour ; aucune donnée bancaire chez nous.     | Plus tard.                     |

### 5.2 Frontière open source

Le cœur (tout ce qui tourne en auto-hébergement) reste AGPL dans ce dépôt, y compris le mode cloud, la couche d'accès et la suite d'isolation. Les éventuelles fonctions propriétaires du cloud vivent hors de ce dépôt et ne modifient pas le cœur ; la frontière exacte (module séparé, service à côté) est à valider juridiquement avant la première (§12). Le CLA s'applique à toute contribution extérieure à partir de sa mise en place.

## 6. Coûts (hypothèses à mesurer)

Doggybrain n'appelle jamais de modèle : le coût d'un gratuit est fait d'invocations Vercel, de commandes Upstash et d'un peu de stockage. **Tous les chiffres ci-dessous sont des hypothèses**, à remplacer par les mesures de la bêta privée (CLD-91).

| Poste                       | Hypothèse par utilisateur gratuit actif et par mois   | À mesurer                  |
| --------------------------- | ----------------------------------------------------- | -------------------------- |
| Appels d'outils             | 300                                                   | Médiane et p90 par tenant  |
| Commandes Upstash           | 15 à 30 par appel ⇒ 5 000 à 10 000                    | Compteur par tenant (§7.1) |
| Stockage KV                 | < 1 Mo                                                | Taille de l'espace         |
| Invocations et durée Vercel | 300 à 600, < 300 ms chacune                           | Journaux Vercel agrégés    |
| Coût variable estimé        | quelques centimes                                     | Facture réelle / actifs    |
| Coûts fixes                 | Vercel Pro, Upstash payant, domaine, test d'intrusion | Facture mensuelle          |

Le Pro paie ce qui coûte vraiment : passages du sens, connecteurs facturés par compte, navigateur, Runner.

| ID     | P.  | Exigence                                                                                                         | Critères d'acceptation              |
| ------ | --- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| CLD-90 | M   | Compteurs de coût par tenant : requêtes, commandes KV, octets, passages.                                         | Tableau opérateur.                  |
| CLD-91 | M   | Note de coût à la fin de la bêta privée : coût moyen et p90 par gratuit, coûts fixes, seuil de bascule vers OVH. | Note commitée (chiffres seulement). |

## 7. Exploitation et RGPD

### 7.1 Observabilité par tenant, sans contenu

| ID      | P.  | Exigence                                                                                                                                                                                                           | Critères d'acceptation                                                                        |
| ------- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| CLD-100 | M   | Chaque ligne de journal et chaque métrique porte un identifiant de tenant **pseudonymisé** (HMAC avec un sel opérateur), jamais l'e-mail.                                                                          | Test de format.                                                                               |
| CLD-101 | M   | Jamais de contenu dans les journaux : ni arguments d'outils, ni texte de notes, ni chemins de notes, ni requêtes de recherche, ni jetons. Champs autorisés : route, outil, statut, durée, tailles, codes d'erreur. | Test canari : un scénario complet, puis recherche des canaris dans les journaux capturés ⇒ 0. |
| CLD-102 | M   | Alertes : taux d'erreur, 429 par tenant, échec de la suite d'isolation nocturne, état de la boîte ≠ `on`.                                                                                                          | Alerte testée.                                                                                |
| CLD-103 | S   | Rétention des journaux d'hébergement fixée (≤ 30 jours) et écrite dans la politique de confidentialité.                                                                                                            | Réglage vérifié.                                                                              |

### 7.2 Export

| ID      | P.  | Exigence                                                                                                                                                                                         | Critères d'acceptation                                                         |
| ------- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| CLD-110 | M   | Export `.dbrain` à tout moment depuis le cockpit (réglages, profils, clients sans leurs jetons, historique) ; les notes sont déjà chez l'utilisateur. Secrets exclus par défaut (à reconnecter). | Export importé dans une instance auto-hébergée : profils et règles identiques. |
| CLD-111 | M   | Import `.dbrain` en cloud : liste fermée des clés importables, jamais d'URL d'infrastructure ni de droits élargis sans diff validé (B-04).                                                       | Test avec un `.dbrain` piégé.                                                  |

### 7.3 Suppression de compte

| ID      | P.  | Exigence                                                                                                                                                                                                                                                            | Critères d'acceptation                                                             |
| ------- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| CLD-120 | M   | Suppression en libre-service, après nouvelle connexion Google : révocation de tous les jetons, destruction de la clé de données, effacement de l'espace `tenant:<id>:*`, des documents `vsem:<hash>:*`, des compteurs, de la session, puis de l'entrée du registre. | Test : après suppression, scan des préfixes du tenant vide ; anciens jetons ⇒ 401. |
| CLD-121 | M   | Effacement immédiat dans la base vive ; délai maximal annoncé pour les sauvegardes (CLD-34). Rien n'est supprimé chez l'utilisateur (dépôt, Drive) ; l'écran donne le lien pour désinstaller l'application GitHub.                                                  | Texte de l'écran ; politique de confidentialité.                                   |
| CLD-122 | S   | Compte inactif 12 mois (gratuit) : e-mail de prévenance, puis suppression 30 jours plus tard.                                                                                                                                                                       | Test du cron.                                                                      |
| CLD-123 | M   | RGPD : registre des traitements ; Doggybrain responsable pour le compte, sous-traitant pour le contenu traité en transit (ADR 0007) ; contrats de sous-traitance Vercel, Upstash, Railway ; région UE pour Upstash et les fonctions Vercel si possible (§12).       | Documents rédigés avant la bêta publique.                                          |

## 8. Stockage des notes en cloud

| ID      | P.  | Exigence                                                                                                                                                                        | Critères d'acceptation                                    |
| ------- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| CLD-130 | M   | Application GitHub Doggybrain (lot S2) : installation sur un dépôt choisi, jetons d'installation d'une heure, permissions `contents: read/write` et `metadata: read` seulement. | Test : aucun jeton GitHub persistant dans le KV (CLD-35). |
| CLD-131 | M   | Un tenant ne peut viser que le dépôt de **son** installation ; l'identifiant d'installation est lié au tenant lors du retour de GitHub (paramètre `state` signé).               | Test : retour d'installation rejoué par B ⇒ refus.        |
| CLD-132 | M   | Drive « alpha » : réservé aux utilisateurs qui créent leur propre client OAuth Google ; écran qui le dit ; jeton de rafraîchissement chiffré (§4.4).                            | Avertissement affiché ; test de chiffrement.              |
| CLD-133 | C   | Application Google de l'éditeur (`drive.file`) : vérification Google lancée tôt, car c'est le délai le plus long.                                                               | Plus tard.                                                |

## 9. Runner pour le Pro

| ID      | P.  | Exigence                                                                                                                                                                                                      | Critères d'acceptation                                              |
| ------- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| CLD-140 | S   | Runner **déployé par l'utilisateur** sur son compte Railway (modèle en un clic), avec son abonnement Claude ; il joint l'application partagée par une clé dédiée liée à son tenant et à un profil Asks first. | Parcours testé de bout en bout ; la clé ne vaut que pour ce tenant. |
| CLD-141 | S   | Le Runner n'utilise jamais le connecteur Doggybrain de claude.ai (ADR 0007, règle 5).                                                                                                                         | Test existant étendu au mode cloud.                                 |
| CLD-142 | C   | Runner hébergé par nous sur Railway, avec la **clé API** de l'utilisateur (jamais un abonnement Claude de tiers), après vérification des conditions d'Anthropic.                                              | Plus tard.                                                          |

## 10. Exigences transverses

| ID      | P.  | Exigence                                                                                                                                                                          | Critères d'acceptation                                       |
| ------- | --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| CLD-150 | M   | Un seul indicateur `DOGGYBRAIN_CLOUD=1` active le mode cloud ; sans lui, une instance auto-hébergée se comporte exactement comme avant.                                           | `tests/regression/*` verts sans modification.                |
| CLD-151 | M   | Préalables de l'audit fermés : priorités 1 à 3 (repli admin, prise d'instance, image sans secrets), 9 (caches par tenant), 10 (une source de configuration), 11 (limites par IP). | Tests de non-régression cités dans `SECURITY-ADVISORIES.md`. |
| CLD-152 | M   | Crons : une tâche par tenant, dans son contexte (`runWithTenant`), bornée en durée ; jamais un parcours de tous les tenants dans un seul contexte.                                | Test : un cron de A ne voit rien de B.                       |
| CLD-153 | M   | Webhooks entrants (Unipile, GitHub) : le tenant vient d'un index serveur (`account-tenant-index`), jamais du corps ; signature et anti-rejeu.                                     | Tests.                                                       |
| CLD-154 | S   | Docs : `docs/SECURITY.md` (section Cloud : les huit règles et leurs tests), `docs/HOSTING.md`, `docs/ARCHITECTURE.md`, page « How it works » du cloud.                            | Chaque règle du §4 citée dans `SECURITY.md`.                 |

## 11. Phases et portes de sortie

| Phase                           | Contenu                                                                                                                                                                   | Porte de sortie                                                                                                                                                                                |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0. Socle                        | CLD-151 ; lot S1 (secrets chiffrés) généralisé ; CLA en place                                                                                                             | Avis publié ; image vérifiée sans `.env` ni `data/` en CI                                                                                                                                      |
| 1. Mode cloud dans le code      | CLD-01…02, 10…15, 20…25, 30…35, 150, 152, 153 ; suite d'isolation CLD-40…45                                                                                               | Suite d'isolation verte sur 100 % des routes et outils ; en-tête refusé ; inventaire KV sans canari hors index                                                                                 |
| 2. Bêta privée (20 à 50)        | Inscription §3, GitHub App §8, quotas §4.6, observabilité §7.1, export et suppression §7.2–7.3, console opérateur                                                         | Coût par gratuit mesuré (CLD-91) ; 0 incident d'isolation ; suppression vérifiée sur 3 comptes réels ; 5 inscrits en moins de 5 min médian ; rétention à 4 semaines mesurée (objectif à fixer) |
| 3. Bêta publique                | Test d'intrusion CLD-60, signalement CLD-61, RGPD CLD-123, CGU, suite nocturne CLD-46                                                                                     | Critique et Élevée du test corrigées ; documents juridiques en ligne                                                                                                                           |
| 4. Pro                          | Facturation, sens inclus (CLD-52), Runner déployé par l'utilisateur (CLD-140), connecteurs à coût                                                                         | Premiers payants ; marge positive par Pro                                                                                                                                                      |
| 5. Promesse tenue, puis options | CLD-04 (index sans texte, About you et skills chez l'utilisateur), instance dédiée (CLD-70), application Google de l'éditeur, Runner hébergé, OVH si les coûts l'imposent | Inventaire KV d'un tenant sans aucun contenu personnel                                                                                                                                         |

## 12. Questions ouvertes

1. **Fournisseurs d'inscription** au-delà de Google (Apple, lien magique, GitHub) et bibliothèque (Auth.js ou OIDC minimal maison).
2. **KMS** : la clé maîtresse reste-t-elle une variable sensible Vercel, ou un KMS chez un des hébergeurs retenus ? Une clé d'enveloppe par tenant hors du KV permettrait une vraie destruction cryptographique, sauvegardes comprises.
3. **Région** : fonctions Vercel et base Upstash en UE (Francfort) dès la bêta ? Effet sur la latence pour des clients IA servis depuis les États-Unis.
4. **Sens dans le gratuit** : 0 passage (mots-clés seuls) ou un petit quota de découverte (1 000 à 2 000) si le coût mesuré le permet ? La recherche français ↔ anglais en dépend.
5. **Capacité de Redis Search** sur l'offre payante d'Upstash (documents, latence) : à quel nombre de tenants faut-il répartir l'index ?
6. **Prix du Pro** et limites du gratuit : hypothèses du §4.6 à tester.
7. **Fournisseur de facturation** (pas un hébergeur, donc hors de la décision 3).
8. **Frontière juridique** des fonctions propriétaires réservées au cloud, et accord du contributeur du connecteur Google Chat.
9. **Nom et domaine** : `doggybrain.app` ou `doggybrain.ai`.
10. **Mots-clés sans texte** (CLD-04) : index de termes seulement, ou texte chiffré par la clé du tenant ? Effet sur la qualité des extraits.
11. **Quand passer de l'application partagée à une instance dédiée** pour un Pro : à la demande, ou au-delà d'un seuil d'usage ?

## 13. Risques

| Risque                                               | Parade                                                                                                                      |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Fuite entre tenants par une route ou un outil oublié | Couche unique (CLD-20…25), refus sans tenant (CLD-12), suite d'isolation requise et couverture obligatoire (CLD-43, CLD-45) |
| Cache chaud partagé entre tenants                    | `TenantCache` obligatoire (CLD-24), test de concurrence (CLD-44)                                                            |
| Clé maîtresse compromise                             | Variable sensible, rotation documentée, aucun secret en clair (CLD-31, CLD-35) ; GitHub App ⇒ peu de secrets à voler        |
| Un gratuit abuse des ressources                      | Quotas fail closed, limites par IP et `client_id`, suspension (CLD-50, 51, 81)                                              |
| Coût réel au-dessus des hypothèses                   | Compteurs par tenant dès la bêta privée (CLD-90), porte de phase 2, option OVH                                              |
| Promesse « on ne garde rien » mal dite               | Texte « chiffré, cloisonné, effaçable » jusqu'à la phase 5                                                                  |
| Drive alpha décourage les utilisateurs               | GitHub recommandé par défaut ; application Google de l'éditeur en phase 5                                                   |
| Régression pour l'auto-hébergement                   | Tout derrière `DOGGYBRAIN_CLOUD=1`, tests de régression inchangés (CLD-150)                                                 |
