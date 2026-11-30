# Atlas — database migration

Atlas is the project to move our analytics store from MongoDB to PostgreSQL 16. Kenji leads it. Target date: March 15, 2027. Budget: 40,000 euros including the consultant from Crunchy Data. We chose PostgreSQL for its JSONB support, row-level security and because the team already knows it. The migration runs table by table with dual writes for two weeks, then a cut-over on a Sunday night. Rollback plan: keep MongoDB read-only for one month.
