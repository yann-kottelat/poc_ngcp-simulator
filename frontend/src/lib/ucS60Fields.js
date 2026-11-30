// UC-S-60 — the field catalogue of "UC-S-60 - Odoo Inventory Fields.md" (Yann, 2026-11-19), one entry per row of
// its three used sections, in the file's order. Drives:
//   - what the UC-S-60 steps surface ("shown": the file's "Shown in UC-S-60 UI" column), and
//   - the fleet detail panel, which shows EVERY field: the NGCP value as stored and the Odoo value read live.
// The "Not used" section of the file is deliberately left out.
//
// ngcp: where NGCP keeps it, as a path into the detail payload (2026-11-19 re-implementation on the target data
//       model): 'resource.<col>', 'simulator.<col>', 'lounge.<col>', 'room.<col>', 'floor.<col>', 'colour.<col>',
//       'motion_platform_model.<col>', 'content_sync.<col>', or 'bookable_in' (list). null when NGCP does not store it.
// odoo: the stock.lot field, null when Odoo does not hold it.
// render: how to show the value — text (default), m2o, bool, date, list, html-link, html-img, html-text, json,
//         lounge-ids, selection.

export const SECTIONS = [
  { id: 'default', title: 'Default fields (every resource, not an extension)' },
  { id: 'bookable', title: 'Bookable resource extension (for the availability engine)' },
  { id: 'simulator', title: 'Simulator extension' },
];

const S = 'X';
const RO = 'X (read only)';
const FILTER = 'X — filtering only';

export const FIELDS = [
  // --- Default fields
  { section: 'default', label: 'Id', shown: S, engine: 'id', odoo: 'x_platform_reference', ngcp: 'resource.id',
    remark: 'NGCP reference of the simulator (uuid), also the availability engine id. Written to Odoo at step 8.' },
  { section: 'default', label: 'Type', shown: S, engine: '(to be added)', odoo: null, ngcp: 'resource.type_code',
    remark: 'Says which extension the resource has: Simulator, Table, Coach, Room…' },

  // --- Bookable resource
  { section: 'bookable', label: 'Internal Reference', shown: S, engine: 'name', odoo: 'ref', ngcp: 'resource.name',
    remark: 'Computed in NextGen: "Sim" + 2-digit number + lounge, or "Unassigned". Written to Odoo at step 8.' },
  { section: 'bookable', label: 'Lounge', shown: S, engine: 'home_lounge_id', odoo: 'x_partner_id', ngcp: 'lounge.name',
    ngcpId: 'lounge.odoo_partner_id', render: 'm2o',
    remark: 'Optional; set at step 5 if the lounge exists, otherwise in lounge onboarding. Written to Odoo if set.' },
  { section: 'bookable', label: 'Kind', shown: '', engine: 'kind', odoo: null, ngcp: 'resource.kind',
    remark: 'From the Type: a simulator is a fixture.' },
  { section: 'bookable', label: 'Bookable lounges', shown: '', engine: 'lounge_ids', odoo: null, ngcp: 'bookable_in', render: 'list-text',
    remark: 'Stored as in the engine: the home lounge is always a row; a fixture has exactly that one. Empty = no home lounge, bookable nowhere.' },
  { section: 'bookable', label: 'Maximum simultaneous bookings', shown: RO, engine: 'max_simultaneous_bookings', odoo: null,
    ngcp: 'resource.max_simultaneous_bookings', remark: 'From the Type: always 1 for a simulator.' },
  { section: 'bookable', label: 'Transfer time override (seconds)', shown: '', engine: 'transfer_time_override_seconds', odoo: null,
    ngcp: 'resource.transfer_time_override_seconds', remark: 'From the Type: always 0 for a simulator.' },
  { section: 'bookable', label: 'Metadata', shown: '', engine: 'metadata', odoo: null, ngcp: 'resource.metadata', render: 'json', remark: 'Free JSON object.' },
  { section: 'bookable', label: 'Protected metadata', shown: '', engine: 'protected_metadata', odoo: null, ngcp: 'resource.protected_metadata', render: 'json',
    remark: 'Free JSON object; needs an extra ability to be set.' },
  { section: 'bookable', label: 'Enabled', shown: RO, engine: 'enabled', odoo: null, ngcp: 'resource.enabled', render: 'bool',
    remark: 'Follows the service state: No while in maintenance (at creation or any time later), Yes in service.' },

  // --- Simulator extension
  { section: 'simulator', label: 'Lot/Serial Number', shown: S, odoo: 'name', ngcp: 'simulator.serial_number', remark: 'Cross-reference between NGCP and Odoo.' },
  { section: 'simulator', label: 'Simulator Model', shown: S, odoo: 'product_id', ngcp: null, render: 'm2o', remark: 'The Odoo product the simulator was built as.' },
  { section: 'simulator', label: 'Active Simulator', shown: FILTER, odoo: 'x_active', ngcp: null, render: 'bool', remark: 'In use (Yes) or retired (No). Step 2 lists Yes only.' },
  { section: 'simulator', label: 'Date of Production', shown: '', odoo: 'x_date_of_production', ngcp: null, render: 'date' },
  { section: 'simulator', label: 'Date of Installation', shown: '', odoo: 'x_date_of_installation', ngcp: null, render: 'date' },
  { section: 'simulator', label: 'Operating time (hours)', shown: '', odoo: 'x_usage_hours', ngcp: null, remark: 'Added up from Sync History.' },
  { section: 'simulator', label: 'Idle time (hours)', shown: '', odoo: 'x_idle_hours', ngcp: null, remark: 'Added up from Sync History.' },
  { section: 'simulator', label: 'Sync History', shown: '', odoo: 'x_sync_log_ids', ngcp: null, render: 'list' },
  { section: 'simulator', label: 'Maintenance History', shown: '', odoo: 'x_maintenance_log_ids', ngcp: null, render: 'list' },
  { section: 'simulator', label: 'Maintenance Status', shown: '', odoo: 'x_maintenance_status', ngcp: null, render: 'selection',
    remark: 'Computed by Odoo. Not the same as being in maintenance in the platform.' },
  { section: 'simulator', label: 'Hours Since Maintenance', shown: '', odoo: 'x_hours_since_maintenance', ngcp: null, remark: 'Computed by Odoo.' },
  { section: 'simulator', label: 'TeamViewer ID', shown: '', odoo: 'x_teamviewer_id', ngcp: null },
  { section: 'simulator', label: 'TeamViewer Link', shown: '', odoo: 'x_teamviewer_url', ngcp: null, render: 'html-link', remark: 'Computed by Odoo from the TeamViewer ID.' },
  { section: 'simulator', label: 'QR Code for Helpdesk', shown: '', odoo: 'x_qr_code_url', ngcp: null, render: 'html-img' },
  { section: 'simulator', label: 'History of Tickets', shown: '', odoo: 'x_History_Tickets', ngcp: null, render: 'list' },
  { section: 'simulator', label: 'History of Repairs', shown: '', odoo: 'x_History_Repairs', ngcp: null, render: 'list' },
  { section: 'simulator', label: 'Field Service History', shown: '', odoo: 'x_fsm_task_ids', ngcp: null, render: 'list' },
  { section: 'simulator', label: 'Sticker Color', shown: '', odoo: 'x_studio_sticker_color', ngcp: null, remark: 'To become an attribute of the Simulator Color in NextGen.' },
  { section: 'simulator', label: 'Location', shown: '', odoo: 'location_id', ngcp: null, render: 'm2o', remark: 'Odoo stock location. To be updated when a lounge is selected in NGCP (not yet).' },
  { section: 'simulator', label: 'Company', shown: '', odoo: 'company_id', ngcp: null, render: 'm2o' },
  { section: 'simulator', label: 'Owner', shown: FILTER, odoo: 'x_owner', ngcp: null, render: 'm2o',
    remark: 'Step 2 lists RU-owned simulators only. To be updated when a lounge is selected in NGCP (not yet).' },
  { section: 'simulator', label: 'Room', shown: S, odoo: null, ngcp: 'room.name', remark: 'From the rooms defined for the lounge.' },
  { section: 'simulator', label: 'Floor', shown: S, odoo: null, ngcp: 'floor.name', remark: 'The room’s floor — not stored on the simulator.' },
  { section: 'simulator', label: 'Simulator Number', shown: S, odoo: null, ngcp: 'simulator.number', render: 'two-digits', remark: 'Proposed from the Odoo Internal Reference ("Sim 06 …").' },
  { section: 'simulator', label: 'Description', shown: '', odoo: 'note', ngcp: null, render: 'html-text' },
  { section: 'simulator', label: 'Color Code (RAL)', shown: '', odoo: 'x_studio_ral_color_code', ngcp: null, remark: 'To become an attribute of the Simulator Color in NextGen.' },
  { section: 'simulator', label: 'Simulator Color', shown: S, odoo: 'x_studio_color_1', ngcp: 'colour.name', remark: 'Set at step 5; saved to Odoo when set (open question 6).' },
  { section: 'simulator', label: 'OS Version', shown: '', odoo: null, ngcp: 'simulator.os_version' },
  { section: 'simulator', label: 'Motion Platform Model', shown: '', odoo: null, ngcp: 'motion_platform_model.name' },
  { section: 'simulator', label: 'Available Disk Space (GB)', shown: '', odoo: null, ngcp: 'content_sync.available_disk_space_gb' },
  { section: 'simulator', label: 'Spectator Mode', shown: '', odoo: null, ngcp: 'simulator.spectator_mode', render: 'bool' },
  { section: 'simulator', label: 'Last Update By', shown: '', odoo: null, ngcp: 'resource.updated_by' },
  { section: 'simulator', label: 'Gaming content sync - Status', shown: '', odoo: null, ngcp: 'content_sync.status' },
  { section: 'simulator', label: 'Gaming content sync - Started at', shown: '', odoo: null, ngcp: 'content_sync.started_at' },
  { section: 'simulator', label: 'Gaming content sync - Completed at', shown: '', odoo: null, ngcp: 'content_sync.completed_at' },
  { section: 'simulator', label: 'Number of screens', shown: '', odoo: null, ngcp: 'simulator.number_of_screens' },
  { section: 'simulator', label: 'Screens Model', shown: '', odoo: null, ngcp: 'simulator.screens_model' },
  { section: 'simulator', label: 'Screen Total Resolution', shown: '', odoo: null, ngcp: 'simulator.screen_total_resolution' },
  { section: 'simulator', label: 'VR Headset', shown: '', odoo: null, ngcp: 'simulator.vr_headset', render: 'bool' },
  { section: 'simulator', label: 'VR Headset Model', shown: '', odoo: null, ngcp: 'simulator.vr_headset_model' },
  { section: 'simulator', label: 'VR Headset Resolution', shown: '', odoo: null, ngcp: 'simulator.vr_headset_resolution' },
  { section: 'simulator', label: 'Graphic Card', shown: '', odoo: null, ngcp: 'simulator.graphic_card' },
  { section: 'simulator', label: 'Processor', shown: '', odoo: null, ngcp: 'simulator.processor' },
  { section: 'simulator', label: 'RAM (GB)', shown: '', odoo: null, ngcp: 'simulator.ram_gb' },
  { section: 'simulator', label: 'Storage (GB)', shown: '', odoo: null, ngcp: 'simulator.storage_gb' },
  { section: 'simulator', label: 'Steering Wheel', shown: '', odoo: null, ngcp: 'simulator.steering_wheel' },
];

// NGCP value of a field from the details payload (backend DetailsAsync: { resource, simulator, lounge, room, … }).
export function ngcpValue(field, ngcp, path = field.ngcp) {
  if (!path || !ngcp) return undefined;
  const dot = path.indexOf('.');
  if (dot < 0) return ngcp[path];
  const row = ngcp[path.slice(0, dot)];
  return row ? row[path.slice(dot + 1)] : undefined;
}

const norm = (v) => (v === null || v === undefined || v === false ? '' : String(v).trim());

// For a field held in both: do NGCP and Odoo disagree? (Lounge compares the Odoo contact ids.)
export function disagrees(field, ngcp, odoo) {
  if (!field.ngcp || !field.odoo || !odoo || !(field.odoo in odoo)) return false;
  if (field.ngcpId) {
    const id = ngcpValue(field, ngcp, field.ngcpId);
    const oid = Array.isArray(odoo[field.odoo]) ? odoo[field.odoo][0] : null;
    return String(id ?? '') !== String(oid ?? '');
  }
  return norm(ngcpValue(field, ngcp)) !== norm(odoo[field.odoo]);
}
