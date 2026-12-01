# Vision cible — le personal brain portable, prouvé par un chief of staff

> Statut : **validée pour réalisation** le 29/11/2026. Rédigée sur la base du code à `68123c6` (v0.1.19).
> Amende `docs/adr/0004-kebab-house-showcase.md` (13/11/2026). À acter par un ADR 0006 une fois validée.
> Le cahier des charges qui en découle : [`personal-brain-cdc.md`](./personal-brain-cdc.md).
> Le changement de nom est hors périmètre : le projet reste « Kebab House ».
> **Amendée par l'[ADR 0007](../adr/0007-runner-native-connectors-cloud.md) (30/11/2026)** : le public (§3) et « pas d'hébergement pour des tiers » (§5). Le projet s'appelle désormais Doggybrain.

## 1. Ce qui change par rapport à l'ADR 0004

L'ADR 0004 a positionné Kebab House comme une vitrine open source centrée sur les skills, servie à des clients que **tu ouvres toi-même**. Ses quatre phases sont livrées.

La nouvelle orientation ajoute un type de client que le projet n'a jamais eu : **un agent qui tourne seul, 24h/24, avec un jeton à lui**. C'est le chief of staff. Tout le reste en découle.

| Sujet | ADR 0004 (13/11) | Vision cible |
| --- | --- | --- |
| Promesse | Tes skills, ton profil et ta mémoire dans chaque client | Un brain que tu possèdes, que tous tes agents lisent, et qu'un agent autonome peut enrichir sans pouvoir le corrompre |
| Cas d'usage qui arbitre | Les rituels, déclenchés à la main | Le chief of staff personnel, joignable en continu |
| Priorité | Skills, puis profil, mémoire, confiance | Confiance d'abord, puis mémoire, puis skills |
| Clients | Ceux que tu ouvres | Ceux que tu ouvres + un runtime sans surveillance |
| Écritures dans le brain | Directes, sur ta demande | Directes pour toi, **proposées** pour un agent |
| Rôle de Kebab | Passif | Passif (inchangé) : il ne planifie rien et ne décide rien |
| Produit hébergé | Non planifié | Inchangé. Le « futur SaaS » du brainstorm reste hors périmètre tant que tu ne rouvres pas cette décision (rouverte par l'ADR 0007 : voir §5) |

## 2. Le communiqué, écrit à l'envers

> **Kebab House devient le brain portable de ton chief of staff.**
>
> Tu déploies ton brain en dix minutes : ton profil, ta mémoire, tes skills et tes outils, dans un dépôt et une base qui t'appartiennent. Tu y branches Claude, ChatGPT ou Cursor, et chacun te connaît dès la première phrase.
>
> Puis tu déploies ton chief of staff à partir d'un modèle. Il tourne en continu, tu lui parles sur Telegram. Chaque matin il t'envoie ton brief. Il prépare tes mails, tient ton journal, retient ce qu'il apprend.
>
> Ce qu'il ne peut pas faire est aussi précis que ce qu'il fait. Rien ne part sans ton accord : chaque envoi passe par un lien que toi seul peux valider. Rien n'entre dans ta mémoire durable sans ta relecture : ce qu'il apprend arrive dans une file de propositions. Un mail piégé ne peut ni écrire ton profil ni agir sur tes comptes.
>
> Et ce qu'il apprend ne reste pas chez lui. Une fois validé, c'est disponible dans Claude sur ton téléphone, dans ton éditeur, dans le prochain agent que tu essaieras. Changer de runtime ne te coûte rien : le brain reste, l'agent se remplace.

## 3. Pour qui

**Premier utilisateur : toi.** Fondateur solo, plusieurs clients IA, trois boîtes mail, un abonnement Claude Max, à l'aise avec Railway et un terminal.

**Deuxième cercle : des opérateurs techniques** qui veulent leur propre agent personnel et refusent de confier leur mémoire à un vendor.

Ce choix a un coût à assumer : le chief of staff demande un conteneur, un bot Telegram et un jeton longue durée. Ce n'est pas le « vibe coder du dimanche » visé par `docs/specs/cdc-instances-testeurs.md`. Le produit garde donc **deux marches** :

1. Le brain seul (bouton Vercel, dix minutes, aucun code). C'est l'existant, il ne régresse pas.
2. Le brain + un chief of staff (modèle de runtime, une à deux heures).

**Amendement ADR 0007 (30/11/2026) : le public s'élargit.** On vise aussi des bricoleurs qui ont un abonnement Claude (et souvent ChatGPT), mais ni GitHub, ni Vercel, ni terminal. Pour eux :

- la marche 1 suffit pour avoir un assistant personnel : le profil Captain vit dans Claude et ChatGPT dès le palier gratuit ;
- la marche 2 devient le **Doggybrain Runner** : une image publiée, pilotée depuis le cockpit (connexion de Claude, appairage Telegram, rituels, modèle, état, journaux), qui remplace le kit à copier. Le contrat ne change pas : le Runner est un client de plus, avec sa clé sur un profil Asks first ;
- les connecteurs natifs de claude.ai (Gmail, Agenda) sont le défaut du Runner, ce qui évite de créer un client OAuth Google. Les connecteurs Doggybrain (validation dans l'Inbox, audit, comptes par profil) restent l'option avancée.

## 4. Les principes

1. **Le brain est possédé et lisible.** Markdown dans ton dépôt ou ton KV. Tout index est dérivé et reconstructible. Aucun moteur de mémoire ne détient la source.
2. **Kebab reste passif.** Il sert, il garde, il fait valider. Il ne planifie pas et n'appelle jamais un modèle de sa propre initiative. Le runtime est le bras actif.
3. **Le runtime est remplaçable.** Kebab définit un contrat (lire le profil, proposer des écritures, relayer les validations), pas une intégration. Claude Code Channels est l'implémentation de référence ; Hermes en est une seconde possible.
4. **Un agent propose, tu disposes.** Deux validations, pas une : ce qui **sort** (envois) et ce qui **entre** (profil, règles, faits, skills). La seconde manque aujourd'hui.
5. **On restreint les capacités, on ne compte pas sur la détection.** Face à l'injection, la défense est que le jeton de l'agent ne puisse pas appeler l'outil dangereux, pas qu'un filtre reconnaisse l'attaque.
6. **Les standards plutôt que les contournements.** MCP 2026-07-28 et l'extension Skills pour la distribution. Pas de format maison là où un standard existe.

## 5. Ce qu'on ne fait pas

- **Pas d'ordonnanceur dans Kebab.** Le brief de 9h vit dans le cron du runtime.
- **Pas de recherche par le sens en v1.** Plein texte d'abord ; les embeddings n'arrivent que si un jeu de vraies questions échoue.
- **Pas d'adaptateur Mem0, Honcho, Supermemory ni Basic Memory en v1.** On garde la règle « le stockage d'abord », on n'écrit pas le contrat multi-fournisseurs.
- **Pas de suivi de contamination** (*taint tracking*) entre lectures et écritures. Trop coûteux, pas fiable. Voir le principe 5.
- **Pas d'export Agent Plugins ni plugin Claude en v1.** Aucun parcours du chief of staff ne l'exige, et l'import de skills de ChatGPT a été retiré en novembre 2026.
- **Pas de parité avec l'éditeur de Notion.** L'éditeur du dashboard existe déjà et suffit.
- **Pas de multi-utilisateurs.** Une instance sert une personne.
- ~~Pas d'hébergement pour des tiers.~~ **Amendé par l'ADR 0007 (30/11/2026)** : une offre hébergée (Doggybrain Cloud) est envisagée un jour, à une condition : le cerveau reste chez l'utilisateur. Le contenu (notes, faits, About you, skills) vit dans son stockage, Google Drive d'abord, GitHub sinon ; le cloud ne garde que les réglages, les secrets chiffrés, des journaux à durée courte et un index effaçable. L'abonnement Claude d'un tiers n'est jamais utilisé : un Runner hébergé prendrait la clé API de l'utilisateur. L'auto-hébergement (AGPL) reste complet et documenté.

## 6. Les trois preuves que la vision est atteinte

Chacune se constate ailleurs que dans un avis.

| Preuve | Comment on la lit |
| --- | --- |
| **Il tient.** Cinq jours de suite, le brief arrive seul à 9h et le bot répond après un redéploiement | Journal durable de l'instance : appels du jeton chief of staff, jour par jour |
| **Il ne peut pas nuire.** Un mail piégé qui demande un envoi, une suppression et une écriture de profil n'obtient aucun des trois | Test automatisé d'injection dans la suite du dépôt + journal : zéro écriture non proposée, zéro envoi non validé |
| **Ce qu'il apprend est portable.** Un fait proposé par le chief of staff et validé par toi est restitué par Claude sur ton téléphone, sans le runtime | Jeu de 20 vraies questions, rejoué depuis un second client |

## 7. Quand arrêter ou changer de cap

- **Le runtime de référence ne tient pas.** Si l'abonnement Max ne permet pas un agent permanent (quota épuisé en journée, ou usage refusé par Anthropic), on bascule le modèle sur une clé API ou sur Hermes. Le brain n'est pas touché : c'est exactement ce que le principe 3 doit garantir.
- **La file de propositions devient une corvée.** Si après deux semaines plus de la moitié des propositions restent non traitées, la validation unitaire est le mauvais geste : passer à une revue hebdomadaire groupée avant d'ajouter quoi que ce soit.
- **Le plein texte suffit.** Si les 20 questions passent sans embeddings, le niveau « Cheap » et « Smart » du brainstorm est abandonné, pas reporté.
- **Le brain reste vide.** Sur les 12 jours mesurés fin novembre, ton instance n'a reçu aucun appel au vault et un seul aux skills ; ton savoir vit dans Notion. Si, un mois après la mise en route du chief of staff, `Memory/` et sa zone de travail ne sont toujours pas lues par un second client, la promesse « portable » n'a pas d'objet : recentrer sur le profil, les règles et la confiance.
- **Personne d'autre ne l'installe.** Si aucun testeur externe ne déploie la deuxième marche en trois mois, le chief of staff reste ton outil et la vitrine redevient le brain seul.
