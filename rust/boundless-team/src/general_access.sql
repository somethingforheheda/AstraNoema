-- Ordinary page URLs opt in independently of published URLs. Existing sites
-- start with no page grants. Both channels use the same visitor projection.
CREATE TABLE IF NOT EXISTS web_links (
 id TEXT PRIMARY KEY, hash TEXT UNIQUE, creator TEXT, pid TEXT UNIQUE, role INTEGER NOT NULL CHECK(role=1),
 children INTEGER NOT NULL CHECK(children=0), records INTEGER NOT NULL CHECK(records IN (0,1)),
 uploads INTEGER NOT NULL CHECK(uploads=0), expires INTEGER, created INTEGER, url BLOB);
CREATE VIEW IF NOT EXISTS access_links AS
 SELECT *, 0 AS general FROM links UNION ALL SELECT *, 1 AS general FROM web_links;
