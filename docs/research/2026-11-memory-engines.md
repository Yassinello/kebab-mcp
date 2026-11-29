# Moteurs de mémoire « à la Mem0 » : construire dans Kebab ou brancher un tiers ?

> Recherche du 29/11/2026. Complète [`../specs/memoire-cdc.md`](../specs/memoire-cdc.md) (MSR-00 à MSR-06) et le lot C de [`../specs/personal-brain-cdc.md`](../specs/personal-brain-cdc.md).
> Méthode : sources primaires quand le réseau le permettait (dépôts GitHub des produits et de leur documentation, PyPI, npm). Les sites des éditeurs étaient bloqués par le proxy : leurs pages de prix n'ont été lues qu'au travers d'extraits de recherche, marqués **(rech.)**. Ce qui n'a pas pu être vérifié est marqué **(nv)** et listé au §5.

## 0. En bref

1. Kebab ne voit que des appels d'outils. Sur les quatre familles de capacités d'un Mem0, la **recherche** est celle qui manque et qu'il peut entièrement porter. La **consolidation** se fait à moitié dans Kebab, sans LLM, et pour l'autre moitié par un agent qui propose. L'**extraction** et le **modèle de l'utilisateur** reviennent à l'agent qui détient les conversations (Captain).
2. Découverte qui change MSR-02a : **Upstash Vector n'héberge plus qu'un seul modèle dense, `openai/text-embedding-3-small`**. Les modèles BGE, dont `bge-m3`, ne sont plus proposés pour les nouveaux index, et le BM25 intégré ne traite que l'anglais. Le modèle multilingue gratuit le plus simple à appeler se trouve chez **Cloudflare Workers AI** (`@cf/baai/bge-m3`). Son allocation gratuite dépasse de loin nos volumes.
3. Les tiers sont instables : Mem0 a retiré le graphe de l'open source et a passé son offre gratuite en BYOK le 26/10/2026. L'app grand public de Supermemory a fermé le 09/09/2026. Zep a abandonné sa Community Edition et vise désormais les entreprises. L'API V1 de Letta est archivée.
4. **Recommandation : construire l'architecture A** (mots-clés existants + vecteurs bge-m3 dans Upstash Vector + fusion RRF dans Kebab). Coût : 0 € à notre échelle. Ensuite **B** (revue hebdomadaire par Captain, sous forme de propositions). On garde **C** (adaptateur Mem0) comme témoin de mesure, pas comme cible. On écarte **D**.

## 1. Les capacités qui comptent ici

| Famille | Capacités | Utilisable par Kebab (appels d'outils seulement) | Alimentable plus tard par Captain (journaux de conversation) |
| --- | --- | --- | --- |
| **(a) Capture / extraction** | Tirer des faits atomiques d'une conversation, en une passe (Mem0 depuis avril 2026) ou en tâche de fond (Honcho, LangMem) | **Non.** L'agent décide quoi retenir (`memory_remember`), et le gabarit `remember` lui apprend comment | **Oui.** Captain relit `journal/` et produit des propositions `fact` (lot B) |
| **(b) Consolidation** | Doublons exacts et proches ; contradictions ; oubli et décroissance ; validité dans le temps | **En partie, sans LLM** : doublon exact et `replaces` (déjà faits) ; quasi-doublons par similarité vectorielle, affichés au moment du `remember` ; bonus de récence et d'usage au classement (Mem0 le fait entre 0,3× et 1,5×) | **Contradictions et obsolescence** : il faut un LLM pour juger. Captain les propose, le propriétaire valide |
| **(c) Recherche** | Lexicale ; sémantique ; hybride ; par entité ou graphe ; temporelle | **Oui, entièrement.** Lexicale : existe. Sémantique et hybride : c'est le manque. Entité : les `[[liens]]` et le sujet du format Basic Memory donnent un graphe gratuit. Temporelle : analyser « la semaine dernière » et la comparer aux dates des faits | Non nécessaire |
| **(d) Modèle de l'utilisateur** | Représentation apprise (Honcho : « peers », conclusions) | **Non.** Le profil reste écrit à la main | **Oui.** Captain pourrait proposer des mises à jour du profil, ou alimenter un Honcho |

Conséquence : Mem0 vend surtout (a) et (b), que Kebab ne peut pas exploiter ou traite déjà par « l'agent propose, le propriétaire valide ». Reste (c), la partie la plus facile à construire.

## 2. Paysage (vérifié le 29/11/2026)

### 2.1 Moteurs de mémoire

Activité : date de la dernière version sur PyPI ou npm (vérifiée). Les étoiles GitHub n'ont pas pu être lues (API GitHub bloquée) : **(nv)** partout.

| Produit | Ce qu'il fait | Licence / auto-hébergement | Gratuit | Payant | Serverless | Lisibilité / enfermement | FR/EN | Maturité |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Mem0** OSS + Platform | Depuis le 14/04/2026 (SDK v2/v3) : extraction en **une passe, ajout seul** (« no UPDATE/DELETE »). Recherche hybride (vecteurs + BM25 + bonus d'entité), raisonnement temporel (13/05), décroissance (08/05). **Graphe retiré de l'OSS**, intégré à la plateforme et actif sur tous les plans (la vue graphe est réservée à Pro et Enterprise) | Apache-2.0. Le SDK TS OSS fonctionne dans le processus et accepte Upstash Vector et Vectorize comme stockages | Platform : 30 premiers jours à 10 000 ajouts et 1 000 recherches par mois. Ensuite, **clé LLM obligatoire (BYOK)** pour ajouter, avec 50 000 ajouts et 10 000 recherches par mois | Starter, Growth et Pro ne sont plus vendus. Paiement à l'usage, au tarif affiché dans le tableau de bord (nv). Coût LLM chez son propre fournisseur : **3,55 à 5,34 $ pour 1 000 ajouts**, selon Mem0 | OSS : oui, en bibliothèque. Platform : API | Base opaque ; ids à conserver pour l'oubli | BM25 du SDK TS **en anglais seulement** (racinisation Porter, mots vides NLTK). Sémantique : dépend du modèle d'embedding | v2.2.1 (PyPI) et v3.3.1 (npm), 25/09/2026 |
| **Supermemory** | API mémoire et RAG, profils, MCP | Dépôt MIT, mais le **code du serveur local n'est pas public**. Binaire « lite » gratuit jusqu'à 10 000 documents | Free : 5 $ de crédits par mois | Pro 19 $, Max 100 $, Scale 399 $ par mois. Ingestion de texte 0,005 $ par 1 000 tokens ; recherche 0,005 $ par 1 000 requêtes | API | Opaque | Embeddings locaux par défaut `bge-base-en-v1.5` (anglais) | SDK 5.1.2 (npm), 02/11/2026. **App grand public fermée le 09/09/2026** (rech., blog de l'éditeur) |
| **Zep / Graphiti** | Graphiti : graphe de connaissances **bi-temporel** (fenêtres de validité, invalidation des faits), recherche hybride. Zep : « enterprise context layer » | Graphiti Apache-2.0, à faire tourner avec Neo4j, FalkorDB, Neptune ou Relate (embarqué). **Zep CE abandonnée** : le dépôt `getzep/zep` ne contient plus que des exemples | Zep Cloud : 10 000 crédits par mois depuis juin 2026 (rech.) | Flex 125 $ et Flex Plus 375 $ par mois (rech.) | Non : service Python et base graphe | Graphe dans une base | OpenAI par défaut (nv) | graphiti-core 0.32.1, 24/11/2026 |
| **Letta** | Environnement d'exécution d'agents à mémoire (ex-MemGPT) | Apache-2.0. L'API V1 est archivée ; le code actif est `letta-code` | Free : 3 agents (rech.) | Pro 20 $ par mois (rech.) | Non | C'est un runtime d'agent, pas un moteur à brancher | (nv) | letta 0.34.12, 12/10/2026 |
| **Honcho** (Plastic Labs) | Modélise les « peers » à partir de flux de messages : conclusions, représentations, chat dialectique, recherche hybride | **AGPL-3.0**. Auto-hébergement = API + deriver + Postgres + Redis | (nv) | Ingestion 2 $ par million de tokens (rech., page d'accueil) | Non : il faut un worker en continu | Opaque | (nv) | 2.9.0, 10/11/2026 |
| **Cognee** | Graphe et vecteurs construits à partir de documents, ontologies | Apache-2.0. Tourne en local, sans clé, sur modèles CPU | Self-host gratuit. Cloud : 1 M de tokens (rech., FAQ) | Contradictoire (rech.) | Non (Python) | Graphe | (nv) | 1.6.11, 26/11/2026 |
| **Basic Memory** | **Même format Markdown que `Memory/`**. Index SQLite : plein texte + vecteurs (FastEmbed), rerank facultatif | **AGPL-3.0**, local | Local gratuit | Cloud 15 $ par mois (tarif bêta conservé ; prix normal 19 $) | Non (processus local) | **Markdown, aucun enfermement** | Modèle par défaut `bge-small-en-v1.5` (anglais) ; `paraphrase-multilingual-MiniLM-L12-v2` en option | 1.0.0, 29/10/2026 |
| **LangMem** | Primitives d'extraction et de consolidation pour LangGraph | MIT | — | — | Lié à LangGraph | Selon le stockage | (nv) | **0.0.30, 27/10/2025 : à l'arrêt** |
| **MemOS** (MemTensor) | « OS » mémoire, API cloud, plugins d'agents | Apache-2.0. Auto-hébergement = Neo4j + Qdrant | (nv) | (nv) | Non | Graphe | Annonce 88,83 sur LoCoMo (auto-déclaré) | MemoryOS 2.0.33, 03/09/2026 |

Benchmarks : Mem0 annonce 92,5 sur LoCoMo et 94,4 sur LongMemEval (scores de sa plateforme). Supermemory et MemOS se disent chacun premiers. Ces tests mesurent l'extraction depuis des conversations en anglais, pas notre cas.

### 2.2 Bases vectorielles « nues »

| Option | Gratuit (exact) | Payant | Embeddings intégrés | Serverless / remarques |
| --- | --- | --- | --- | --- |
| **Upstash Vector** | 10 000 requêtes et 10 000 mises à jour par jour ; **1 536 dimensions au maximum** ; 10 index par compte ; 200 M de « vecteurs × dimensions » (rech.) ; archivage après 30 jours d'inactivité (rech.) | Paiement à l'usage 0,40 $ pour 100 000 requêtes (rech.) ; stockage 0,25 $ par Go ; 3 072 dimensions | **Un seul modèle dense : `openai/text-embedding-3-small`** (1 536 dim.). Les BGE, `bge-m3` compris, ne sont plus disponibles pour les nouveaux index. Le **BM25 creux est en anglais seulement**. Prix de l'embedding hébergé : (nv) | REST, SDK `@upstash/vector` 1.2.6 (MIT, 24/11/2026). Index hybrides avec fusion RRF ou DBSF. Même fournisseur que notre KV |
| **Cloudflare Vectorize** | 30 M de dimensions interrogées par mois et **5 M de dimensions stockées**, soit environ 4 900 vecteurs à 1 024 dim. : **trop peu pour 10 000 faits** | 0,01 $ par million de dimensions interrogées et 0,05 $ par 100 M de dimensions stockées, avec l'offre Workers Paid (prix de l'abonnement : nv) | Via Workers AI | API HTTP ; 1 536 dimensions au maximum ; 10 Kio de métadonnées par vecteur |
| **Turso / libSQL** | 5 Go, 500 M de lignes lues et 10 M de lignes écrites par mois (rech.) | Developer 4,99 $ par mois (rech.) | Non | Colonnes `F32_BLOB`, `vector_top_k` (vérifié) ; « Turso rejoint Supabase » (rech., nv) |
| **Neon + pgvector** | 100 projets, 100 CU-heures et 1 Go par projet ; mise en veille après 5 min (démarrage à froid) | 0,106 $ par CU-heure (Launch) | Non | Disponibilité de pgvector non vérifiée ici, mais habituelle |
| **Supabase + pgvector** | 2 projets, 500 Mo par projet ; les projets gratuits peuvent être mis en pause (délai : nv) | Pro, 8 Go inclus | Non | — |
| **Qdrant Cloud** | 1 Go de RAM, 0,5 vCPU, 4 Go de disque (environ 1 M de vecteurs à 768 dim.) ; **suspendu après 1 semaine sans usage, supprimé après 4 semaines** | Standard (nv) | (nv) | Le risque de suspension ne convient pas à un usage personnel irrégulier |

### 2.3 Modèles d'embedding

| Modèle | Prix | Gratuit | Multilingue (signal) | Où l'exécuter |
| --- | --- | --- | --- | --- |
| OpenAI `text-embedding-3-small` | 0,02 $ par million de tokens (rech.) | — | MIRACL 44,0, contre 31,4 pour ada-002 (rech.) | API OpenAI, hébergé par Upstash, Vercel AI Gateway |
| **`bge-m3`** (BAAI, ouvert) | Workers AI : **0,012 $ par million de tokens** (1 075 neurones par million) | Workers AI : **10 000 neurones par jour**, soit environ 9 M de tokens par jour | Plus de 100 langues, 8 192 tokens, 1 024 dim. ; dense, creux et ColBERT (README officiel) | Workers AI (REST) ; plus chez Upstash |
| `qwen3-embedding-0.6b` | Workers AI 0,012 $ par million | Idem | Multilingue (nv) | Workers AI |
| `embeddinggemma-2` | Workers AI 0,0017 $ par million | Idem | Multimodal, 768 dim., ajouté le 08/10/2026 ; qualité en français : nv | Workers AI |
| Voyage `voyage-4` / `-lite` | 0,06 et 0,02 $ par million (rech.) | 200 M de tokens (rech.) | (nv) | API |
| Cohere `embed-v4.0` | 0,12 $ par million (rech.) | Clé d'essai gratuite, interdite en production (rech.) | Multilingue (nv) | API |
| Jina v5 | Environ 0,05 $ par million (rech.) | 10 M de tokens, non commercial (rech.) | (nv) | API |
| Mistral `mistral-embed` | 0,10 $ par million (rech.) | — | Éditeur européen ; qualité : nv | API |
| Google `gemini-embedding-001` | 0,15 $ par million (rech.) | Gratuit en limite basse : 1 000 requêtes par jour (rech., message de forum non daté) | (nv) | API |
| `multilingual-e5`, MiniLM multilingue | — | — | Multilingues | Local (Basic Memory, FastEmbed). Dans une fonction Vercel : taille du bundle et démarrage à froid à vérifier (nv) |

**Ordre de grandeur des volumes** : 10 000 faits × environ 30 tokens, plus 2 000 notes × environ 500 tokens, font environ 1,3 M de tokens à indexer une fois. C'est **0,03 $** chez OpenAI, et environ 1 400 neurones chez Workers AI, soit 14 % d'une seule journée gratuite. **L'embedding n'est pas un sujet de coût à notre échelle.** Les vrais critères sont la qualité FR↔EN, la confidentialité et le nombre de fournisseurs.

## 3. Construire ou acheter : quatre architectures

Elles partagent le contrat de moteur de MSR-01 : le Markdown est écrit d'abord, l'index ensuite, et tout se reconstruit avec `reindex()`.

### A. Hybride natif : mots-clés + vecteurs dans Upstash Vector, fusion RRF dans Kebab

- **Ce que ça apporte** : paraphrases, recherche FR↔EN et questions sans mot commun avec la réponse, c'est-à-dire tout le manque de `search-rank.ts`. L'**index dense** est créé avec une dimension personnalisée (1 024) ; les vecteurs `bge-m3` viennent de Workers AI en REST. **On n'utilise pas le BM25 d'Upstash** (anglais seulement) : on garde le classement FR/EN de Kebab et on fusionne les deux classements en RRF dans le code. Découpage : un fait par vecteur dans `Memory/`, un paragraphe par vecteur pour les notes. Métadonnées : chemin, zone, date, sujet. Le cloisonnement par zone de lecture est **toujours appliqué après coup dans Kebab**, avec une sur-sélection de k×3, même si un filtre côté Upstash existe. Repli sur les mots-clés si le moteur est indisponible (MSR-03).
- **Variante plus simple à mesurer en parallèle** : l'index Upstash avec le modèle hébergé `text-embedding-3-small`. Pas de second fournisseur, mais un modèle multilingue plus faible et le texte qui part chez OpenAI via Upstash.
- **Bonus sans LLM** : quasi-doublons affichés au `memory_remember` (les 5 faits les plus proches au sens des vecteurs) ; bonus d'entité par `[[liens]]` et sujet ; bonus de récence ; analyse des dates relatives dans la requête.
- **Effort : M.** Contrat de moteur, client REST, fournisseur d'embedding interchangeable, RRF, réindexation, écran.
- **Coût : 0 €** (offres gratuites d'Upstash Vector et de Workers AI).
- **Risques** : deux comptes, Upstash et Cloudflare ; l'archivage d'un index gratuit inactif (rech.), réparable par `reindex()` ; Upstash a déjà retiré des modèles une fois, d'où l'intérêt de générer nos vecteurs nous-mêmes.
- **Confidentialité** : le texte des notes part chez Cloudflare pour l'embedding. Les vecteurs et les métadonnées sont stockés chez Upstash, comme le KV aujourd'hui.

### B. A + consolidation par l'agent (revue hebdomadaire de Captain)

- **Ce que ça apporte** : contradictions (« habite Lyon » contre « habite Paris »), faits périmés, fusions et proposition de `replaces`. C'est ce que Mem0 a précisément **renvoyé à l'appelant** en avril 2026. Le rituel `chief-of-staff-review` interroge les grappes de faits proches (une requête par sujet) et produit des propositions, que le propriétaire valide dans la file du lot B.
- **Effort : S** une fois A livré : un gabarit de skill, éventuellement un outil de lecture `memory_neighbors`, et le type de proposition existant.
- **Coût : 0 € de plus** : le LLM est celui de l'abonnement de Captain.
- **Risques** : la file grossit si personne ne la traite (critère d'arrêt de la vision) ; les jugements du LLM sont faillibles, mais rien n'est écrit sans validation.
- **Confidentialité** : le fournisseur du LLM de Captain, qui reçoit déjà ces données.

### C. Adaptateur tiers (Mem0) derrière le contrat, Markdown toujours source

- **Ce que ça apporte** : le classement de Mem0 (vecteurs, BM25, entités, temps, décroissance) sans le construire. Deux formes : Platform, ou **SDK TS OSS dans la fonction Vercel**, avec Upstash Vector comme stockage et l'historique désactivé.
- **Effort : M** : synchronisation, correspondance des ids, oubli, réindexation (en partie identique à A).
- **Coût** : Platform gratuite seulement en BYOK. Pousser 10 000 faits avec extraction coûterait **environ 35 à 53 $** d'appels LLM au tarif annoncé par Mem0, puis quelques dollars par mois. L'ajout « brut » sans extraction (`infer: false`, présent dans le SDK OSS) est à vérifier pour Platform (nv). OSS : 0 € de plus, hors appels LLM d'extraction si on les active.
- **Risques** : beaucoup de changements en 2026 (graphe retiré de l'OSS, plans modifiés le 26/10, serveur MCP `mem0-mcp` archivé, pages OpenMemory redirigées vers l'accueil de la doc) ; **BM25 anglais seulement** dans le SDK TS ; des faits déjà atomiques et validés profitent peu de son extraction.
- **Confidentialité** : Mem0 et le fournisseur du LLM.

### D. Graphe temporel (Graphiti)

- **Ce que ça apporte** : la validité bi-temporelle et l'invalidation automatique des faits.
- **Effort : L.** Service Python, base graphe, LLM à chaque ingestion. Aucun hébergeur gratuit vérifié.
- **Coût** : de quelques € à quelques dizaines d'€ par mois (nv).
- **Jugement** : **disproportionné.** La validité temporelle s'obtient plus simplement avec `replaces` (l'historique est dans le vault), une date de validité facultative dans la ligne du fait et le classement temporel de A.

## 4. Recommandation, plan et mesure

**Construire A, puis B. Mesurer C sans s'y engager. Ne pas faire D.** Ce que Mem0 fait de mieux, l'extraction depuis les conversations, est hors de notre périmètre. Ce dont nous avons besoin, la recherche multilingue, coûte 0 € et tient en un lot M.

**Étapes**

1. **MSR-00 d'abord** : on mesure le moteur actuel sur le jeu difficile, sans rien changer.
2. **MSR-02a, tranché par les chiffres** : `bge-m3` via Workers AI contre `text-embedding-3-small` hébergé par Upstash, sur le même jeu. Si l'écart est inférieur à 3 points de rappel@5, on prend Upstash seul, pour n'avoir qu'un fournisseur.
3. **A** (MSR-01 à 04 et 06), avec les bonus sans LLM : quasi-doublons, entités par `[[liens]]`, récence, dates relatives.
4. **B** : gabarit `chief-of-staff-review` étendu à la consolidation, qui ne produit que des propositions.
5. **C** (MSR-05), mesuré à côté de A sur le même jeu, avec le SDK OSS pour rester à 0 €.

**Protocole de mesure** (prolonge `tests/evals/recall/`)

- **Jeu difficile** de 60 questions ou plus, en quatre catégories : paraphrases ; FR→EN et EN→FR ; aucun mot commun avec la note ; **négatives**, c'est-à-dire sans réponse dans le vault, pour mesurer les faux positifs au seuil de score retenu. On ajoute deux catégories temporelles : un fait remplacé ne doit pas passer devant le fait qui le remplace, et « avant ou après telle date ». S'y ajoutent les 20 vraies questions du propriétaire (mode instance).
- **Métriques** : rappel@5 et MRR par catégorie ; taux de faux positifs sur les négatives ; latence p50 et p95 mesurée depuis une fonction Vercel déployée (embedding de la requête + requête vectorielle + fusion) ; durée de `reindex()` complète ; coût par mois au volume réel.
- **Seuils (MSR-02)** : rappel@5 ≥ 0,85 et au moins 25 points de mieux que le moteur actuel ; on propose en plus p95 ≤ 800 ms, et au plus 20 % de faux positifs sur les négatives.

**Ce qui ferait passer à un tiers**

- A+B, une fois réglé, reste sous 0,85 de rappel@5, alors qu'un tiers fait au moins 10 points de mieux sur le même jeu, à moins de 5 € par mois, avec export complet et oubli par id.
- Ou bien on veut un **modèle de l'utilisateur appris des conversations** (famille d). Captain pourrait alors alimenter un Honcho, ce qui demande d'évaluer son hébergement : AGPL, worker en continu.
- Même dans ces cas, le tiers reste un index dérivé, branché derrière le contrat de moteur.

## 5. Sources (consultées le 29/11/2026)

Primaires (dépôts GitHub via raw.githubusercontent.com, PyPI, npm) :

- Upstash : `github.com/upstash/docs` — `vector/features/embeddingmodels.mdx`, `vector/features/hybridindexes.mdx`, `vector/features/sparseindexes.mdx`, `vector/overall/getstarted.mdx`, `vector/help/faq.mdx`, `vector/overall/changelog.mdx`
- Mem0 : `github.com/mem0ai/mem0` — `README.md`, `docs/migration/oss-v2-to-v3.mdx`, `docs/platform/features/graph-memory.mdx`, `docs/platform/pricing.mdx`, `docs/changelog/highlights.mdx`, `docs/docs.json` (redirections OpenMemory), `mem0-ts/src/oss/src/utils/factory.ts`, `.../memory/index.ts`, `.../utils/lemmatization.ts`
- Supermemory : `github.com/supermemoryai/supermemory` — `README.md`, `LICENSE`, `apps/docs/overview/billing.mdx`, `apps/docs/self-hosting/local-vs-enterprise.mdx`
- Graphiti et Zep : `github.com/getzep/graphiti/README.md`, `github.com/getzep/zep/README.md`
- Letta, Honcho, Cognee, Basic Memory, LangMem, MemOS : README de `letta-ai/letta`, `plastic-labs/honcho` (et `LICENSE`), `topoteretes/cognee`, `basicmachines-co/basic-memory` (et `docs/semantic-search.md`), `langchain-ai/langmem`, `MemTensor/MemOS`
- Cloudflare : `github.com/cloudflare/cloudflare-docs` — `vectorize/platform/pricing.mdx`, `vectorize/platform/limits.mdx`, `partials/vectorize/vectorize-pricing.mdx`, `workers-ai/platform/pricing.mdx`, `workers-ai-models/{bge-m3,qwen3-embedding-0.6b,embeddinggemma-2}.json`
- Neon : `github.com/neondatabase/website/content/docs/introduction/plans.md` ; Supabase : `apps/docs/content/guides/platform/billing-on-supabase.mdx`, `billing-faq.mdx` ; Qdrant : `qdrant/landing_page/.../cloud/create-cluster.md` ; Turso : `tursodatabase/turso-docs/features/ai-and-embeddings.mdx`
- BGE-M3 : `github.com/FlagOpen/FlagEmbedding/research/BGE_M3/README.md`
- Versions : `pypi.org/pypi/<paquet>/json`, `registry.npmjs.org/<paquet>`

Secondaires (extraits de moteur de recherche, sites éditeurs non joignables) : supermemory.ai/blog/an-update-to-supermemory ; getzep.com/pricing et pricingsaas.com (Zep) ; help.getzep.com/ce-deprecation-notice ; honcho.dev ; cognee.ai/faq ; docs.letta.com/pricing ; turso.tech/pricing ; docs.voyageai.com/pricing ; cohere.com/pricing ; developers.openai.com (text-embedding-3-small) ; vercel.com/ai-gateway/models/text-embedding-3-small (MIRACL) ; developers.googleblog.com (Gemini Embedding) ; agentdeals.dev (Upstash) ; github.com/mem0ai/mem0-mcp (archivé le 24/03/2026).

**Non vérifié**

- Toutes les pages de prix des éditeurs (upstash.com, mem0.ai, supermemory.ai, getzep.com, honcho.dev, cognee.ai, letta.com, turso.tech, qdrant.tech, OpenAI, Voyage, Cohere, Jina, Mistral, Google) : hôtes bloqués. Chiffres repris d'extraits de recherche, marqués (rech.).
- Upstash Vector : limite gratuite de 200 M de vecteurs × dimensions, archivage après inactivité, **prix de l'embedding hébergé**, filtrage par métadonnées.
- Date exacte du retrait de `bge-m3` chez Upstash (l'historique Git n'était pas lisible).
- Étoiles GitHub de tous les projets.
- Mem0 Platform : prise en charge de `infer: false` ; tarif de l'usage au-delà du gratuit.
- Qualité FR↔EN réelle des modèles : aucun benchmark français vérifié, d'où la mesure sur notre propre jeu.
- Fermeture du « company brain » Slack de Supermemory (témoignage d'un utilisateur) ; rapprochement de Turso et Supabase ; délai de pause des projets gratuits Supabase ; prix de l'offre Workers Paid ; faisabilité d'un modèle local dans une fonction Vercel.
