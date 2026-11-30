---
date: 2026-10-21
tags: [retro, engineering]
---
# Rétrospective du sprint 42

## Ce qui a bien marché

L'équipe a livré la nouvelle page de facturation avec deux jours d'avance. Les revues de code se font maintenant en moins de vingt-quatre heures, grâce à la règle « une revue avant de commencer une nouvelle tâche ». Le passage à des tests de bout en bout sur Playwright a déjà attrapé deux régressions avant la mise en production.

## Ce qui n'a pas marché

Les tests instables ont coûté beaucoup de temps : sur les dix derniers jours, la CI a échoué 37 fois sans vraie raison. Un déploiement du vendredi soir a cassé l'envoi des factures pendant tout le week-end, et personne n'était d'astreinte. Plusieurs personnes se plaignent des réunions trop nombreuses le lundi matin.

## Décisions de l'équipe

1. Plus aucun déploiement en production le vendredi après 14 heures.
2. Une astreinte tournante est mise en place, une semaine chacun, avec une prime de 150 euros par semaine.
3. Les tests instables sont mis en quarantaine automatiquement après deux échecs aléatoires, et un ticket est créé.
4. La réunion d'équipe du lundi passe à 30 minutes, et le point produit devient asynchrone sur Slack.

## Humeur

Note moyenne de l'équipe : 3,6 sur 5. Fatigue générale liée au lancement de la facturation.
