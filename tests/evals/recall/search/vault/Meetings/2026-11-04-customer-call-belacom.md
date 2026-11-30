---
date: 2026-11-04
tags: [customer, belacom]
---
# Customer call — Belacom

With: Hannah Schulz (IT director, Belacom), Jonas (procurement), Kenji, me.

## Context

Belacom is our largest customer: 240 seats today, about 17% of revenue. The contract renews on April 30, 2027. Hannah wants to extend to 300 seats next year, if two conditions are met.

## Their requests

- **Single sign-on with Okta.** Today their employees log in with Google accounts, and their security team wants everything behind Okta with SCIM provisioning by the end of January.
- **Latency.** Their offices in Munich see dashboards taking six to eight seconds to load in the morning. Kenji suspects the cold start of the reporting service and a missing index on the events table.
- **Invoices in their procurement portal (Coupa)** instead of PDF by email.

## Commercial points

Jonas asked for a 15% discount for the extension to 300 seats and a three-year commitment. I said we could discuss 10% with a two-year commitment. He also mentioned that a competitor, Tablio, approached them in September.

## Next steps

- Kenji: investigate the Munich latency and send a report before November 15.
- Me: send a quote for 300 seats with Okta SSO included, and a timeline for SCIM.
- Follow-up call scheduled on November 26.
