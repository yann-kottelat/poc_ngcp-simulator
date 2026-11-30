# ngcp-sqlserver-migration

Copies a simulator SQLite database (`backend/ngcp-store.sqlite3`, the store used until 2026-11-30) into the
simulator's SQL Server database (`ngcp_simulator`, same server as the booking engine), then compares every row and
every value.

Since 2026-11-30 the simulator itself runs on SQL Server. Use this tool to bring over the last SQLite data
(`--recreate` the first time after updating), or to rebuild the database from a SQLite file later.

## Run

On your PC, with the VPN / company network connected (the server is 10.105.0.4). **Stop the simulator first.**

```powershell
cd "C:\Users\yann.kottelat\NextGen  Claude\ngcp-structure-simulator\tools\sqlserver-migration"
dotnet run -- --recreate
```

Connection: the simulator's own `backend\.env` (NGCP_DB_SERVER / NGCP_DB_NAME / NGCP_DB_USER / NGCP_DB_PASSWORD).
If it has no login, `..\..\..\BookingEngine\.env` (`BOOKING_DB_CONNECTION`) with the database `ngcp_simulator`.
The booking engine's database (`HapioEngine`) is never written to.

What it does:

1. Creates the database `ngcp_simulator` if it does not exist.
2. Creates the tables from `backend\Database\schema.sql` — the same file the simulator uses — on an empty database.
3. Copies all tables in one transaction, reading SQLite as one consistent snapshot. If anything fails, everything
   is rolled back.
4. Verifies: same rows, same values, table by table. Exit code 0 only if everything is identical.

## Options

| Option | |
|---|---|
| `--recreate` | Drop all the simulator's tables, create them again from `schema.sql`, copy, verify. Use it after a schema change (e.g. 2026-11-30: `ngcp_language.row_order`). |
| `--replace` | Keep the tables, wipe their rows and copy again. |
| `--verify` | Change nothing, only compare SQLite with SQL Server. |
| `--database <name>` | Another database name (default `ngcp_simulator`). |
| `--sqlite <file>` | Another SQLite file (default `..\..\backend\ngcp-store.sqlite3`). |
| `--connection "<conn>"` | Another server/login (or set `NGCP_SQLSERVER_CONNECTION`). |

Without `--recreate`/`--replace` the tool refuses to touch a database that already holds data.

## If it fails

- **Error 262 (CREATE DATABASE permission denied)**: your login cannot create databases. Ask the server admin to
  create `ngcp_simulator` and give your login `db_owner` on it, then run the tool again.
- **Server not reachable**: connect the VPN.
- **"schema.sql is behind the SQLite file"**: the SQLite file has a table or column `schema.sql` does not know.

## Schema notes

`backend\Database\schema.sql` mirrors the former SQLite schema one to one (same tables, columns, keys, checks and
rules); the differences SQL Server forces are listed at the top of the file. Two to know when querying by hand:

- Text compares case-sensitively, as in SQLite; `short_name`, colour `name` and colour `alias` compare
  case-insensitively (they were `COLLATE NOCASE`).
- Some indexes use computed columns or filters, so a manual session needs `SET QUOTED_IDENTIFIER ON` to write
  (SSMS and the app have it on by default; `sqlcmd` needs `-I`).

Not migrated: `backend/ngcp-store.json` (connections with passwords, and the old wizard countries/lounges) — it is
not part of the SQLite database and the simulator still uses it.
