# Audit UX / UI — Kebab House v0.1.20 (novembre 2026)

Périmètre : le dashboard `/config` (15 onglets), l'écran de connexion, l'onboarding. Base : `main` @ `ec8ceed` (v0.1.20).

Méthode :
- instance locale (`next start`) avec des données de démonstration : un profil, 5 rituels, 2 faits, des notes, un appareil « Chief of staff » qui a créé deux propositions et écrit dans sa zone ;
- 43 captures Playwright : bureau 1440 px et mobile 390 px, thème clair et sombre ;
- scan automatique axe-core (WCAG 2 A et AA) sur 10 onglets.

Sans test utilisateur : les constats viennent de l'observation des écrans et du code, pas de sessions avec des personnes.

---

## 0. Synthèse

Le dashboard est propre et cohérent : typographie sobre, navigation claire par groupes, états vides soignés, une bonne accessibilité de base (axe ne trouve que 3 types de violations). Il a été conçu pour la promesse d'avant : **un hub qu'on configure**. Il n'est pas encore conçu pour la nouvelle : **un assistant qui travaille et qu'on supervise**.

Trois problèmes dominent :

1. **Rien ne dit au propriétaire qu'on l'attend.** Deux propositions en attente : aucun badge dans la navigation, rien sur l'Overview. Il faut penser à ouvrir l'onglet.
2. **L'écran le plus utile en mobilité est cassé sur mobile.** L'onglet Approvals déborde à 556 px de large sur un écran de 390 px et son tableau d'activité devient illisible (une lettre par ligne). Or c'est depuis son téléphone qu'on valide ce que propose le chief of staff.
3. **Des informations se contredisent.** Un appareil affiche « Not seen yet » dans sa ligne et « Last call 9:24 » dans son détail. Un appareil « Unattended assistant » affiche « All connectors (full access) ». Le connecteur GitHub est « Active » dans Connectors et en échec dans la santé de l'Overview.

## 1. Les constats

Sévérité : **P0** bloque ou trompe sur un sujet de sécurité ; **P1** gêne un parcours principal ; **P2** friction ou finition.

### 1.1 Supervision de l'assistant

| # | Sév. | Constat | Où |
| --- | --- | --- | --- |
| U1 | P0 | Aucune alerte de ce qui attend le propriétaire : pas de compteur sur « Proposals » ni « Approvals » dans la navigation, rien dans l'Overview. Le flux du chief of staff repose sur ce geste. | `app/sidebar.tsx`, `app/config/tabs/overview.tsx` |
| U2 | P0 | Onglet Approvals sur mobile : la page fait 556 px de large ; le tableau « Activity by device » casse les identifiants caractère par caractère. | `app/config/tabs/approvals.tsx` |
| U3 | P1 | L'onglet « Approvals » mélange deux choses : ce qui attend une décision (validation) et le journal d'activité de l'assistant (audit). Le second écrase visuellement le premier dès qu'il y a de l'activité. | `approvals.tsx` |
| U4 | P1 | L'activité montre des identifiants bruts (`prp_c93ad04bff7fb2dc profile:default`) sans lien vers la proposition concernée. | `approvals.tsx` |
| U5 | P1 | Une action `memory_remember` d'un assistant apparaît « Done » dans l'activité, alors qu'elle n'a rien écrit : elle a créé une proposition. Le mot induit en erreur. | audit (`src/core/audit.ts`) |
| U6 | P2 | Le rappel « Open this tab from your own bookmark » est juste mais arrive comme un paragraphe gris ; il mérite un encadré d'information, une fois, masquable. | `approvals.tsx` |

### 1.2 Appareils et confiance

| # | Sév. | Constat | Où |
| --- | --- | --- | --- |
| U7 | P0 | Le niveau d'accès se change par un `<select>` directement dans la ligne, sans confirmation. Passer un appareil de « Unattended assistant » à « Everything » est un clic accidentel. | `app/config/tabs/devices.tsx` |
| U8 | P0 | Dans le détail d'un appareil `assist` avec une liste d'outils, le bloc de portée affiche « All connectors (full access) » coché. C'est faux et alarmant. | `devices.tsx` |
| U9 | P1 | « Not seen yet / last seen never » dans la ligne, « Last call: 9:24 AM » dans le détail. La ligne lit les compteurs de limite de débit (désactivés par défaut), le détail lit l'audit. | `src/core/devices.ts` (`getLastSeenAt`), `device-agent-summary.tsx` |
| U10 | P1 | « Allowed tools: 67 listed » sans moyen de voir ni modifier la liste après la création. | `device-agent-summary.tsx` |
| U11 | P1 | La création du chief of staff se fait en deux temps, « Prepare » puis « Create », avec un bouton Create grisé sans explication. Rien ne dit ensuite quoi faire du jeton (copier, ouvrir le kit, `docs/CHIEF-OF-STAFF.md`). | `device-preset-modal.tsx` |
| U12 | P2 | Le premier appareil s'appelle « unnamed », puis « Unnamed client (a0a8c523) » dans l'Overview et « AI client a0a8c523 » dans la carte Profil. Trois façons de nommer la même chose, dont deux avec un identifiant technique. | `overview.tsx`, `devices.tsx` |
| U13 | P2 | Vocabulaire du budget : « App changes » pour les effets `external`, « Web / paid calls » pour `egress`. Les libellés ne correspondent ni au CDC ni aux refus que reçoit l'agent. Un glossaire unique manque. | `device-agent-summary.tsx` |

### 1.3 Propositions et mémoire

| # | Sév. | Constat | Où |
| --- | --- | --- | --- |
| U14 | P1 | La date d'un fait est dupliquée : `(source: Telegram, 2026-11-29, 2026-11-29)`. La source contient déjà une date et le format en ajoute une. | `src/connectors/memory/lib/format.ts` |
| U15 | P1 | Une proposition de profil montre le profil entier, puis les ajouts. Pour un ajout de deux lignes, il faut chercher le vert en bas. Montrer d'abord ce qui change, puis le contexte replié. | `app/config/tabs/proposals.tsx` |
| U16 | P1 | Un fait proposé est affiché trois fois : ligne « Fact », note entière, ligne ajoutée. Une seule suffit, plus le voisinage. | `proposals.tsx` |
| U17 | P2 | Deux rangées de filtres collées (type et état) avec le même style de bouton actif : on ne voit pas qu'il s'agit de deux filtres indépendants. | `proposals.tsx` |
| U18 | P2 | Thème sombre : seuls quelques composants (diff des propositions) suivent `prefers-color-scheme`. Le reste du dashboard reste clair. Résultat : des lignes ajoutées vert-de-gris à faible contraste sur fond clair. | `proposals.tsx`, `app/globals.css` |
| U19 | P2 | L'onglet Memory affiche les faits en pastilles (« Cartelis 1 ») sans pouvoir les lire sur place, et ne distingue pas les notes écrites par un assistant (`Agents/`) des autres. | `app/config/tabs/memory.tsx` |

### 1.4 Overview et navigation

| # | Sév. | Constat | Où |
| --- | --- | --- | --- |
| U20 | P1 | L'Overview raconte encore « skills, profil, mémoire » et un parcours de démarrage tourné vers Claude. Rien sur l'assistant : est-il vivant, qu'a-t-il fait aujourd'hui, qu'attend-il de moi. | `overview.tsx` |
| U21 | P1 | La moitié basse de l'Overview est de la technique serveur (santé des connecteurs, version, URL MCP, appels récents). Elle a sa place dans Health ou Advanced. | `overview.tsx` |
| U22 | P1 | Incohérence d'état : GitHub « Active » dans Connectors, point rouge et « Degraded » dans la santé. Le statut ne dit pas ce qui ne va pas. | `connectors.tsx`, `connector-health.tsx` |
| U23 | P2 | Le graphe « Last 8 weeks » occupe une bande entière pour afficher sept traits vides. | `overview.tsx` |
| U24 | P2 | Connectors : aucune indication de ce qu'un assistant pourra en faire (lecture seule, sous validation, interdit). C'est pourtant la question qu'on se pose en branchant Google pour le chief of staff. | `connectors.tsx` |
| U25 | P2 | Skills : cinq boutons d'action au même niveau (Compose, Import, From URL, Export all, New skill) et une pastille « Live » sur chaque ligne, qui n'apporte rien quand tout est live. | `skills.tsx` |

### 1.5 Identité visuelle et entrée

| # | Sév. | Constat | Où |
| --- | --- | --- | --- |
| U26 | P1 | Deux identités : l'écran de connexion est orange avec l'emoji kebab, le dashboard est bleu avec un logo sur fond noir. On a l'impression de changer de produit après s'être connecté. | `app/page.tsx` (connexion), `app/config` |
| U27 | P2 | Le champ du jeton admin suggère `kebab-mcp_...`, un format qui ne correspond à aucun jeton émis. | écran de connexion |

### 1.6 Accessibilité (axe-core, WCAG 2 AA)

| # | Sév. | Constat | Où |
| --- | --- | --- | --- |
| U28 | P1 | Contraste insuffisant des pastilles vertes de santé (4,09:1 pour 11 px ; 4,5:1 requis), 8 occurrences. | `connector-health.tsx` |
| U29 | P1 | Lien dans un texte distingué seulement par la couleur (1,15:1 avec le texte voisin), 2 occurrences. | `app/config/tabs/settings.tsx` |
| U30 | P1 | `aria-controls="settings-panel"` pointe vers un élément inexistant. | `settings.tsx` |

Rien d'autre n'est remonté sur les 10 onglets scannés.

## 2. Ce que je propose

Trois chantiers, dans l'ordre. Le premier est petit et corrige tout ce qui trompe.

### Chantier 1 — Corriger ce qui trompe (P0, petit)

- **Compteurs dans la navigation** (U1) : pastille du nombre en attente sur Proposals et Approvals, et dans le titre de l'onglet du navigateur (`(2) Kebab House`).
- **Approvals mobile** (U2) : l'activité passe en liste de cartes sous 640 px ; identifiants tronqués au milieu (`prp_c93a…2dc`).
- **Changer le niveau d'accès demande une confirmation** (U7) : le `select` de la ligne devient un badge ; le changement se fait dans le détail, avec une confirmation qui dit ce que l'appareil pourra faire de plus.
- **Bloc de portée juste** (U8) : pour un appareil avec une liste d'outils, afficher « Selected tools (67) » et non « All connectors (full access) ».
- **Une seule source pour « dernière activité »** (U9) : l'audit quand il existe, sinon les compteurs.
- **Date des faits** (U14) et **trois correctifs d'accessibilité** (U28–U30).

### Chantier 2 — Une boîte de réception du propriétaire (P1, moyen)

Fusionner ce qui attend une décision en un seul endroit, **Inbox**, en tête de navigation :

- une liste unique, triée par date : envois à valider, propositions de profil, de faits, de skills ;
- chaque élément en carte : qui demande, quoi, pourquoi (source), ce qui change en premier (diff replié par défaut, U15–U16), deux boutons ;
- les faits sans conflit se valident par lot ;
- l'onglet Approvals redevient le **journal d'activité** de chaque assistant (U3), avec des liens vers les éléments (U4) et des issues justes : « Proposed », « Waiting for you », « Refused » au lieu de « Done » (U5).

C'est le geste quotidien du chief of staff. Il doit tenir sur un écran de téléphone.

### Chantier 3 — Un Overview tourné vers l'assistant (P1, moyen)

- En haut, **une carte par assistant** : en ligne ou non, dernier appel, actions du jour, ce qui l'attend (lien vers Inbox), budget du jour.
- Puis l'état du brain : profil, faits, skills, avec ce qui a changé cette semaine et qui l'a changé (nom de l'appareil, jamais son identifiant, U12).
- La section serveur part dans Health (U21) ; le statut d'un connecteur dit pourquoi il est dégradé (U22).
- Dans Connectors, une ligne « Pour un assistant : lecture seule / sous validation / non disponible » par connecteur (U24).
- La création du chief of staff devient un assistant en trois étapes (U11) : nom et outils, puis le jeton à copier une seule fois, puis « Étape suivante : déployer le kit » avec le lien vers la recette.

### En continu (P2)

Une seule identité visuelle entre connexion et dashboard (U26), un thème sombre complet ou aucun (U18), un glossaire unique des niveaux et des effets (U13), et l'allègement des barres d'actions (U25).

## 3. Ce qui fonctionne et qu'il faut garder

- La navigation par groupes (« Your hub », « Connections », « Activity », « Advanced ») est claire.
- Les sous-titres d'onglet disent à quoi sert l'écran en une phrase.
- Le texte des agents est rendu en texte brut, avec la source « claimed by the agent » : bon réflexe de confiance, à garder dans l'Inbox.
- Le budget du jour en cinq tuiles est lisible.
- Les états vides (« Nothing to approve », « No API connections yet ») sont explicites.

## 4. Limites

- Pas de test avec des utilisateurs ; les priorités sont un jugement.
- Les pages publiques `/welcome` et `/deploy`, et la landing, ont été capturées mais pas auditées en détail : l'instance est privée par défaut et `/` affiche la connexion.
- Le scan axe ne couvre que ce qui est rendu au chargement de chaque onglet, pas les fenêtres ni les états dépliés.
