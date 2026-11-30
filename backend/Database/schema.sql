-- NGCP structure simulator — SQL Server schema (converted from the former backend/ngcp-store.sqlite3, 2026-11-30)
--
-- One-to-one with the SQLite schema the simulator creates at startup (Program.cs, OdooMedusaProductSync.cs,
-- SimulatorFleet.cs): same tables, same column names, same keys, same rules. Differences forced by SQL Server:
--   * Types: INTEGER -> BIGINT, REAL -> FLOAT, TEXT -> NVARCHAR(150) for key / indexed columns, NVARCHAR(MAX) otherwise.
--     Dates stay ISO-8601 text, exactly as the app writes them.
--   * Text comparison: SQLite compares text exactly (case-sensitive) unless COLLATE NOCASE. Every text column
--     therefore gets Latin1_General_100_CS_AS, and the NOCASE ones Latin1_General_100_CI_AS.
--   * AUTOINCREMENT -> IDENTITY.
--   * UNIQUE on a nullable column: SQL Server allows one NULL only, SQLite many -> filtered unique index.
--   * Indexes on IFNULL(...) expressions -> PERSISTED computed columns (*_key) + index on them.
--   * BEFORE triggers with RAISE(ABORT) -> AFTER triggers with THROW (the statement is rolled back either way).
--     The error texts are the SQLite ones, so the app's error handling can keep matching them.
-- Used by the simulator at startup (Database/NgcpDb.cs, on an empty database) and by tools/sqlserver-migration.
-- Keep NgcpDb.EnsureSchemaAsync's "upgrades" section in step when a column is added here.

SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

-- ---------------------------------------------------------------------------------------------------------------
-- Migration bookkeeping (new; not in SQLite)
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE [ngcp_migration_info] (
    [id]                 BIGINT IDENTITY(1,1) PRIMARY KEY,
    [migrated_at]        NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [source_file]        NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [source_modified_at] NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NULL,
    [rows_copied]        BIGINT NOT NULL,
    [tool_version]       NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL
);
GO

-- ---------------------------------------------------------------------------------------------------------------
-- Reference data and cross-system links (Program.cs)
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE [ngcp_article_medusa_link] (
    [kumo_article_id]      BIGINT NOT NULL PRIMARY KEY,
    [medusa_product_id]    NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,
    [medusa_variant_id]    NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,
    [hapio_service_id]     NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,
    [odoo_product_tmpl_id] BIGINT NULL,
    [created_at]           NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [updated_at]           NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL
);

CREATE TABLE [ngcp_country_reference] (
    [id]                  BIGINT IDENTITY(1,1) PRIMARY KEY,
    [numeric_code]        NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [alpha2]              NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [name]                NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [archived]            BIGINT NOT NULL DEFAULT 0,
    [created_at]          NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [updated_at]          NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [available_in_medusa] BIGINT NOT NULL DEFAULT 0,
    [available_in_tcpos]  BIGINT NOT NULL DEFAULT 0,
    CONSTRAINT [uq_ngcp_country_reference_numeric_code] UNIQUE ([numeric_code])
);

CREATE TABLE [ngcp_currency_medusa_link] (
    [id]                   BIGINT IDENTITY(1,1) PRIMARY KEY,
    [kumo_currency_id]     BIGINT NOT NULL,
    [medusa_currency_code] NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [created_at]           NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [updated_at]           NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [kumo_deleted]         BIGINT NOT NULL DEFAULT 0,
    [medusa_removed]       BIGINT NOT NULL DEFAULT 0,
    CONSTRAINT [uq_ngcp_currency_medusa_link_kumo_currency_id] UNIQUE ([kumo_currency_id])
);

CREATE TABLE [ngcp_currency_reference] (
    [id]                       BIGINT IDENTITY(1,1) PRIMARY KEY,
    [code]                     NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [name]                     NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [decimals]                 BIGINT NOT NULL,
    [archived]                 BIGINT NOT NULL DEFAULT 0,
    [created_at]               NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [updated_at]               NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [available_in_medusa]      BIGINT NOT NULL DEFAULT 0,
    [available_in_tcpos]       BIGINT NOT NULL DEFAULT 0,
    [medusa_code]              NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,
    [tcpos_currency_id]        BIGINT NULL,
    [medusa_assigned_to_store] BIGINT NOT NULL DEFAULT 0,
    CONSTRAINT [uq_ngcp_currency_reference_code] UNIQUE ([code])
);

CREATE TABLE [ngcp_language] (
    [row_order]        BIGINT IDENTITY(1,1) NOT NULL,   -- SQLite listed languages in insertion order (rowid)
    [id]               NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL PRIMARY KEY,
    [name]             NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [enabled]          BIGINT NOT NULL DEFAULT 0,
    [main]             BIGINT NOT NULL DEFAULT 0,
    [kumo_language_id] BIGINT NULL,
    [created_at]       NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [updated_at]       NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL
);

CREATE TABLE [ngcp_location_link] (
    [kumo_location_id]         BIGINT NOT NULL PRIMARY KEY,
    [medusa_stock_location_id] NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,
    [hapio_location_id]        NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,
    [created_at]               NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [updated_at]               NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [odoo_pos_config_id]       BIGINT NULL
);

CREATE TABLE [ngcp_medusa_only_stock_location] (
    [medusa_stock_location_id] NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL PRIMARY KEY,
    [created_at]               NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [updated_at]               NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL
);

CREATE TABLE [ngcp_region_state_required_countries] (
    [numeric_code] NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL PRIMARY KEY,
    [name]         NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [created_at]   NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [updated_at]   NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL
);

CREATE TABLE [ngcp_tcpos_known_countries] (
    [numeric_code] NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL PRIMARY KEY,
    [name]         NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [created_at]   NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [updated_at]   NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL
);
GO

-- ---------------------------------------------------------------------------------------------------------------
-- Odoo -> Medusa product sync (OdooMedusaProductSync.cs)
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE [ngcp_odoo_medusa_category_sync] (
    [odoo_categ_id]      BIGINT NOT NULL PRIMARY KEY,
    [medusa_category_id] NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [fingerprint]        NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [updated_at]         NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL
);

CREATE TABLE [ngcp_odoo_medusa_product_sync] (
    [odoo_product_tmpl_id] BIGINT NOT NULL PRIMARY KEY,
    [medusa_product_id]    NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,
    [odoo_name]            NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [odoo_write_date]      NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NULL,
    [fingerprint]          NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [state]                NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [variant_map]          NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NOT NULL DEFAULT N'{}',
    [last_synced_at]       NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NULL,
    [last_error]           NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [updated_at]           NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL
);

CREATE TABLE [ngcp_odoo_medusa_push_log] (
    [id]               BIGINT IDENTITY(1,1) PRIMARY KEY,
    [received_at]      NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [remote_ip]        NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,
    [odoo_database]    NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,
    [outbox_row_ids]   NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NOT NULL DEFAULT N'[]',
    [product_tmpl_ids] NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NOT NULL DEFAULT N'[]',
    [categ_ids]        NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NOT NULL DEFAULT N'[]',
    [http_status]      BIGINT NOT NULL,
    [outcome]          NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [run_id]           NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,
    [summary]          NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [results]          NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [error]            NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [duration_ms]      BIGINT NOT NULL DEFAULT 0
);

CREATE TABLE [ngcp_odoo_medusa_sync_settings] (
    [id]                       BIGINT NOT NULL PRIMARY KEY CHECK ([id] = 1),
    [category_ids]             NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NOT NULL DEFAULT N'[]',
    [include_children]         BIGINT NOT NULL DEFAULT 1,
    [poll_minutes]             BIGINT NOT NULL DEFAULT 10,
    [mirror_categories]        BIGINT NOT NULL DEFAULT 1,
    [sales_channel_ids]        NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NOT NULL DEFAULT N'[]',
    [webhook_enabled]          BIGINT NOT NULL DEFAULT 0,
    [webhook_secret]           NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [cursor]                   NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [last_full_at]             NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NULL,
    [updated_at]               NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [change_source]            NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL DEFAULT N'write_date',
    [push_enabled]             BIGINT NOT NULL DEFAULT 0,
    [outbox_expected_database] NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL
);

CREATE TABLE [ngcp_outbox_inbox] (
    [event_uid]         NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL PRIMARY KEY,
    [seq]               BIGINT NULL,
    [entity]            NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [entity_id]         BIGINT NOT NULL,
    [event_type]        NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,
    [origin]            NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,
    [company_id]        BIGINT NULL,
    [occurred_at]       NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NULL,
    [received_at]       NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [odoo_database]     NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,
    [batch_id]          NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,
    [state]             NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL CHECK ([state] IN (N'pending', N'processed', N'failed', N'gave_up')),
    [attempts]          BIGINT NOT NULL DEFAULT 0,
    [next_at]           NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NULL,
    [processed_at]      NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NULL,
    [run_id]            NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,
    [action]            NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,
    [medusa_product_id] NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,
    [detail]            NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [raw]               NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL
);
CREATE INDEX [ix_ngcp_outbox_inbox_due] ON [ngcp_outbox_inbox] ([state], [next_at]);
GO

-- ---------------------------------------------------------------------------------------------------------------
-- Legacy fleet tables (pre-UC-S-60 simulator fleet; still in the SQLite file, migrated as they are)
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE [ngcp_fleet_simulator] (
    [id]                             BIGINT IDENTITY(1,1) PRIMARY KEY,
    [serial_number]                  NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [odoo_lot_id]                    BIGINT NOT NULL,
    [odoo_database]                  NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,
    [lounge_odoo_partner_id]         BIGINT NULL,
    [lounge_name]                    NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [additional_attributes]          NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NOT NULL DEFAULT N'{}',
    [state]                          NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL DEFAULT N'maintenance',
    [created_at]                     NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [updated_at]                     NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [platform_reference]             NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,
    [room]                           NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [floor]                          NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [number]                         NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [internal_reference]             NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [inventory_sync_state]           NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [inventory_sync_attempts]        BIGINT NOT NULL DEFAULT 0,
    [inventory_sync_error]           NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [inventory_sync_last_attempt_at] NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NULL,
    [inventory_saved_at]             NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NULL,
    [colour]                         NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [os_version]                     NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [motion_platform_model]          NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [available_disk_space_gb]        FLOAT NULL,
    [spectator_mode]                 BIGINT NULL,
    [last_update_by]                 NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [content_sync_status]            NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [content_sync_started_at]        NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NULL,
    [content_sync_completed_at]      NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NULL,
    [number_of_screens]              NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [screens_model]                  NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [screen_total_resolution]        NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [vr_headset]                     NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [vr_headset_model]               NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [vr_headset_resolution]          NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [graphic_card]                   NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [processor]                      NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [ram_gb]                         FLOAT NULL,
    [storage_gb]                     FLOAT NULL,
    [steering_wheel]                 NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    CONSTRAINT [uq_ngcp_fleet_simulator_serial_number] UNIQUE ([serial_number]),
    CONSTRAINT [uq_ngcp_fleet_simulator_odoo_lot_id] UNIQUE ([odoo_lot_id])
);
CREATE UNIQUE INDEX [ix_ngcp_fleet_simulator_platform_reference] ON [ngcp_fleet_simulator] ([platform_reference])
    WHERE [platform_reference] IS NOT NULL;

CREATE TABLE [ngcp_fleet_availability] (
    [id]                             BIGINT IDENTITY(1,1) PRIMARY KEY,
    [fleet_simulator_id]             BIGINT NOT NULL REFERENCES [ngcp_fleet_simulator]([id]) ON DELETE CASCADE,
    [lounge_odoo_partner_id]         BIGINT NULL,
    [lounge_name]                    NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [state]                          NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL DEFAULT N'maintenance',
    [created_at]                     NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [updated_at]                     NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [resource_id]                    NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,
    [resource_type]                  NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,
    [kind]                           NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,
    [name]                           NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [lounge_ids]                     NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [max_simultaneous_bookings]      BIGINT NULL,
    [transfer_time_override_seconds] BIGINT NULL,
    [metadata]                       NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [protected_metadata]             NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [enabled]                        BIGINT NULL,
    CONSTRAINT [uq_ngcp_fleet_availability_fleet_simulator_id] UNIQUE ([fleet_simulator_id])
);
GO

-- ---------------------------------------------------------------------------------------------------------------
-- UC-S-60 — lounges, resources, simulators (SimulatorFleet.cs, "UC-S-60 - Target Data Model.md")
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE [ngcp_lounge] (
    [id]               NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL PRIMARY KEY,
    [company_id]       NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,
    [name]             NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [short_name]       NVARCHAR(150) COLLATE Latin1_General_100_CI_AS NOT NULL,   -- SQLite: COLLATE NOCASE UNIQUE
    [time_zone]        NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [day_cutover_time] NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL DEFAULT N'00:00',
    [status]           NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL CHECK ([status] IN (N'onboarding', N'open', N'closed')),
    [created_at]       NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [updated_at]       NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    CONSTRAINT [uq_ngcp_lounge_short_name] UNIQUE ([short_name])
);

CREATE TABLE [ngcp_lounge_floor] (
    [id]        NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL PRIMARY KEY,
    [lounge_id] NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL REFERENCES [ngcp_lounge]([id]),
    [name]      NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [level]     BIGINT NULL,
    [active]    BIGINT NOT NULL DEFAULT 1,
    CONSTRAINT [uq_ngcp_lounge_floor_lounge_name] UNIQUE ([lounge_id], [name])
);

CREATE TABLE [ngcp_lounge_room] (
    [id]          NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL PRIMARY KEY,
    [lounge_id]   NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL REFERENCES [ngcp_lounge]([id]),
    [floor_id]    NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL REFERENCES [ngcp_lounge_floor]([id]),
    [name]        NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [resource_id] NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,   -- the Room resource when the room can be hired (not used by UC-S-60)
    [active]      BIGINT NOT NULL DEFAULT 1,
    CONSTRAINT [uq_ngcp_lounge_room_lounge_name] UNIQUE ([lounge_id], [name])
);

CREATE TABLE [ngcp_resource_type] (
    [code]                           NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL PRIMARY KEY,
    [label]                          NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [kind]                           NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL CHECK ([kind] IN (N'fixture', N'staff')),
    [max_simultaneous_bookings]      BIGINT NULL,
    [transfer_time_override_seconds] BIGINT NULL,
    [extension_table]                NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL
);

CREATE TABLE [ngcp_resource] (
    [id]                             NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL PRIMARY KEY,
    [type_code]                      NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL REFERENCES [ngcp_resource_type]([code]),
    [kind]                           NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL CHECK ([kind] IN (N'fixture', N'staff')),
    [name]                           NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [home_lounge_id]                 NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL REFERENCES [ngcp_lounge]([id]),
    [max_simultaneous_bookings]      BIGINT NULL CHECK ([max_simultaneous_bookings] IS NULL OR [max_simultaneous_bookings] > 0),
    [transfer_time_override_seconds] BIGINT NULL CHECK ([transfer_time_override_seconds] IS NULL OR [transfer_time_override_seconds] >= 0),
    [service_state]                  NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL CHECK ([service_state] IN (N'maintenance', N'in_service')),
    [enabled]                        BIGINT NOT NULL,
    [metadata]                       NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NOT NULL DEFAULT N'{}',
    [protected_metadata]             NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NOT NULL DEFAULT N'{}',
    [created_at]                     NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [updated_at]                     NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [created_by]                     NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [updated_by]                     NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [row_version]                    BIGINT NOT NULL DEFAULT 1,
    -- SQLite: CHECK (enabled = (service_state = 'in_service'))
    CONSTRAINT [ck_ngcp_resource_enabled_in_service] CHECK (([enabled] = 1 AND [service_state] = N'in_service') OR ([enabled] = 0 AND [service_state] <> N'in_service')),
    CONSTRAINT [ck_ngcp_resource_home_or_disabled] CHECK ([home_lounge_id] IS NOT NULL OR [enabled] = 0),
    CONSTRAINT [ck_ngcp_resource_staff_single] CHECK ([kind] <> N'staff' OR [max_simultaneous_bookings] = 1)
);

CREATE TABLE [ngcp_resource_lounge] (
    [resource_id] NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL REFERENCES [ngcp_resource]([id]) ON DELETE CASCADE,
    [lounge_id]   NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL REFERENCES [ngcp_lounge]([id]),
    PRIMARY KEY ([resource_id], [lounge_id])
);

CREATE TABLE [ngcp_resource_group] (
    [id]         NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL PRIMARY KEY,
    [name]       NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [type_code]  NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL REFERENCES [ngcp_resource_type]([code]),
    [scope]      NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL CHECK ([scope] IN (N'lounge', N'floor', N'room', N'manual')),
    [lounge_id]  NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL REFERENCES [ngcp_lounge]([id]),
    [floor_id]   NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL REFERENCES [ngcp_lounge_floor]([id]),
    [room_id]    NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL REFERENCES [ngcp_lounge_room]([id]),
    -- SQLite indexes IFNULL(x,''); SQL Server needs them as columns to index them.
    [lounge_key] AS ISNULL([lounge_id], N'') PERSISTED,
    [floor_key]  AS ISNULL([floor_id], N'') PERSISTED,
    [room_key]   AS ISNULL([room_id], N'') PERSISTED
);
-- SQLite: UNIQUE (type_code, scope, IFNULL(lounge_id,''), IFNULL(floor_id,''), IFNULL(room_id,'')) WHERE scope <> 'manual'
CREATE UNIQUE INDEX [ux_ngcp_resource_group_scope] ON [ngcp_resource_group] ([type_code], [scope], [lounge_key], [floor_key], [room_key])
    WHERE [scope] <> N'manual';

CREATE TABLE [ngcp_resource_group_member] (
    [resource_group_id] NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL REFERENCES [ngcp_resource_group]([id]) ON DELETE CASCADE,
    [resource_id]       NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL REFERENCES [ngcp_resource]([id]) ON DELETE CASCADE,
    PRIMARY KEY ([resource_group_id], [resource_id])
);

CREATE TABLE [ngcp_simulator_colour] (
    [id]             NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL PRIMARY KEY,
    [name]           NVARCHAR(150) COLLATE Latin1_General_100_CI_AS NOT NULL,   -- SQLite: COLLATE NOCASE UNIQUE
    [sticker_colour] NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [ral_code]       NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [active]         BIGINT NOT NULL DEFAULT 1,
    CONSTRAINT [uq_ngcp_simulator_colour_name] UNIQUE ([name])
);

CREATE TABLE [ngcp_simulator_colour_alias] (
    [alias]     NVARCHAR(150) COLLATE Latin1_General_100_CI_AS NOT NULL PRIMARY KEY,   -- SQLite: COLLATE NOCASE
    [colour_id] NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL REFERENCES [ngcp_simulator_colour]([id]) ON DELETE CASCADE
);

CREATE TABLE [ngcp_motion_platform_model] (
    [id]     NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL PRIMARY KEY,
    [name]   NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [active] BIGINT NOT NULL DEFAULT 1,
    CONSTRAINT [uq_ngcp_motion_platform_model_name] UNIQUE ([name])
);

CREATE TABLE [ngcp_resource_simulator] (
    [resource_id]              NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL PRIMARY KEY REFERENCES [ngcp_resource]([id]) ON DELETE CASCADE,
    [home_lounge_id]           NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL REFERENCES [ngcp_lounge]([id]),
    [serial_number]            NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [room_id]                  NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL REFERENCES [ngcp_lounge_room]([id]),
    [number]                   BIGINT NULL CHECK ([number] IS NULL OR [number] BETWEEN 1 AND 999),
    [colour_id]                NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL REFERENCES [ngcp_simulator_colour]([id]),
    [motion_platform_model_id] NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL REFERENCES [ngcp_motion_platform_model]([id]),
    [os_version]               NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [spectator_mode]           BIGINT NULL,
    [number_of_screens]        BIGINT NULL,
    [screens_model]            NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [screen_total_resolution]  NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [vr_headset]               BIGINT NULL,
    [vr_headset_model]         NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [vr_headset_resolution]    NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [graphic_card]             NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [processor]                NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [ram_gb]                   FLOAT NULL,
    [storage_gb]               FLOAT NULL,
    [steering_wheel]           NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [odoo_sync_state]          NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL CHECK ([odoo_sync_state] IN (N'pending', N'saved')),
    CONSTRAINT [uq_ngcp_resource_simulator_serial_number] UNIQUE ([serial_number]),
    CONSTRAINT [ck_ngcp_resource_simulator_unassigned] CHECK ([home_lounge_id] IS NOT NULL OR ([room_id] IS NULL AND [number] IS NULL))
);
CREATE UNIQUE INDEX [ux_ngcp_resource_simulator_number] ON [ngcp_resource_simulator] ([home_lounge_id], [number])
    WHERE [home_lounge_id] IS NOT NULL AND [number] IS NOT NULL;

CREATE TABLE [ngcp_resource_state_change] (
    [id]          NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL PRIMARY KEY,
    [resource_id] NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL REFERENCES [ngcp_resource]([id]) ON DELETE CASCADE,
    [from_state]  NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,
    [to_state]    NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [reason]      NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [changed_at]  NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [changed_by]  NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NOT NULL
);

CREATE TABLE [ngcp_simulator_content_sync] (
    [resource_id]             NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL PRIMARY KEY REFERENCES [ngcp_resource_simulator]([resource_id]) ON DELETE CASCADE,
    [status]                  NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [started_at]              NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NULL,
    [completed_at]            NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NULL,
    [available_disk_space_gb] FLOAT NULL,
    [reported_at]             NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL
);

CREATE TABLE [ngcp_external_link] (
    [id]             NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL PRIMARY KEY,
    [entity_type]    NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [entity_id]      NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [system]         NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [role]           NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [external_model] NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [external_id]    NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [external_scope] NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NULL,
    [external_label] NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [created_at]     NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [external_scope_key] AS ISNULL([external_scope], N'') PERSISTED,   -- for the IFNULL index below
    CONSTRAINT [uq_ngcp_external_link_entity] UNIQUE ([entity_type], [entity_id], [system], [role])
);
-- SQLite: UNIQUE (system, IFNULL(external_scope,''), external_model, external_id, role)
CREATE UNIQUE INDEX [ux_ngcp_external_link_target] ON [ngcp_external_link] ([system], [external_scope_key], [external_model], [external_id], [role]);

CREATE TABLE [ngcp_integration_outbox] (
    [id]              NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL PRIMARY KEY,
    [entity_type]     NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [entity_id]       NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [system]          NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [target]          NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [target_state]    NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NOT NULL,
    [reason]          NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [state]           NVARCHAR(150) COLLATE Latin1_General_100_CS_AS NOT NULL CHECK ([state] IN (N'pending', N'done', N'failed', N'superseded')),
    [attempts]        BIGINT NOT NULL DEFAULT 0,
    [last_error]      NVARCHAR(MAX) COLLATE Latin1_General_100_CS_AS NULL,
    [next_attempt_at] NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [last_attempt_at] NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NULL,
    [created_at]      NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NOT NULL,
    [done_at]         NVARCHAR(40)  COLLATE Latin1_General_100_CS_AS NULL
);
CREATE INDEX [ix_ngcp_integration_outbox_pending] ON [ngcp_integration_outbox] ([state], [next_attempt_at]);
GO

-- ---------------------------------------------------------------------------------------------------------------
-- Triggers (SQLite BEFORE ... RAISE(ABORT) -> AFTER ... THROW; same messages)
-- "a IS NOT b" (SQLite null-safe inequality) is written out in full below.
-- ---------------------------------------------------------------------------------------------------------------

-- SQLite: trg_ngcp_room_floor_same_lounge_ins + _upd
CREATE TRIGGER [trg_ngcp_room_floor_same_lounge] ON [ngcp_lounge_room] AFTER INSERT, UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF EXISTS (SELECT 1 FROM deleted) AND NOT (UPDATE([floor_id]) OR UPDATE([lounge_id])) RETURN;
    IF EXISTS (SELECT 1 FROM inserted i LEFT JOIN [ngcp_lounge_floor] f ON f.[id] = i.[floor_id]
               WHERE f.[lounge_id] IS NULL OR f.[lounge_id] <> i.[lounge_id])
        THROW 50001, N'room: the floor belongs to another lounge', 1;
END;
GO

-- SQLite: trg_ngcp_group_member_needs_home
CREATE TRIGGER [trg_ngcp_group_member_needs_home] ON [ngcp_resource_group_member] AFTER INSERT AS
BEGIN
    SET NOCOUNT ON;
    IF EXISTS (SELECT 1 FROM inserted i LEFT JOIN [ngcp_resource] r ON r.[id] = i.[resource_id] WHERE r.[home_lounge_id] IS NULL)
        THROW 50002, N'resource_group_member: a resource without a home lounge is in no group', 1;
END;
GO

-- SQLite: trg_ngcp_resource_home_cleared
CREATE TRIGGER [trg_ngcp_resource_home_cleared] ON [ngcp_resource] AFTER UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([home_lounge_id]) RETURN;
    IF EXISTS (SELECT 1 FROM inserted i
               WHERE i.[home_lounge_id] IS NULL
                 AND (EXISTS (SELECT 1 FROM [ngcp_resource_lounge] rl WHERE rl.[resource_id] = i.[id])
                      OR EXISTS (SELECT 1 FROM [ngcp_resource_group_member] m WHERE m.[resource_id] = i.[id])))
        THROW 50003, N'resource: remove its memberships before clearing its home lounge', 1;
END;
GO

-- SQLite: trg_ngcp_resource_lounge_needs_home + trg_ngcp_resource_lounge_fixture (checked in that order)
CREATE TRIGGER [trg_ngcp_resource_lounge_rules] ON [ngcp_resource_lounge] AFTER INSERT AS
BEGIN
    SET NOCOUNT ON;
    IF EXISTS (SELECT 1 FROM inserted i LEFT JOIN [ngcp_resource] r ON r.[id] = i.[resource_id] WHERE r.[home_lounge_id] IS NULL)
        THROW 50004, N'resource_lounge: a resource without a home lounge is bookable nowhere', 1;
    -- A fixture is bookable in its home lounge only: exactly one membership row, the home lounge.
    IF EXISTS (SELECT 1 FROM inserted i JOIN [ngcp_resource] r ON r.[id] = i.[resource_id]
               WHERE r.[kind] = N'fixture'
                 AND (i.[lounge_id] <> r.[home_lounge_id]
                      OR (SELECT COUNT(*) FROM [ngcp_resource_lounge] rl WHERE rl.[resource_id] = i.[resource_id]) > 1))
        THROW 50005, N'resource_lounge: a fixture is bookable in its home lounge only', 1;
END;
GO

-- SQLite: trg_ngcp_sim_home_ins + _upd
CREATE TRIGGER [trg_ngcp_sim_home] ON [ngcp_resource_simulator] AFTER INSERT, UPDATE AS
BEGIN
    SET NOCOUNT ON;
    IF EXISTS (SELECT 1 FROM deleted) AND NOT (UPDATE([home_lounge_id]) OR UPDATE([room_id])) RETURN;
    IF EXISTS (SELECT 1 FROM inserted i
               LEFT JOIN [ngcp_resource] r ON r.[id] = i.[resource_id]
               LEFT JOIN [ngcp_lounge_room] rm ON rm.[id] = i.[room_id]
               WHERE   -- NEW.home_lounge_id IS NOT resource.home_lounge_id
                       (i.[home_lounge_id] <> r.[home_lounge_id]
                        OR (i.[home_lounge_id] IS NULL AND r.[home_lounge_id] IS NOT NULL)
                        OR (i.[home_lounge_id] IS NOT NULL AND r.[home_lounge_id] IS NULL))
                    OR -- the room must be in that lounge
                       (i.[room_id] IS NOT NULL
                        AND (rm.[lounge_id] IS NULL OR i.[home_lounge_id] IS NULL OR rm.[lounge_id] <> i.[home_lounge_id])))
        THROW 50006, N'resource_simulator: home lounge must match the resource, and the room must be in it', 1;
END;
GO
