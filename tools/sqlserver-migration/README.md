# ngcp-sqlserver-migration

Copies the simulator's SQLite database (`backend/ngcp-store.sqlite3`) into a new SQL Server database on the
**same server as the booking engine**, then compares every row and every value.

The simulator itself still runs on SQLite. This tool only creates the SQL Server copy. Until the app is switched,
re-run it with `--replace` to refresh the copy (for example just before the switch).

## Run

On your PC, with the VPN / company network connected (the server is 10.105.0.4):

```powershell
cd "C:\Users\yann.kottelat\NextGen  Claude\ngcp-structure-simulator\tools\sqlserver-migration"
dotnet run
```

It reads the server and login from `..\..\..\BookingEngine\.env` (`BOOKING_DB_CONNECTION`) and uses the database
`ngcp_simulator`. The booking engine's database (`HapioEngine`) is never touched; the tool refuses to write to it.

What it does:

1. Creates the database `ngcp_simulator` if it does not exist.
2. Creates the tables from `schema.sql` (only on an empty database).
3. Copies all tables in one transaction, reading SQLite as one consistent snapshot (the simulator may keep running).
   If anything fails, everything is rolled back.
4. Verifies: same rows, same values, table by table. Exit code 0 only if everything is identical.

## Options

| Option | |
|---|---|
| `--replace` | The SQL Server database already has data: wipe it and copy again. |
| `--verify` | Change nothing, only compare SQLite with SQL Server. |
| `--database <name>` | Another database name (default `ngcp_simulator`). |
| `--sqlite <file>` | Another SQLite file (default `..\..\backend\ngcp-store.sqlite3`). |
| `--connection "<conn>"` | Another server/login (or set `NGCP_SQLSERVER_CONNECTION`). |

## If it fails

- **Error 262 (CREATE DATABASE permission denied)**: your login cannot create databases. Ask the server admin to
  create `ngcp_simulator` and give your login `db_owner` on it, then run the tool again.
- **Server not reachable**: connect the VPN.
- **"schema.sql is behind the SQLite file"**: the simulator added a table or column since `schema.sql` was written;
  add it to `schema.sql` first.

## Schema notes

`schema.sql` mirrors the SQLite schema one to one (same tables, columns, keys, checks and rules). Differences that
SQL Server forces are listed at the top of the file. Two to know when querying by hand:

- Text compares case-sensitively, as in SQLite; `short_name`, colour `name` and colour `alias` compare
  case-insensitively (they were `COLLATE NOCASE`).
- Some indexes use computed columns or filters, so a manual session needs `SET QUOTED_IDENTIFIER ON` to write
  (SSMS and the app have it on by default; `sqlcmd` needs `-I`).

Not migrated: `backend/ngcp-store.json` (connections with passwords, and the old wizard countries/lounges) — it is
not part of the SQLite database.
