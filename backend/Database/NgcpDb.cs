// NGCP structure simulator — SQL Server access (2026-11-30; replaces backend/ngcp-store.sqlite3).
//
// The database is `ngcp_simulator` on the booking engine's SQL Server. Its tables come from Database/schema.sql,
// the same file tools/sqlserver-migration uses to copy the old SQLite data over.
//
// Connection (2026-11-30, Yann: "put the credential for the SQL server in a .env file"):
//   backend/.env          — the real values, git-ignored (never committed)
//   backend/.env.example  — the committed default: copy it to .env and fill in the login
// Keys: NGCP_DB_SERVER, NGCP_DB_NAME, NGCP_DB_USER, NGCP_DB_PASSWORD, NGCP_DB_TRUST_SERVER_CERTIFICATE,
// or one full NGCP_SQLSERVER_CONNECTION string (wins when set). A real environment variable overrides the file.

using System.Text.RegularExpressions;
using Microsoft.Data.SqlClient;

public static class NgcpDb
{
    /// <summary>Builds the connection string from backend/.env and the environment (see the file header).</summary>
    public static string ResolveConnectionString(string backendDir)
    {
        var envFile = Path.Combine(backendDir, ".env");
        var file = File.Exists(envFile) ? ReadEnvFile(envFile) : new Dictionary<string, string>();
        string? Get(string key)
        {
            var v = Environment.GetEnvironmentVariable(key);
            if (string.IsNullOrWhiteSpace(v)) file.TryGetValue(key, out v);
            return string.IsNullOrWhiteSpace(v) ? null : v.Trim();
        }

        if (Get("NGCP_SQLSERVER_CONNECTION") is string full) return full;

        var server = Get("NGCP_DB_SERVER");
        var user = Get("NGCP_DB_USER");
        var password = Get("NGCP_DB_PASSWORD");
        if (server is null || user is null || password is null)
            throw new InvalidOperationException(
                $"SQL Server connection not configured. Copy {Path.Combine(backendDir, ".env.example")} to {envFile} " +
                "and fill in NGCP_DB_SERVER, NGCP_DB_USER and NGCP_DB_PASSWORD (or set them as environment variables).");
        return new SqlConnectionStringBuilder
        {
            DataSource = server,
            InitialCatalog = Get("NGCP_DB_NAME") ?? "ngcp_simulator",
            UserID = user,
            Password = password,
            TrustServerCertificate = !string.Equals(Get("NGCP_DB_TRUST_SERVER_CERTIFICATE"), "false", StringComparison.OrdinalIgnoreCase),
            ApplicationName = "ngcp-structure-simulator",
        }.ConnectionString;
    }

    /// <summary>KEY=VALUE lines; # comments and blank lines ignored; surrounding quotes removed.</summary>
    public static Dictionary<string, string> ReadEnvFile(string path)
    {
        var map = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var raw in File.ReadAllLines(path))
        {
            var line = raw.Trim();
            if (line.Length == 0 || line.StartsWith('#')) continue;
            var eq = line.IndexOf('=');
            if (eq <= 0) continue;
            var v = line[(eq + 1)..].Trim();
            if (v.Length >= 2 && (v[0] == '"' || v[0] == '\'') && v[^1] == v[0]) v = v[1..^1];
            map[line[..eq].Trim()] = v;
        }
        return map;
    }

    /// <summary>Opens a connection. A lock wait longer than 30 s fails instead of hanging the request.</summary>
    public static async Task<SqlConnection> OpenAsync(string connectionString)
    {
        var c = new SqlConnection(connectionString);
        await c.OpenAsync();
        using var cmd = new SqlCommand("SET LOCK_TIMEOUT 30000;", c);
        await cmd.ExecuteNonQueryAsync();
        return c;
    }

    /// <summary>
    /// Startup: creates the tables from schema.sql on an empty database, applies the small upgrades a database migrated
    /// earlier may lack, and switches on READ_COMMITTED_SNAPSHOT (readers never wait for a writer, as with SQLite).
    /// Returns a one-line description of the server for the startup banner.
    /// </summary>
    public static async Task<string> EnsureSchemaAsync(string connectionString, string schemaPath)
    {
        await using var c = await OpenAsync(connectionString);

        var version = (string?)await ScalarAsync(c, "SELECT CAST(SERVERPROPERTY('ProductVersion') AS NVARCHAR(128))") ?? "?";
        var major = int.TryParse(version.Split('.')[0], out var m) ? m : 0;
        if (major is > 0 and < 14)
            throw new InvalidOperationException($"SQL Server {version} is too old: the simulator needs SQL Server 2017 (14.x) or newer (STRING_AGG).");

        if (await ScalarAsync(c, "SELECT OBJECT_ID(N'dbo.ngcp_migration_info', N'U')") is null)
        {
            var others = Convert.ToInt32(await ScalarAsync(c, "SELECT COUNT(*) FROM sys.tables WHERE is_ms_shipped = 0"));
            if (others > 0)
                throw new InvalidOperationException($"Database {c.Database} holds {others} table(s) that are not the simulator's. Point the connection at the simulator's own database.");
            var script = await File.ReadAllTextAsync(schemaPath);
            foreach (var batch in Regex.Split(script, @"^\s*GO\s*$", RegexOptions.Multiline).Where(b => b.Trim().Length > 0))
                await ExecAsync(c, batch);
            Console.WriteLine($"[db] new database {c.Database}: tables created from {schemaPath}");
        }

        // Upgrades for a database created before the column existed (keep in step with schema.sql).
        if (await ScalarAsync(c, "SELECT COL_LENGTH('dbo.ngcp_language', 'row_order')") is null)
        {
            // SQLite kept languages in insertion order (rowid); this column takes that role. Re-run the migration tool
            // with --recreate to get the original order back; added here, existing rows are numbered by id.
            await ExecAsync(c, "ALTER TABLE [ngcp_language] ADD [row_order] BIGINT IDENTITY(1,1) NOT NULL");
            Console.WriteLine("[db] added ngcp_language.row_order");
        }

        if (Convert.ToInt32(await ScalarAsync(c, "SELECT is_read_committed_snapshot_on FROM sys.databases WHERE name = DB_NAME()")) == 0)
        {
            try
            {
                await ExecAsync(c, "ALTER DATABASE CURRENT SET READ_COMMITTED_SNAPSHOT ON WITH ROLLBACK IMMEDIATE");
                Console.WriteLine("[db] READ_COMMITTED_SNAPSHOT switched on");
            }
            catch (SqlException e)
            {
                Console.WriteLine($"[db] WARNING: could not switch on READ_COMMITTED_SNAPSHOT ({e.Message}). Reads may wait for writes.");
            }
        }

        var cs = new SqlConnectionStringBuilder(connectionString);
        return $"{cs.DataSource}, database {c.Database}, SQL Server {version}";
    }

    public static bool IsUniqueViolation(Exception e) => e is SqlException s && s.Number is 2627 or 2601;
    public static bool IsForeignKeyViolation(Exception e) => e is SqlException s && s.Number == 547 && s.Message.Contains("FOREIGN KEY", StringComparison.Ordinal);

    /// <summary>
    /// SQLite kept a transaction open after a failed statement; SQL Server ends it when a trigger raises an error.
    /// Rolling back an already-ended transaction must not hide the original error.
    /// </summary>
    public static void SafeRollback(SqlTransaction? tx)
    {
        try { tx?.Rollback(); } catch (InvalidOperationException) { } catch (SqlException) { }
    }

    private static async Task<object?> ScalarAsync(SqlConnection c, string sql)
    {
        using var cmd = new SqlCommand(sql, c);
        var v = await cmd.ExecuteScalarAsync();
        return v is DBNull ? null : v;
    }

    private static async Task ExecAsync(SqlConnection c, string sql)
    {
        using var cmd = new SqlCommand(sql, c) { CommandTimeout = 0 };
        await cmd.ExecuteNonQueryAsync();
    }
}

public static class NgcpDbReaderExtensions
{
    /// <summary>SQLite returned every integer as INTEGER; the SQL Server columns are BIGINT. Read either as int.</summary>
    public static int GetInt32Any(this SqlDataReader r, int ordinal) => Convert.ToInt32(r.GetValue(ordinal));
}
