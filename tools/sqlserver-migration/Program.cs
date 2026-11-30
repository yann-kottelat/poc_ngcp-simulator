// ngcp-sqlserver-migration — copies the NGCP structure simulator's SQLite database (backend/ngcp-store.sqlite3) into a
// SQL Server database, then checks every row. See README.md.
//
//   dotnet run                       create the database if missing, create the tables, copy, verify
//   dotnet run -- --replace          same, but wipe and re-copy when the SQL Server database already has data
//   dotnet run -- --verify           only compare SQLite and SQL Server, change nothing
//   dotnet run -- --recreate         drop the simulator's tables, create them again from schema.sql, copy, verify
//
// Options: --sqlite <file>  --connection "<SQL Server connection string>"  --database <name>
// Default connection: the simulator's own backend\.env (NGCP_DB_SERVER / NGCP_DB_USER / NGCP_DB_PASSWORD, or
// NGCP_SQLSERVER_CONNECTION); if it has none, BOOKING_DB_CONNECTION from ..\..\..\BookingEngine\.env (same server
// and login). The database is --database (default ngcp_simulator). The booking engine's database is never written to.
// Tables: ..\..\backend\Database\schema.sql — the same file the simulator uses.

using System.Data;
using System.Globalization;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Data.SqlClient;
using Microsoft.Data.Sqlite;

const string ToolVersion = "2026-11-30";
var toolDir = ToolDirectory();

string? sqlitePath = null, connection = null, database = "ngcp_simulator";
bool replace = false, verifyOnly = false, recreate = false;
for (var i = 0; i < args.Length; i++)
{
    string Next() => i + 1 < args.Length ? args[++i] : throw new ArgumentException($"{args[i]} needs a value");
    switch (args[i])
    {
        case "--sqlite": sqlitePath = Next(); break;
        case "--connection": connection = Next(); break;
        case "--database": database = Next(); break;
        case "--replace": replace = true; break;
        case "--verify": verifyOnly = true; break;
        case "--recreate": recreate = true; replace = true; break;
        case "-h": case "--help": Console.WriteLine(File.ReadAllText(Path.Combine(toolDir, "README.md"))); return 0;
        default: Console.Error.WriteLine($"Unknown option {args[i]} (see --help)"); return 2;
    }
}

try
{
    // ---- inputs ---------------------------------------------------------------------------------------------------
    sqlitePath = Path.GetFullPath(sqlitePath ?? Path.Combine(toolDir, "..", "..", "backend", "ngcp-store.sqlite3"));
    if (!File.Exists(sqlitePath)) throw new Fail($"SQLite file not found: {sqlitePath}");

    connection ??= Environment.GetEnvironmentVariable("NGCP_SQLSERVER_CONNECTION");
    string? engineDb = null;
    var simEnv = Path.GetFullPath(Path.Combine(toolDir, "..", "..", "backend", ".env"));
    var envFile = Path.GetFullPath(Path.Combine(toolDir, "..", "..", "..", "BookingEngine", ".env"));
    if (connection is null && File.Exists(simEnv))
    {
        connection = ReadEnv(simEnv, "NGCP_SQLSERVER_CONNECTION");
        if (connection is null && ReadEnv(simEnv, "NGCP_DB_SERVER") is string srv && ReadEnv(simEnv, "NGCP_DB_USER") is { Length: > 0 } usr
            && ReadEnv(simEnv, "NGCP_DB_PASSWORD") is { Length: > 0 } pwd)
            connection = new SqlConnectionStringBuilder
            {
                DataSource = srv, UserID = usr, Password = pwd,
                InitialCatalog = ReadEnv(simEnv, "NGCP_DB_NAME") is { Length: > 0 } dbn ? dbn : database,
                TrustServerCertificate = !string.Equals(ReadEnv(simEnv, "NGCP_DB_TRUST_SERVER_CERTIFICATE"), "false", StringComparison.OrdinalIgnoreCase),
            }.ConnectionString;
        if (connection is not null) Console.WriteLine($"Connection   : from {simEnv}");
    }
    if (connection is null)
    {
        if (!File.Exists(envFile)) throw new Fail($"No --connection given, no login in {simEnv}, and {envFile} not found.");
        connection = ReadEnv(envFile, "BOOKING_DB_CONNECTION") ?? throw new Fail($"BOOKING_DB_CONNECTION missing in {envFile}");
        engineDb = new SqlConnectionStringBuilder(connection).InitialCatalog;   // the booking engine's own database
        Console.WriteLine($"Connection   : from {envFile} (BOOKING_DB_CONNECTION)");
    }
    if (!Regex.IsMatch(database, "^[A-Za-z0-9_]{1,100}$")) throw new Fail("--database: letters, digits and _ only.");

    var baseCs = new SqlConnectionStringBuilder(connection);
    if (string.Equals(engineDb, database, StringComparison.OrdinalIgnoreCase)
        || new[] { "master", "model", "msdb", "tempdb", "HapioEngine" }.Contains(database, StringComparer.OrdinalIgnoreCase))
        throw new Fail($"Refusing to use database \"{database}\" (booking engine or system database).");
    baseCs.ConnectTimeout = Math.Max(baseCs.ConnectTimeout, 15);
    var masterCs = new SqlConnectionStringBuilder(baseCs.ConnectionString) { InitialCatalog = "master" }.ConnectionString;
    var targetCs = new SqlConnectionStringBuilder(baseCs.ConnectionString) { InitialCatalog = database }.ConnectionString;

    var srcInfo = new FileInfo(sqlitePath);
    Console.WriteLine($"SQLite       : {sqlitePath} (modified {srcInfo.LastWriteTime:yyyy-MM-dd HH:mm:ss})");
    Console.WriteLine($"SQL Server   : {baseCs.DataSource}, login {baseCs.UserID}, database {database}");
    Console.WriteLine();

    await using var sqlite = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = sqlitePath, Mode = SqliteOpenMode.ReadOnly }.ConnectionString);
    await sqlite.OpenAsync();
    // One read transaction = one consistent snapshot, even if the simulator writes meanwhile.
    using var snapshot = sqlite.BeginTransaction(deferred: true);
    var tables = await ReadSqliteTablesAsync(sqlite, snapshot);

    // ---- database + schema --------------------------------------------------------------------------------------
    if (!verifyOnly)
    {
        await using (var master = new SqlConnection(masterCs))
        {
            await master.OpenAsync();
            var exists = await ScalarAsync(master, null, "SELECT DB_ID(@n)", ("@n", database)) is not null;
            if (!exists)
            {
                await ExecAsync(master, null, $"CREATE DATABASE [{database}]");
                Console.WriteLine($"Created database {database}.");
            }
            else Console.WriteLine($"Database {database} already exists.");
        }
    }

    await using var sql = new SqlConnection(targetCs);
    await sql.OpenAsync();
    if (recreate && await ScalarAsync(sql, null, "SELECT OBJECT_ID(N'dbo.ngcp_migration_info', N'U')") is not null)
    {
        // Drop every table of this database (it is the simulator's own: ngcp_migration_info proves it), foreign keys first.
        await ExecAsync(sql, null, @"DECLARE @s NVARCHAR(MAX) = N'';
            SELECT @s += N'ALTER TABLE ' + QUOTENAME(OBJECT_NAME(parent_object_id)) + N' DROP CONSTRAINT ' + QUOTENAME(name) + N';' FROM sys.foreign_keys;
            EXEC sp_executesql @s; SET @s = N'';
            SELECT @s += N'DROP TABLE ' + QUOTENAME(name) + N';' FROM sys.tables WHERE is_ms_shipped = 0;
            EXEC sp_executesql @s;");
        Console.WriteLine($"Dropped the tables of {database} (--recreate).");
    }
    var hasSchema = await ScalarAsync(sql, null, "SELECT OBJECT_ID(N'dbo.ngcp_migration_info', N'U')") is not null;
    if (!hasSchema)
    {
        if (verifyOnly) throw new Fail($"{database} has no NGCP tables yet: run without --verify first.");
        var userTables = Convert.ToInt32(await ScalarAsync(sql, null, "SELECT COUNT(*) FROM sys.tables WHERE is_ms_shipped = 0"));
        if (userTables > 0) throw new Fail($"{database} already contains {userTables} other table(s) — not an NGCP database, nothing changed.");
        var script = await File.ReadAllTextAsync(Path.Combine(toolDir, "..", "..", "backend", "Database", "schema.sql"));
        var batches = Regex.Split(script, @"^\s*GO\s*$", RegexOptions.Multiline).Where(b => b.Trim().Length > 0).ToList();
        foreach (var b in batches) await ExecAsync(sql, null, b);
        Console.WriteLine($"Created the tables ({batches.Count} batches of schema.sql).");
    }

    // Every SQLite table and column must exist in SQL Server (catches a simulator schema change not yet in schema.sql).
    var target = await ReadSqlServerColumnsAsync(sql);
    var missing = tables.SelectMany(t => !target.TryGetValue(t.Name, out var cols)
            ? new[] { $"table {t.Name}" }
            : t.Columns.Where(c => !cols.Contains(c)).Select(c => $"column {t.Name}.{c}"))
        .ToList();
    if (missing.Count > 0) throw new Fail("schema.sql is behind the SQLite file — missing in SQL Server:\n  " + string.Join("\n  ", missing));

    // ---- copy ----------------------------------------------------------------------------------------------------
    if (!verifyOnly)
    {
        long existing = 0;
        foreach (var t in tables) existing += Convert.ToInt64(await ScalarAsync(sql, null, $"SELECT COUNT_BIG(*) FROM [{t.Name}]"));
        if (existing > 0 && !replace)
            throw new Fail($"{database} already holds {existing} NGCP row(s). Run with --replace to wipe them and copy again, or --verify to compare.");

        var order = TopologicalOrder(tables);
        using var tx = (SqlTransaction)await sql.BeginTransactionAsync();
        try
        {
            foreach (var t in Enumerable.Reverse(order)) await ExecAsync(sql, tx, $"DELETE FROM [{t.Name}]");
            long copied = 0;
            foreach (var t in order)
            {
                var cols = string.Join(", ", t.Columns.Select(c => $"\"{c}\""));
                // SQLite's rowid kept insertion order; a SQL Server table with a row_order column gets it explicitly.
                var keepOrder = target[t.Name].Contains("row_order") && !t.Columns.Contains("row_order");
                if (keepOrder) cols = "rowid AS row_order, " + cols;
                using var cmd = sqlite.CreateCommand();
                cmd.Transaction = snapshot;
                cmd.CommandText = $"SELECT {cols} FROM \"{t.Name}\" ORDER BY rowid";
                await using var reader = await cmd.ExecuteReaderAsync();
                using var bulk = new SqlBulkCopy(sql, SqlBulkCopyOptions.KeepIdentity | SqlBulkCopyOptions.CheckConstraints | SqlBulkCopyOptions.FireTriggers, tx)
                {
                    DestinationTableName = $"[{t.Name}]",
                    BulkCopyTimeout = 0,
                };
                foreach (var c in t.Columns) bulk.ColumnMappings.Add(c, c);
                if (keepOrder) bulk.ColumnMappings.Add("row_order", "row_order");
                await bulk.WriteToServerAsync(reader);
                var n = Convert.ToInt64(await ScalarAsync(sql, tx, $"SELECT COUNT_BIG(*) FROM [{t.Name}]"));
                copied += n;
                // AUTOINCREMENT: SQLite never re-uses an id, even after deletes (sqlite_sequence). Keep that.
                if (t.Identity && t.Sequence is long seq)
                {
                    var maxId = Convert.ToInt64(await ScalarAsync(sql, tx, $"SELECT ISNULL(MAX([id]), 0) FROM [{t.Name}]"));
                    await ExecAsync(sql, tx, $"DBCC CHECKIDENT (N'{t.Name}', RESEED, {Math.Max(seq, maxId)}) WITH NO_INFOMSGS");
                }
                Console.WriteLine($"  copied {n,6}  {t.Name}");
            }
            await ExecAsync(sql, tx, @"INSERT INTO [ngcp_migration_info] ([migrated_at], [source_file], [source_modified_at], [rows_copied], [tool_version])
                                       VALUES (@at, @f, @m, @n, @v)",
                ("@at", DateTime.UtcNow.ToString("o")), ("@f", sqlitePath), ("@m", srcInfo.LastWriteTimeUtc.ToString("o")), ("@n", copied), ("@v", ToolVersion));
            await tx.CommitAsync();
            Console.WriteLine($"Copied {copied} rows in {order.Count} tables (one transaction).");
        }
        catch
        {
            await tx.RollbackAsync();
            Console.WriteLine("Rolled back — the SQL Server database is unchanged.");
            throw;
        }
    }

    // ---- verify ----------------------------------------------------------------------------------------------------
    Console.WriteLine();
    Console.WriteLine("Verifying every row and every value…");
    var problems = 0;
    foreach (var t in tables.OrderBy(t => t.Name, StringComparer.Ordinal))
    {
        var a = await LoadSqliteAsync(sqlite, snapshot, t);
        var b = await LoadSqlServerAsync(sql, t);
        var diffs = Compare(t, a, b);
        problems += diffs.Count;
        Console.WriteLine(diffs.Count == 0 ? $"  OK   {a.Count,6}  {t.Name}" : $"  DIFF {a.Count,6}  {t.Name}");
        foreach (var d in diffs.Take(5)) Console.WriteLine($"         {d}");
        if (diffs.Count > 5) Console.WriteLine($"         … {diffs.Count - 5} more");
    }
    Console.WriteLine();
    Console.WriteLine(problems == 0
        ? $"All {tables.Count} tables identical in SQLite and SQL Server ({database})."
        : $"{problems} difference(s) found.");
    return problems == 0 ? 0 : 1;
}
catch (Fail f) { Console.Error.WriteLine($"ERROR: {f.Message}"); return 1; }
catch (SqlException e)
{
    Console.Error.WriteLine($"SQL Server error {e.Number}: {e.Message}");
    if (e.Number == 262)
        Console.Error.WriteLine("Your login may not create databases. Ask the server admin to run, once:  CREATE DATABASE [ngcp_simulator];  "
                              + "and give your login db_owner on it — then run this tool again (it only creates the tables).");
    if (e.Number is 0 or -2 or 53 or 10060 or 10061)
        Console.Error.WriteLine("Server not reachable — is the VPN / company network connected? (Same server as the booking engine.)");
    return 1;
}

// =====================================================================================================================

static string ToolDirectory([CallerFilePath] string path = "") => Path.GetDirectoryName(path)!;

static string? ReadEnv(string file, string key)
{
    foreach (var raw in File.ReadAllLines(file))
    {
        var line = raw.Trim();
        if (line.StartsWith('#') || !line.StartsWith(key + "=", StringComparison.Ordinal)) continue;
        var v = line[(key.Length + 1)..].Trim();
        if (v.Length >= 2 && (v[0] == '"' || v[0] == '\'') && v[^1] == v[0]) v = v[1..^1];
        return v;
    }
    return null;
}

static async Task<List<SqliteTable>> ReadSqliteTablesAsync(SqliteConnection c, SqliteTransaction tx)
{
    var seq = new Dictionary<string, long>();
    if (await SqliteScalarAsync(c, tx, "SELECT COUNT(*) FROM sqlite_master WHERE name = 'sqlite_sequence'") is long n && n > 0)
        foreach (var r in await SqliteRowsAsync(c, tx, "SELECT name, seq FROM sqlite_sequence")) seq[(string)r[0]!] = Convert.ToInt64(r[1]);

    var list = new List<SqliteTable>();
    foreach (var r in await SqliteRowsAsync(c, tx, "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"))
    {
        var name = (string)r[0]!;
        var ddl = (string?)r[1] ?? "";
        var cols = new List<string>();
        var pk = new List<(long Pos, string Col)>();
        foreach (var ci in await SqliteRowsAsync(c, tx, $"PRAGMA table_info(\"{name}\")"))
        {
            cols.Add((string)ci[1]!);
            if (Convert.ToInt64(ci[5]) > 0) pk.Add((Convert.ToInt64(ci[5]), (string)ci[1]!));
        }
        var parents = (await SqliteRowsAsync(c, tx, $"PRAGMA foreign_key_list(\"{name}\")")).Select(fk => (string)fk[2]!).Where(p => p != name).Distinct().ToList();
        list.Add(new SqliteTable(name, cols, pk.OrderBy(p => p.Pos).Select(p => p.Col).ToList(), parents,
            ddl.Contains("AUTOINCREMENT", StringComparison.OrdinalIgnoreCase), seq.TryGetValue(name, out var s) ? s : null));
    }
    return list;
}

static List<SqliteTable> TopologicalOrder(List<SqliteTable> tables)
{
    var byName = tables.ToDictionary(t => t.Name);
    var done = new HashSet<string>();
    var order = new List<SqliteTable>();
    void Visit(SqliteTable t, int depth)
    {
        if (done.Contains(t.Name)) return;
        if (depth > tables.Count) throw new Fail($"Foreign key cycle around {t.Name}");
        foreach (var p in t.Parents) if (byName.TryGetValue(p, out var pt)) Visit(pt, depth + 1);
        if (done.Add(t.Name)) order.Add(t);
    }
    foreach (var t in tables) Visit(t, 0);
    return order;
}

static async Task<Dictionary<string, HashSet<string>>> ReadSqlServerColumnsAsync(SqlConnection c)
{
    var map = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);
    using var cmd = new SqlCommand("SELECT t.name, col.name FROM sys.tables t JOIN sys.columns col ON col.object_id = t.object_id WHERE t.is_ms_shipped = 0", c);
    using var r = await cmd.ExecuteReaderAsync();
    while (await r.ReadAsync())
    {
        if (!map.TryGetValue(r.GetString(0), out var set)) map[r.GetString(0)] = set = new HashSet<string>(StringComparer.Ordinal);
        set.Add(r.GetString(1));
    }
    return map;
}

static async Task<Dictionary<string, object?[]>> LoadSqliteAsync(SqliteConnection c, SqliteTransaction tx, SqliteTable t)
{
    var rows = new Dictionary<string, object?[]>(StringComparer.Ordinal);
    foreach (var r in await SqliteRowsAsync(c, tx, $"SELECT {string.Join(", ", t.Columns.Select(x => $"\"{x}\""))} FROM \"{t.Name}\""))
        rows[Key(t, r)] = r;
    return rows;
}

static async Task<Dictionary<string, object?[]>> LoadSqlServerAsync(SqlConnection c, SqliteTable t)
{
    var rows = new Dictionary<string, object?[]>(StringComparer.Ordinal);
    using var cmd = new SqlCommand($"SELECT {string.Join(", ", t.Columns.Select(x => $"[{x}]"))} FROM [{t.Name}]", c) { CommandTimeout = 0 };
    using var r = await cmd.ExecuteReaderAsync();
    while (await r.ReadAsync())
    {
        var v = new object?[r.FieldCount];
        for (var i = 0; i < r.FieldCount; i++) v[i] = r.IsDBNull(i) ? null : r.GetValue(i);
        rows[Key(t, v)] = v;
    }
    return rows;
}

// Primary-key values joined; tables without a declared key use the whole row.
static string Key(SqliteTable t, object?[] row)
{
    var idx = t.PrimaryKey.Count > 0 ? t.PrimaryKey.Select(p => t.Columns.IndexOf(p)) : Enumerable.Range(0, row.Length);
    return string.Join("\u001f", idx.Select(i => Show(row[i])));
}

static List<string> Compare(SqliteTable t, Dictionary<string, object?[]> sqliteRows, Dictionary<string, object?[]> sqlRows)
{
    var diffs = new List<string>();
    foreach (var (k, a) in sqliteRows)
    {
        if (!sqlRows.TryGetValue(k, out var b)) { diffs.Add($"row [{k}] missing in SQL Server"); continue; }
        for (var i = 0; i < a.Length; i++)
            if (!Same(a[i], b[i])) diffs.Add($"row [{k}] {t.Columns[i]}: SQLite {Show(a[i])} / SQL Server {Show(b[i])}");
    }
    foreach (var k in sqlRows.Keys.Where(k => !sqliteRows.ContainsKey(k))) diffs.Add($"row [{k}] only in SQL Server");
    return diffs;
}

static bool Same(object? a, object? b) => (a, b) switch
{
    (null, null) => true,
    (null, _) or (_, null) => false,
    (long x, long y) => x == y,
    (double x, double y) => x.Equals(y),
    (string x, string y) => string.Equals(x, y, StringComparison.Ordinal),
    _ => string.Equals(Show(a), Show(b), StringComparison.Ordinal),
};

static string Show(object? v) => v switch
{
    null => "NULL",
    double d => d.ToString("R", CultureInfo.InvariantCulture),
    IFormattable f => f.ToString(null, CultureInfo.InvariantCulture),
    _ => v.ToString() ?? "",
};

static async Task<List<object?[]>> SqliteRowsAsync(SqliteConnection c, SqliteTransaction tx, string text)
{
    using var cmd = c.CreateCommand();
    cmd.Transaction = tx;
    cmd.CommandText = text;
    using var r = await cmd.ExecuteReaderAsync();
    var list = new List<object?[]>();
    while (await r.ReadAsync())
    {
        var v = new object?[r.FieldCount];
        for (var i = 0; i < r.FieldCount; i++) v[i] = r.IsDBNull(i) ? null : r.GetValue(i);
        list.Add(v);
    }
    return list;
}

static async Task<object?> SqliteScalarAsync(SqliteConnection c, SqliteTransaction tx, string text)
{
    using var cmd = c.CreateCommand();
    cmd.Transaction = tx;
    cmd.CommandText = text;
    return await cmd.ExecuteScalarAsync();
}

static async Task ExecAsync(SqlConnection c, SqlTransaction? tx, string text, params (string, object?)[] p)
{
    using var cmd = new SqlCommand(text, c, tx) { CommandTimeout = 0 };
    foreach (var (n, v) in p) cmd.Parameters.AddWithValue(n, v ?? DBNull.Value);
    await cmd.ExecuteNonQueryAsync();
}

static async Task<object?> ScalarAsync(SqlConnection c, SqlTransaction? tx, string text, params (string, object?)[] p)
{
    using var cmd = new SqlCommand(text, c, tx) { CommandTimeout = 0 };
    foreach (var (n, v) in p) cmd.Parameters.AddWithValue(n, v ?? DBNull.Value);
    var v2 = await cmd.ExecuteScalarAsync();
    return v2 is DBNull ? null : v2;
}

sealed record SqliteTable(string Name, List<string> Columns, List<string> PrimaryKey, List<string> Parents, bool Identity, long? Sequence);

sealed class Fail(string message) : Exception(message);
