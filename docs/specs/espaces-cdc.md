# Cahier des charges — Espaces

> Statut : **remplacé** par [`profiles-brief.md`](./profiles-brief.md) (29/11/2026). Conservé pour l'historique du raisonnement.
> Base : `main` @ `f02a950` (v0.1.21).
> Origine : retour du propriétaire — « une clé par espace, pour définir pour chaque espace le contexte, les skills, les connecteurs, et donner accès à chaque client IA à un espace potentiellement plus restreint ».

## 0. En bref

1. **Un espace est un ensemble de réglages nommé** : contexte, skills, mémoire, connecteurs, droits. Chaque client IA est rattaché à un espace.
2. **Ce n'est pas un nouveau cerveau.** Tous les espaces lisent le même profil, les mêmes faits, les mêmes skills, les mêmes notes. Un espace décide seulement de ce qu'un client voit et de ce qu'il peut faire.
3. **Rien de nouveau sous le capot.** Les réglages existent déjà, éparpillés sur chaque appareil (`src/core/devices.ts`) : profils servis, tags de skills, dossiers de mémoire lisibles et inscriptibles, connecteurs et outils permis, niveau d'accès, budgets. Le lot les regroupe sous un nom et les retire de la ligne de l'appareil.
4. **Deux espaces créés d'office** à la migration : « Moi » (accès complet, rattache la clé principale et tous les clients existants qui n'ont pas de restriction) et, si un appareil `assist` existe, « Chief of staff ». Aucune instance n'a rien à configurer.
5. **Connecter un client commence par « dans quel espace ? »**, y compris sur la page de connexion OAuth de Claude et ChatGPT.

## 1. Le problème

- Le propriétaire a trois clients (Claude Desktop, ChatGPT, Captain sur Railway) et ne crée pas de clé par client : « ce serait chiant à faire, qu'est-ce que j'y gagne ».
- Configurer un appareil demande aujourd'hui jusqu'à huit réglages, dans une ligne de tableau. Personne ne le fait, donc tous les clients partagent la clé principale en accès complet, y compris l'agent autonome. Les garde-fous du lot A ne s'appliquent alors jamais.
- Le profil par casquette (« hats ») existe, mais il n'emporte ni les skills, ni la mémoire, ni les connecteurs. C'est un demi-concept.

## 2. Ce qu'on veut

| Parcours | Aujourd'hui | Avec les espaces |
| --- | --- | --- |
| Brancher Captain avec des droits restreints | Créer un appareil, choisir 6 à 8 réglages | « Connecter un client » → espace « Chief of staff » → copier la clé |
| Brancher Claude Desktop | Coller l'URL ; aucun réglage possible sans clé | La page de connexion demande l'espace ; « Moi » par défaut |
| Donner à ChatGPT seulement le pro | Impossible sans clé dédiée et réglages manuels | Espace « Cadens » : profil pro, skills `cadens`, dossier `Cadens/`, Notion et Slack Cadens |
| Resserrer un espace | Modifier chaque appareil un par un | Modifier l'espace ; tous ses clients suivent |
| Couper un client | Révoquer sa clé ; s'il partage la clé principale, tout est coupé | Révoquer sa clé ; si plusieurs clients partagent une clé, l'écran le dit avant |

**Non-objectifs**

- Pas de mémoire ni de skills propres à un espace (pas de silos). Un espace filtre un cerveau commun.
- Pas de partage avec d'autres personnes, pas de comptes multiples.
- Pas de nouveau réglage de sécurité : les niveaux, effets, zones et budgets du lot A restent la seule mécanique.

## 3. Modèle

### 3.1 L'espace

```ts
interface Space {
  id: string;            // slug, a-z0-9-, ≤ 40
  name: string;          // "Chief of staff"
  description?: string;  // une phrase, affichée au moment de connecter un client
  access: AccessLevel;   // read | memory | assist | full
  profiles: string[];    // profils servis par my_context, dans l'ordre (≤ 5)
  skillTags: string[] | null;       // null = toutes les skills
  connectors: string[] | null;      // null = tous les connecteurs actifs
  tools: string[] | null;           // liste d'outils ; null = selon le niveau
  vaultRead: string[] | null;       // null = toute la mémoire
  vaultWrite: string[] | null;      // null = selon le niveau
  budgets?: Budgets;                // niveau assist seulement
  approvalTtlSeconds?: number;
  createdAt: string; updatedAt: string;
}
```

Clé KV : `spaces:<id>`, dans l'espace racine. Les règles de validation sont celles des champs d'appareil d'aujourd'hui, qu'on déplace (§7.4 du CDC personal brain) : `Memory/` et le chemin du profil jamais inscriptibles en `assist`, pas de jeton admin en `assist`, budgets bornés, etc.

### 3.2 L'appareil

L'appareil garde ce qui est propre à une clé : libellé, dates, `deviceId`, `managed`, suspension, expiration, révocation, OAuth. Il gagne un champ `space: string`.

Les champs de réglage (`profile`, `profiles`, `skillTags`, `connectors`, `tools`, `vaultRead`, `vaultWrite`, `access`, `budgets`, `approvalTtlSeconds`) **restent lisibles** pour la compatibilité mais ne sont plus écrits. La résolution devient :

1. l'appareil a un `space` existant → les réglages de l'espace ;
2. sinon → ses champs historiques, exactement comme aujourd'hui ;
3. un `space` qui pointe vers un espace supprimé → **refus** (401), jamais un repli sur l'accès complet.

Entre l'espace racine et un tenant, la règle « le plus restrictif gagne » reste inchangée.

### 3.3 La clé principale

La clé d'installation (jeton de bootstrap ou première entrée de `MCP_AUTH_TOKEN`) est rattachée à « Moi ». C'est le seul cas où l'absence d'entrée d'appareil donne l'accès complet, comme aujourd'hui.

## 4. Migration

Une migration idempotente, au premier démarrage de la version :

1. Créer « Moi » : `access: full`, tout à `null`, profil `default`.
2. Pour chaque appareil existant, calculer l'empreinte de ses réglages. Les appareils sans aucune restriction rejoignent « Moi ». Les appareils dont les réglages sont identiques partagent un espace créé pour eux, nommé d'après le premier libellé (« Chief of staff », « Claude perso »…).
3. Un client OAuth sans restriction rejoint « Moi » ; avec restrictions, même règle que 2.
4. Rien n'est supprimé : les champs historiques restent sur l'appareil, ce qui rend le retour arrière sûr.

Test de migration : sur un KV d'exemple avec 6 cas (aucune restriction, `assist` avec zones, `read` OAuth, deux appareils identiques, appareil corrompu, jeton géré), les réglages effectifs de chaque clé sont identiques avant et après, outil par outil.

## 5. Exigences

| ID | P. | Exigence | Critères d'acceptation |
| --- | --- | --- | --- |
| SPC-01 | M | Store des espaces : CRUD, validation, clé `spaces:<id>`, exclusion de l'export des secrets mais inclusion dans l'export complet. | Tests store : création, limites, refus des combinaisons interdites (zones réservées, admin en `assist`). |
| SPC-02 | M | Résolution par espace dans `token-scope.ts` et `tool-gate-context.ts`, pour le transport, l'exécuteur de Custom Tools, le bundle de skills et les projections. | Tests : chaque réglage de l'espace s'applique ; espace supprimé ⇒ 401 ; appareil sans espace ⇒ comportement historique. Les tests `tests/regression/*` restent verts sans modification. |
| SPC-03 | M | Migration §4, idempotente, journalisée. | Test du §4 ; deux exécutions donnent le même état. |
| SPC-04 | M | Onglet **Spaces** (groupe « Connections ») : liste des espaces avec leurs clients ; un espace s'édite sur une page en cinq blocs : contexte, skills, mémoire, connecteurs et outils, droits. Chaque bloc a un aperçu en une phrase (« Voit toute la mémoire, écrit dans Agents/captain/ »). | Tests UI ; 0 violation axe ; pas de défilement horizontal à 390 px. |
| SPC-05 | M | « Connecter un client » commence par le choix de l'espace ; « Moi » est présélectionné, sauf pour le parcours « assistant qui travaille sans toi », qui présélectionne « Chief of staff » (créé à la volée s'il n'existe pas). | Test UI des trois parcours. |
| SPC-06 | M | Page de consentement OAuth : le choix du niveau d'accès devient le choix de l'espace, avec sa description. Par défaut « Moi » si le niveau `memory` y correspond, sinon un espace « Lecture et mémoire » créé à la migration. | Tests de la page et de la route ; un client OAuth existant garde ses droits. |
| SPC-07 | M | Page « AI clients » : chaque ligne affiche l'espace ; changer l'espace d'une clé passe par une confirmation qui liste ce qu'elle gagne ou perd (même composant que le changement de niveau). Les réglages par appareil disparaissent de cette page. | Tests UI. |
| SPC-08 | M | Supprimer un espace qui a des clients est refusé ; l'écran propose de les déplacer d'abord. | Test. |
| SPC-09 | S | `kebab_config` peut proposer de rattacher une clé à un espace (validation par le propriétaire, comme aujourd'hui) ; jamais vers un espace plus large pour un appelant `assist`. | Tests des niveaux. |
| SPC-10 | S | Le préréglage « Chief of staff » devient un **modèle d'espace** (le contenu de `src/core/device-presets.ts`). | Test : l'espace créé égale le préréglage actuel. |
| SPC-11 | M | Docs : `docs/SECURITY.md` (le niveau d'accès appartient à l'espace), `docs/CHIEF-OF-STAFF.md`, `docs/API.md`, README. | Relecture. |

## 6. Risques

| Risque | Parade |
| --- | --- |
| La migration élargit un droit par erreur | Test d'égalité des réglages effectifs, clé par clé, outil par outil ; champs historiques conservés |
| Un espace partagé par plusieurs clés rend un resserrement brutal | Écran de l'espace : liste des clients concernés avant d'enregistrer |
| Plusieurs clients sur une même clé ne se coupent pas séparément | Les noms détectés par le lot Simplifier sont affichés ; « Donner une clé à part à ce client » en un clic |
| Concept de plus pour l'utilisateur | Deux espaces créés d'office, aucun réglage requis ; l'onglet ne montre rien de plus tant qu'on ne crée pas d'espace |

## 7. Questions ouvertes

1. Faut-il un espace par compte de connecteur (Gmail perso vs Gmail Cadens) ? Proposition : oui, l'espace choisit aussi le compte par défaut de chaque connecteur multi-comptes. À confirmer.
2. Le profil « cos-rules » : bloc de l'espace « Chief of staff » ou profil comme les autres ? Proposition : un profil comme les autres, servi par cet espace.
3. Faut-il garder l'édition des réglages par appareil pour les experts ? Proposition : non. Un espace à un seul client fait le même travail.

## 8. Taille et ordre

Taille M : environ 30 fichiers, une migration, deux pages. Une seule PR, après le lot « Simplifier », dont il réutilise la page « AI clients » et le parcours « Connecter un client ».
