# 2026-11-30 — The simulator runs on SQL Server (database `ngcp_simulator`)

Yann: "migrate the non disabled tabs and general calls from sqlite to the new sql database", then "put the credential
for the SQL server in a .env file. Create a default one as well (the default one will be in github)".

## What changed
- **Every table that was in `backend/ngcp-store.sqlite3` is now read and written in SQL Server** (`ngcp_simulator`,
  same server as the booking engine): reference data (countries, currencies, languages, tcPOS known countries,
  State-required countries), the cross-system link tables, the Odoo → Medusa sync state, the Odoo outbox inbox and
  push log, and all UC-S-60 tables. There is no SQLite left in the backend — the code behind the greyed-out tcPOS tabs
  was converted too (it shares the same tables), so re-enabling a tab needs nothing else.
- `ngcp-store.json` is unchanged: connections, wizard countries/lounges, archive lists stay there.
- **Credentials**: `backend/.env` (git-ignored, never committed) — `NGCP_DB_SERVER`, `NGCP_DB_NAME`, `NGCP_DB_USER`,
  `NGCP_DB_PASSWORD`, `NGCP_DB_TRUST_SERVER_CERTIFICATE`, or one `NGCP_SQLSERVER_CONNECTION`. The committed default
  is `backend/.env.example` (server and database filled in, login empty). An environment variable overrides the file.
  Without a login the backend stops at startup with a message saying which file to fill in.
- **Schema**: `backend/Database/schema.sql` — one file for the simulator and for `tools/sqlserver-migration` (moved there
  from the tool folder). New column `ngcp_language.row_order` keeps the language order SQLite gave by insertion.
- **Startup** (`backend/Database/NgcpDb.cs`): on an empty database the tables are created from schema.sql; reference
  data is seeded as before; `READ_COMMITTED_SNAPSHOT` is switched on (readers never wait for writers, as with SQLite);
  a lock wait over 30 s fails instead of hanging; SQL Server 2017 or newer is required (STRING_AGG).
- The banner at startup shows the server and database instead of the SQLite path.
- SQL rewritten where SQLite and SQL Server differ: upserts (`ON CONFLICT`, `INSERT OR IGNORE/REPLACE`), `LIMIT`,
  `GROUP_CONCAT` (now `STRING_AGG`, ordered by name — before, the order was whatever SQLite returned), `||`,
  `IFNULL`, `COLLATE NOCASE`, `COUNT(*) FILTER`, `rowid`, the reserved word `cursor`, schema PRAGMAs. All schema
  creation/upgrade code for SQLite and the one-off JSON → SQLite imports were removed (done long ago).
- Errors: duplicate/foreign-key checks use SQL Server error numbers; trigger errors keep the same texts.
- `InvariantGlobalization` is now off (SqlClient requires it); the app forces the invariant culture at startup so
  numbers, dates and sorting behave as before.
- `tools/sqlserver-migration`: new `--recreate`; reads the login from `backend/.env` first.

## Switching over (once)
1. Fill in `backend/.env` (done on Yann's PC from the booking engine's login).
2. Stop the simulator, then refresh the SQL Server copy from the latest SQLite file — it changed after the first
   migration (27.11): `cd tools\sqlserver-migration; dotnet run -- --recreate`.
3. `dotnet run` in `backend` as usual. `ngcp-store.sqlite3` is no longer used; keep it as a backup.

## Tested (cloud: SQL Server 2022 in Docker + an Odoo JSON-2 mock)
- Differential test: the same 140-call API session (every read endpoint of the enabled tabs, reference-data writes,
  all link tables, UC-S-60 lounges/floors/rooms/colours/fleet with Odoo writes and read-back, error cases, Odoo outbox
  push with signature, inbox, sync run) against the old SQLite build and the new SQL Server build: identical
  responses (only differences: generated ids, and two lists ordered by a tied name) and identical database end state
  (every table, row and value, ids/timestamps masked).
- All 232 SQL statements compiled against the SQL Server schema (sp_describe_undeclared_parameters).
- Empty database → tables + seeds (249 countries, 165 currencies, 29 languages, 4 resource types, sync settings).
- Database migrated before row_order existed → column added at startup.
- Missing .env → clear startup message.
