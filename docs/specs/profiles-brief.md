# Brief — Profiles : un cerveau, plusieurs façons de le servir

> Statut : **brief de vision**. Rédigé le 29/11/2026 sur `main` @ v0.1.22. Le détail fait foi dans [`profiles-cdc.md`](./profiles-cdc.md) (v3, 30/11/2026 : le profil porte tous les réglages, permission par outil façon Claude, page Profiles, profil par défaut modifiable).
> Remplace `docs/specs/espaces-cdc.md` (même sujet, vocabulaire et modèle revus).
> Vocabulaire produit en anglais : **You**, **Profile**, **AI client** (une connexion), **Workspace** (réservé à l'équipe, plus tard).

**Ce que le CDC v2 a tranché depuis ce brief**

| Ce brief dit                                                                                   | Le CDC v2 retient                                                                                            |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Autonomie « With you » / « On its own » (§3.1)                                                 | **Acts directly** / **Asks first**, plus deux limites : Notes only, Read only                                |
| Les profils n'apparaissent qu'au deuxième (§3.2, §8)                                           | Visibles dès le premier jour, sans onglet : la page AI clients range les clients par profil                  |
| Un client peut choisir son profil par l'URL ou un outil (§2, §3.4)                             | Écarté : seul le propriétaire, dans son navigateur, rattache un client à un profil                           |
| Le profil masque des sections d'About you, surcharge le ton, choisit skills et dossiers (§3.3) | En v1, un profil règle le nom, le rôle, des instructions, les apps et les comptes. Le reste attend un besoin |
| Le profil par défaut est un profil comme les autres                                            | Il est fixe et a toujours tout ; les autres profils retirent                                                 |

## 1. L'intention

> Un seul cerveau personnel, servi à plusieurs IA. Chacune voit ce qui lui est utile. L'assistant qui travaille seul ne peut rien casser. Zéro réglage tant qu'on n'en a pas besoin.

Ce que le propriétaire vit aujourd'hui : trois clients (Claude Desktop, ChatGPT, Captain sur Railway avec un bot Telegram), une seule clé, aucune envie de configurer quoi que ce soit, et une notion d'appareil qu'il ne comprend pas. Il a proposé lui-même le modèle : un socle global, puis N profils qui l'enrichissent ou le restreignent, avec un profil « Captain ».

## 2. Trois questions qu'on mélangeait

La confusion du produit actuel vient d'un seul objet, la clé (« device »), qui porte trois réponses différentes.

| Axe           | Question                                             | Nature              | Qui doit pouvoir le changer                         |
| ------------- | ---------------------------------------------------- | ------------------- | --------------------------------------------------- |
| **Relevance** | Que sait ce client, et que peut-il utiliser ?        | Confort, pertinence | N'importe qui, même le client lui-même, sans risque |
| **Autonomy**  | Que peut-il faire **sans moi** ?                     | Sécurité            | Seulement le propriétaire, depuis le dashboard      |
| **Access**    | Avec quoi se connecte-t-il, et comment je le coupe ? | Identité            | Seulement le propriétaire                           |

Principe directeur : **la sécurité ne dépend jamais d'un réglage de pertinence.** Si un client peut choisir son profil, ce choix ne doit pas lui donner plus de pouvoir.

## 3. Le modèle cible

Trois objets, empilés du plus stable au plus changeant.

```
You (global, un seul)
 ├─ About you         contexte perso, préférences de ton, règles générales
 ├─ Skills library    une seule bibliothèque
 ├─ Connectors        services et comptes branchés
 └─ Memory            faits et notes, un seul cerveau

Profiles (N, dont un par défaut)
 └─ chacun : contexte en plus · sous-ensemble de skills (+ skills propres) ·
             sous-ensemble de connecteurs et de comptes · zones de mémoire

Connections (une par client ou par clé)
 └─ chacune : la clé ou la connexion OAuth · le profil servi ·
              le niveau d'autonomie (With you / On its own) · couper, renommer
```

### 3.1 Où vit l'autonomie : le point que ce brief change

La première recommandation mettait l'autonomie dans le profil. Le retour du propriétaire (« pourquoi Captain ne serait pas le défaut ? ») montre que c'est une erreur :

- Captain n'est pas un logiciel, c'est **un rôle** : ton chief of staff. Tu lui parles sur Telegram, mais aussi depuis Claude Desktop.
- Sur Telegram, il tourne seul : il doit proposer et attendre ta validation.
- Dans Claude Desktop, tu es là : il peut agir directement, comme aujourd'hui.

Même profil, deux niveaux d'autonomie. **L'autonomie appartient donc à la connexion, pas au profil.** Deux valeurs, en mots simples :

- **With you** : le client agit pendant que tu regardes. Il a les droits complets, et les envois restent validés par lien comme aujourd'hui.
- **On its own** : le client agit seul. C'est le niveau `assist` du lot A : propositions pour le cerveau, validation pour ce qui sort, zone d'écriture, budgets, audit.

Les niveaux techniques `read` et `memory` restent disponibles pour les clients OAuth, sous « Advanced ».

### 3.2 Le profil par défaut est ton assistant

Le profil par défaut n'est pas « Default » : c'est **ton chief of staff**, que tu nommes à l'installation. Captain, dans ton cas. Tout client qui se connecte parle à Captain, sauf choix contraire. C'est exactement le produit : un chief of staff 360, présent partout.

- Nom par défaut proposé à l'installation : « Chief of staff », renommable en un clic.
- Le produit fonctionne avec ce seul profil. La notion de profil n'apparaît dans l'interface qu'au moment où l'on en crée un deuxième.
- Un deuxième profil ne naît que d'un vrai besoin. Par exemple « Dev » pour Cursor et Claude Code : pas de contexte perso, des skills de code, pas de WhatsApp. Ou « Cadens » pour un poste de travail.

### 3.3 Règles d'héritage

| Dimension              | Règle                                                                                                                                                         | Pourquoi                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Contexte               | Le profil **ajoute** à About you. Il peut masquer des sections nommées d'About you (ex. « Famille » pour Dev)                                                 | Tu restes la même personne ; masquer sert à la pertinence et à la discrétion, pas à la sécurité |
| Ton                    | Hérité ; le profil peut le surcharger                                                                                                                         | Captain sur Telegram : court ; Dev : technique                                                  |
| Skills                 | Le profil choisit « toutes » ou une sélection, et peut marquer des skills comme **propres** (visibles seulement dans ce profil). La bibliothèque reste unique | Pas de copies qui divergent ; les rituels de Captain ne polluent pas Dev                        |
| Connecteurs et comptes | Le profil **restreint** (sous-ensemble) et choisit le **compte par défaut** de chaque connecteur multi-comptes (Gmail perso vs Gmail Cadens)                  | Pertinence et confusion d'adresse                                                               |
| Mémoire                | Lecture : tout par défaut, restreignable par dossiers. Écriture : selon l'autonomie de la connexion, pas selon le profil                                      | Un seul cerveau ; la sécurité reste sur la connexion                                            |
| Outils                 | Dérivés des connecteurs ; une liste explicite reste possible sous « Advanced »                                                                                | Ne pas exposer 127 outils pour rien                                                             |

### 3.4 Comment un client choisit son profil

| Moyen                                                    | Pour qui                         | Sûreté                                                                                                             |
| -------------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| La connexion porte un profil (réglage dans le dashboard) | Tous                             | Référence                                                                                                          |
| La page de connexion OAuth demande le profil             | Claude, ChatGPT                  | Le propriétaire choisit, c'est son navigateur                                                                      |
| L'URL porte un profil (`/api/mcp?profile=dev`)           | Clients sans OAuth, tests        | Sans danger, puisqu'un profil ne donne pas de pouvoir (§2) ; refusé si la connexion est limitée à certains profils |
| Un outil `switch_profile` en cours de conversation       | Plus tard, si le besoin apparaît | Seulement vers un profil autorisé pour la connexion                                                                |

## 4. Les situations, passées dans le modèle

| #   | Situation                                                              | Ce qui se passe                                                                                                                                                 |
| --- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Tu installes Kebab                                                     | Tu nommes ton assistant (« Captain »). Profil unique, aucune notion de profil visible                                                                           |
| 2   | Tu branches Claude Desktop                                             | URL + connexion OAuth ; profil Captain, autonomie With you. Zéro choix si tu valides les défauts                                                                |
| 3   | Tu branches ChatGPT                                                    | Pareil                                                                                                                                                          |
| 4   | Tu déploies Captain sur Railway                                        | « Connect a client » → « An assistant that works on its own » → profil Captain, autonomie On its own → la clé à coller dans Railway                             |
| 5   | Tu branches Cursor                                                     | « Connect a client » → « A tool that needs a key » → proposition de créer le profil Dev (sans vie perso, skills de code). C'est là que les profils apparaissent |
| 6   | Un poste Cadens                                                        | Profil Cadens : contexte pro, compte Gmail Cadens par défaut, mémoire limitée à `Cadens/`                                                                       |
| 7   | Captain lit un mail piégé                                              | Connexion On its own : il ne peut que proposer ou demander une validation, quel que soit son profil                                                             |
| 8   | Tu veux couper Captain sur Railway sans toucher à Telegram ni à Claude | Tu coupes **sa connexion**. Le profil Captain continue de servir Claude Desktop                                                                                 |
| 9   | Plus tard, une équipe                                                  | Un **Workspace** contient des membres ; chaque membre a son You et ses profils ; le workspace partage des skills et des connecteurs                             |

## 5. Options étudiées

| Option                                                   | Principe                                                        | Verdict                                                          |
| -------------------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------- |
| A. Clés + préréglages (aujourd'hui)                      | Réglages sur chaque clé                                         | Écartée : mélange les trois axes, réglages éparpillés            |
| B. Profils qui portent aussi l'autonomie (première reco) | Captain = profil autonome                                       | Écartée : casse la situation 2 et 8 (même rôle, deux autonomies) |
| C. Deux réglages par client, sans profils                | « Focus » + « Autonomy » à chaque connexion                     | Écartée : aucune réutilisation, deux choix à chaque fois         |
| D. Profils seulement pour les assistants                 | Clients interactifs = tout                                      | Écartée : ne couvre ni Dev ni Cadens                             |
| **E. You + Profiles + Connections (retenue)**            | Pertinence dans le profil, autonomie et accès dans la connexion | Couvre les 9 situations, un seul concept visible au départ       |

## 6. Se challenger

| Objection                                                          | Réponse                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| « Trois objets, c'est plus que deux »                              | Au départ l'utilisateur n'en voit qu'un : son assistant. Les connexions sont la liste des clients qu'il voit déjà. Les profils n'apparaissent qu'au deuxième                                                                                             |
| « Le profil par défaut nommé Captain ne convient pas à Cursor »    | C'est le signal pour créer Dev, proposé au bon moment (situation 5), pas avant                                                                                                                                                                           |
| « Masquer une section d'About you, c'est de la sécurité déguisée » | Non, et c'est écrit : un profil ne protège rien. Pour cacher vraiment, on restreint les dossiers de mémoire et les connecteurs, et un client On its own ne lit que ce que sa connexion autorise                                                          |
| « L'URL qui choisit le profil peut être modifiée par l'agent »     | Oui, et c'est sans danger : changer de profil ne donne aucun droit. Une connexion peut être limitée à certains profils                                                                                                                                   |
| « Skills propres à un profil = copies qui divergent »              | Non : une seule bibliothèque ; « propre » est un marqueur de visibilité                                                                                                                                                                                  |
| « Migration risquée »                                              | Les réglages actuels se replient sans perte : la clé principale devient une connexion With you sur le profil par défaut, chaque appareil `assist` une connexion On its own ; les champs historiques restent lisibles (même mécanique que le CDC Espaces) |
| « Et si l'utilisateur ne veut pas de persona ? »                   | Le profil par défaut peut garder un nom neutre ; le nom ne change rien au fonctionnement                                                                                                                                                                 |
| « Les clients MCP ne savent pas ce qu'est un profil »              | Ils n'ont pas à le savoir : le serveur sert `my_context`, les skills, les outils et la projection CLAUDE.md du profil de la connexion                                                                                                                    |

## 7. Invariants

1. Un profil ne donne jamais de droit. Seule la connexion en donne.
2. Une seule bibliothèque de skills, une seule mémoire, un seul About you.
3. Sans action de l'utilisateur, le produit a un profil et des connexions With you, sauf l'assistant autonome créé par le parcours dédié.
4. Supprimer un profil utilisé par une connexion est refusé tant qu'elle n'est pas déplacée.
5. Workspace est réservé à l'équipe.

## 8. Ce que ça change dans l'interface

- **About you** remplace la page « Profile » (ton contexte global).
- **Your assistant** en tête de l'Overview : son nom, son état, ce qu'il attend de toi. Avec plusieurs profils, une carte par profil.
- **Profiles** n'apparaît dans la navigation qu'à partir du deuxième profil, sous « Your brain ».
- **AI clients** devient la liste des connexions : client, profil, autonomie (With you / On its own), dernier appel.
- **Connect a client** demande dans cet ordre : quel client, avec quelle autonomie (déduite du chemin choisi), quel profil (préselectionné).
- **Onboarding** : une étape « Name your assistant ».

## 9. Mesures de succès

- Brancher un nouveau client : moins d'une minute et zéro réglage obligatoire.
- 100 % des connexions On its own sur une clé dédiée (alerte sinon).
- Aucun réglage par clé restant hors « Advanced ».
- Un test utilisateur (le propriétaire) explique le modèle en une phrase après 2 minutes.

## 10. Décisions à prendre

1. **Autonomie dans la connexion** (ce brief) plutôt que dans le profil : à valider.
2. **Profil par défaut = ton assistant**, nommé à l'installation : à valider. Nom par défaut proposé : « Chief of staff ».
3. **About you** comme nouveau nom de la page de contexte global : à valider.
4. Le choix du profil par l'URL (§3.4) : en v1 ou plus tard ? Proposition : plus tard, OAuth et dashboard suffisent.
5. Masquer des sections d'About you dans un profil : en v1 ou plus tard ? Proposition : plus tard.

## 11. Ordre

1. Valider les décisions du §10.
2. Réécrire le CDC (exigences, migration, tests) à partir de ce brief.
3. Le lancer après le lot Mémoire, ou avant si le besoin d'un deuxième profil (Dev, Cadens) devient concret.
