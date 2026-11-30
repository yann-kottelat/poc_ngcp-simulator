import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { fetchKumoEntities, createKumoEntity, updateKumoEntity, deleteKumoEntity } from '../api.js';
import { describeError } from '../lib/loungeActions.js';
import { FUNCTIONS_BY_NUMBER, FUNCTION_CATALOG_REFERENCE_ONLY, ALL_CATEGORIES } from '../lib/tcposFunctionCatalog.js';

// Added 2026-09-09, per explicit request: "reproduce the till template editor in my app" (a screenshot of
// tcPOS's own "Touch screen keyboard definition" window — ADMIN > Outlets > Till templates > (Configure
// keyboard) button). Scope, per explicit answer to this session's clarifying question: a FULL editable
// designer — drag/resize existing items, add new buttons/info texts/graphics/ABC area placements, save
// back to tcPOS — covering the real window's "Main" (canvas) and "Settings" (alignment toolbar) tabs.
//
// "Layer Functions" (assigning what a key actually DOES — FunctionNum/DataId/SecondaryDataId) was
// originally out of scope, then partially brought in the same day per explicit request ("implement the
// key functionality"): the Key Designer dialog's "Key functionality" section (see KeyDesignerDialog,
// below) now lets you assign a real function by name from a catalog extracted from the manual — see
// tcposFunctionCatalog.js for what's confirmed vs. reference-only. A "New Button" whose function is
// never explicitly set still saves as FunctionNum=0 ("Not used"), same as before this addition.
//
// Backed directly by Kumo's generic CRUD helpers (fetchKumoEntities/createKumoEntity/updateKumoEntity/
// deleteKumoEntity from api.js) against four entities, exactly as confirmed in this session's own read of
// kumo_api_reference_full_v2.md:
//   TilltplEnhancedKeys   — buttons/function keys placed on a layer
//   TilltplInfoTexts      — info-text boxes placed on a layer
//   TilltplGraphicItems   — decorative shapes placed on a layer
//   TilltplAbcAreas       — placement (position/size) of an EXISTING AbcAreas record on a layer; the ABC
//                           area's own content grid is configured elsewhere (ADMIN > Outlets > Abc /
//                           Abc Areas) — this designer only places an already-configured area, it does not
//                           build one from scratch.
//   TilltplLayerParameters — the "Background colour" swatch (BackgroundColor1), the layer background
//                           image, AND (added 2026-09-11, explicit report: "there is 2 components
//                           missing here... Operator Display / Selling List", comparing this canvas
//                           against tcPOS's own "Skin Sample" preview screen) the Selling List and
//                           Operator Display placements (SellingListX/Y/Width/Height/Backcolor/Altcolor,
//                           OpDisplayX/Y/Width/Height/Fgcolor/Bgcolor) — drawn read-only at their
//                           configured position/size (see the two blocks right before visibleItems.map
//                           in the canvas JSX), since each is a single field-set on this one per-layer
//                           record rather than a repeatable placed item the way keys/info/graphics/ABC
//                           areas are — not draggable/resizable/editable here yet. PrintButtons
//                           geometry (PrintButtonsX/Y/Width/Height/PrintbtnFgColor/PrintbtnBgColor) is
//                           still out of scope — not asked for.
//
// OPEN ASSUMPTIONS remain (colour encoding was CONFIRMED WRONG and fixed 2026-09-09 — see the colour
// helpers below):
//  1. Coordinate system: nothing in the manual or API reference states what resolution LocationX/Y are
//     measured against. This app assumes it's the OLD 1024×768 (4:3) / 1024×576 (16:9) per-AspectRatio
//     guess it originally used as the canvas's own reference size (DESIGN_SIZE_BY_ASPECT) — since
//     2026-09-09 the canvas itself renders at a fixed 1920×1080 (DEFAULT_CANVAS_SIZE) instead, so
//     `designScale` (see its own comment near the component's state) scales every item's on-screen
//     position/size up from that assumed old design space to the new one, DISPLAY-ONLY — the raw stored
//     LocationX/Y/Width/Height are never rewritten by this. If a real deployment ever shows the true
//     reference resolution differs from this guess, DESIGN_SIZE_BY_ASPECT is the one place to correct.
//  2. Live writes: this is the FIRST code path in this app that writes to TilltplEnhancedKeys/
//     TilltplInfoTexts/TilltplGraphicItems/TilltplAbcAreas/TilltplLayerParameters. createKumoEntity/
//     updateKumoEntity/deleteKumoEntity themselves are already used elsewhere (Tills, Regions, etc.), but
//     these five entities' actual write behaviour is unconfirmed — same "flag it, verify the first real
//     save" posture TillsManagerPage.jsx and api.js's updateKumoEntity comment already take for new write
//     paths in this app. Try one throwaway button on a disposable template first.
//  3. FunctionNum coverage is PARTIAL, deliberately. The SQL schema's own extended-property comment on
//     this column says "All constants are defined in KeyData class with prefix Key" — a source-code
//     enum this app has no access to. Of tcPOS's full function-key catalog, only ~110 have a number this
//     app can confirm (the manual's own numbered "{Function [N Name]}" chapter); the rest (Total,
//     Subtotal, Payment, Pricelevel, and ~100 more) are documented by NAME ONLY, with no number published
//     anywhere available here. This app will never guess one — see tcposFunctionCatalog.js and the Key
//     functionality section of KeyDesignerDialog (below) for how unconfirmed functions are handled
//     (reference/browse only, plus a raw FunctionNum/DataId/SecondaryDataId field for entering a code you
//     already know, e.g. read off an existing button that performs the same function).
//
// 2026-09-09, later same day, three more explicit fixes/additions to the canvas + Key Designer:
//  a. Corner radius/border width now scale with the canvas's own zoom level (styleFromAppearance's
//     `scale` param) — reported as "the rounded corner is not at scale" (they were rendered at their
//     flat model-unit pixel size regardless of zoom, so a button shrunk by zoom kept a full-size
//     radius/border around it).
//  b. A button's assigned icon (TilltplEnhancedKeys.BitmapId -> Bitmaps.BitmapFile) is now actually
//     fetched and drawn behind the Key Text, both on the canvas and in the Key Designer dialog's own
//     preview — see the KeyIcon component's own comment for exactly what's confirmed vs. guessed about
//     the image format/sizing. Still read-only: this designer has no bitmap PICKER yet (no way to
//     assign/change a BitmapId), only a way to see one that's already set.
//  c. The canvas box no longer clips items past its assumed reference resolution — reported as "the
//     size of the template is not correct... the buttons are cut". It now auto-expands to the actual
//     bounding box of everything placed on the template (any layer), and sits inside its own horizontal
//     scroller instead of being silently shrunk by the page's max-width once zoomed/sized up. The
//     editable "Canvas size" fields still exist, but now only as the reference size alignment (Center
//     Vertical/Horizontal) centers against — not a hard clipping boundary.
//
// 2026-09-09, still later the same day, per "apply the right font and size everywhere in the preview":
// the corner-radius/border-width zoom-scale fix above (item a) had missed FontSize itself — it was still
// rendered at its flat model-unit size regardless of zoom, same bug, just on the one property that fix
// forgot. Fixed in styleFromAppearance alongside it. Separately, TilltplInfoTexts items were rendering
// with NO font at all from their own record — FontName/FontSize/FontAttributes (confirmed present on
// that entity too) were never read, every info box just inherited the canvas's flat 11px default — now
// wired up the same way keys are (falling back to TitleFontName/TitleFontSize/TitleFontAttributes only
// when there's no body Text and the title is standing in as the label).
//
// 2026-09-09, still later: two more reports turned into fixes/additions. (1) "the borders and corners
// are not settable currently" was a real inverted-boolean bug in the Key Designer dialog (see
// KeyDesignerDialog's own comment) — fixed. (2) "the till management [button] don't show the bitmap",
// followed up with a hex dump of a real BitmapFile value AND a screenshot of the real window's own
// "Image" tab, together nailed down what was actually wrong: BitmapTransparency is really an OPACITY
// fraction (default 1 = fully visible), and this app had the direction inverted — a normal, fully-opaque
// bitmap was being rendered at CSS opacity 0 (invisible). Fixed (see KeyIcon's own comment) — this was
// very likely the actual cause of every "icon not showing" report this session, not a format/decode
// issue (the hex dump also confirmed the format is plain PNG, not the Windows .bmp originally guessed
// from the field's name). The same screenshot also confirmed BitmapSizemode's real Fit/Stretch/Crop
// names and BitmapPosition's 5-way "Image Alignment" meaning, both now reflected in a new "Image" tab in
// the Key Designer dialog (Available images picker, Image Alignment, Fit/Stretch/Crop, Opacity, Text
// Space) reproducing the real window's own second tab — added per explicit request.

const ENHANCED_KEYS_PATH = '/api/erp/1.0/TilltplEnhancedKeys';
const INFO_TEXTS_PATH = '/api/erp/1.0/TilltplInfoTexts';
const GRAPHIC_ITEMS_PATH = '/api/erp/1.0/TilltplGraphicItems';
const TILLTPL_ABC_AREAS_PATH = '/api/erp/1.0/TilltplAbcAreas';
const ABC_AREAS_PATH = '/api/erp/1.0/AbcAreas';
const LAYER_PARAMETERS_PATH = '/api/erp/1.0/TilltplLayerParameters';
const SKINS_PATH = '/api/erp/1.0/Skins';
const BITMAPS_PATH = '/api/erp/1.0/Bitmaps';

const PATH_FOR_KIND = {
  key: ENHANCED_KEYS_PATH,
  info: INFO_TEXTS_PATH,
  graphic: GRAPHIC_ITEMS_PATH,
  abc: TILLTPL_ABC_AREAS_PATH,
};

// 2026-09-09: was guessing a reference resolution per TilltplLayouts.AspectRatio (1024x768 /
// 1024x576) with no real evidence behind either number. Per explicit instruction, the reference
// canvas is now just fixed at 1920x1080 (a real, common till-screen resolution) regardless of
// AspectRatio, until/unless a real deployment shows a template that actually needs something else.
// The size stays editable in the toolbar either way, and the visible canvas still auto-expands
// past this to whatever's actually placed (see effectiveCanvasSize below), so this default only
// affects the "Center Vertical/Horizontal" reference box and the canvas's resting size.
const DEFAULT_CANVAS_SIZE = { w: 1920, h: 1080 };

// 2026-09-09, explicit follow-up ("re-scale the original canva to fit the right size according to the
// design"): the ORIGINAL per-AspectRatio guess this app used before DEFAULT_CANVAS_SIZE existed — kept
// here purely as the assumed SOURCE resolution that a template's real LocationX/Y/Width/Height were
// authored against, so on-screen content can be scaled up to fill the new 1920x1080 target instead of
// just sitting tiny in its corner. Still an ASSUMPTION (see header comment's open assumption #1) — not
// confirmed against a live deployment. `designScaleForTemplate()` below derives the per-axis multiplier
// from this to DEFAULT_CANVAS_SIZE; this SOURCE object itself never changes on screen.
const DESIGN_SIZE_BY_ASPECT = { 1: { w: 1024, h: 768 }, 2: { w: 1024, h: 576 } };

function designScaleForTemplate(aspectRatio) {
  const src = DESIGN_SIZE_BY_ASPECT[aspectRatio] || DESIGN_SIZE_BY_ASPECT[1];
  return { x: DEFAULT_CANVAS_SIZE.w / src.w, y: DEFAULT_CANVAS_SIZE.h / src.h };
}

// --- Colour helpers ----------------------------------------------------------
// CONFIRMED 2026-09-09 against a real live button (the "TOTAL" key from this session's Key Designer
// screenshot: real tcPOS shows Background colour 0, 255, 255): the *_Color int32 fields are plain
// 0x00RRGGBB packing (red in the highest of the three bytes, blue in the lowest) — NOT the Delphi/
// COLORREF (0x00BBGGRR) convention originally assumed here. That assumption was wrong: it rendered
// this same button's background as yellow (255, 255, 0) instead of the real cyan (0, 255, 255) — an
// exact red/blue swap. Fixed below; if colours still look wrong after this, it's something else.
function oleColorToCss(value) {
  if (value == null) return 'transparent';
  const n = value >>> 0;
  const r = (n >> 16) & 0xff, g = (n >> 8) & 0xff, b = n & 0xff;
  return `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}
function cssToOleColor(hex) {
  const r = parseInt(hex.slice(1, 3), 16) || 0;
  const g = parseInt(hex.slice(3, 5), 16) || 0;
  const b = parseInt(hex.slice(5, 7), 16) || 0;
  return (r << 16) | (g << 8) | b;
}
function oleColorToRgbText(value) {
  if (value == null) return '—';
  const n = value >>> 0;
  return `${(n >> 16) & 0xff}, ${(n >> 8) & 0xff}, ${n & 0xff}`;
}
// 2026-09-11 (4th pass): tcPOS's own colour fields show a NAME when the value happens to be one of the
// standard 16 (the Selling List window's screenshot reads "White" and, for an unset colour, the greyed
// "Transparent"), and fall back to the plain "r, g, b" readout otherwise (the Display Configuration
// window's screenshot reads "90, 175, 146"). One helper covers both windows.
const NAMED_COLORS = [
  ['Black', 0x000000], ['Maroon', 0x800000], ['Green', 0x008000], ['Olive', 0x808000],
  ['Navy', 0x000080], ['Purple', 0x800080], ['Teal', 0x008080], ['Silver', 0xc0c0c0],
  ['Gray', 0x808080], ['Red', 0xff0000], ['Lime', 0x00ff00], ['Yellow', 0xffff00],
  ['Blue', 0x0000ff], ['Fuchsia', 0xff00ff], ['Aqua', 0x00ffff], ['White', 0xffffff],
  ['Cream', 0xfffbf0], ['Money Green', 0xc0dcc0], ['Sky Blue', 0xa6caf0], ['Medium Gray', 0xa0a0a4],
];
function colorLabel(value) {
  if (value == null) return 'Transparent';
  const n = value >>> 0;
  const named = NAMED_COLORS.find(([, v]) => v === n);
  return named ? named[0] : oleColorToRgbText(value);
}
// Lighten a #rrggbb hex toward white by `amount` (0-1) — used only to fake a gloss/gradient look
// for the Linear/Aqua/Radial fill styles below (see FILL_MODE_OPTIONS); tcPOS's own gradient math
// is not documented anywhere this session found, so this is a plausible approximation, not a
// reproduction of the exact pixels the real till would draw.
function lighten(hex, amount) {
  if (hex === 'transparent') return '#ffffff';
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 0xff, g = (n >> 8) & 0xff, b = n & 0xff;
  const mix = (c) => Math.round(c + (255 - c) * amount);
  return `#${[mix(r), mix(g), mix(b)].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

// --- Font attribute bit flags -----------------------------------------------
// Same "Delphi-era VCL" assumption as the colour encoding above: TFontStyles is normally a bit
// set with fsBold=1, fsItalic=2, fsUnderline=4 (fsStrikeOut=8, unused here) — unconfirmed against
// a live saved value, flip if a saved Bold/Italic checkbox doesn't come back checked after reload.
const FONT_BOLD = 1, FONT_ITALIC = 2, FONT_UNDERLINE = 4;
function fontFlagsFromAttr(attr) {
  const n = Number(attr) || 0;
  return { bold: !!(n & FONT_BOLD), italic: !!(n & FONT_ITALIC), underline: !!(n & FONT_UNDERLINE) };
}
function attrFromFontFlags({ bold, italic, underline }) {
  return (bold ? FONT_BOLD : 0) | (italic ? FONT_ITALIC : 0) | (underline ? FONT_UNDERLINE : 0);
}

// CONFIRMED 2026-09-11 by direct, live, same-record testing — not a schema guess. Yann set one real
// button (Key 7, TillTemplateId 3) through every one of tcPOS Admin's seven "Key Style" row options in
// turn, saving after each, and this app re-pulled the record from Kumo after every single save:
//   Rounded+Linear -> FillMode 0     Rounded+Radial -> FillMode 1     Rounded+Aqua   -> FillMode 2
//   Rounded+Solid  -> FillMode 5     Flat           -> FillMode 4     Image only     -> FillMode 3
// So FillMode is ONE field carrying all seven of that ribbon row's options, not a 4-value gradient-only
// enum with Rounded/Flat/Image only living elsewhere: Rounded is the state where FillMode holds one of
// the four texture values (0/1/2/5) below; Flat (4) and Image only (3) are two more values of the very
// same field, each overriding/disabling the texture choice (see flatActive/roundedActive/imageOnlyActive
// in KeyDesignerDialog, and the FillMode===4/3 handling in styleFromAppearance below). This list is only
// the four texture options shown while Rounded is active — Flat and Image only are their own buttons in
// the Key Style row, not entries here (see the `kd-toolbar-row` right above this one in the JSX).
const FILL_MODE_OPTIONS = [
  { value: 0, label: 'Linear' },
  { value: 1, label: 'Radial' },
  { value: 2, label: 'Aqua' },
  { value: 5, label: 'Solid' },
];

// Added 2026-09-09 for the Key Designer's new "Image" tab — see KeyIcon's own comment above for how
// these two guessed enum mappings were derived from the real window's own "Image" tab screenshot
// (Fit/Stretch/Crop size picker; a 5-way Image Alignment pad). Numbers are still unconfirmed guesses.
const SIZEMODE_OPTIONS = [
  { value: 0, label: 'Fit' },
  { value: 1, label: 'Stretch' },
  { value: 2, label: 'Crop' },
];
// 2026-09-10: values CONFIRMED against a real physical till (tested one alignment at a time, all 5) —
// 0=Top, 1=Left, 2=Bottom, 3=Right, 4=Center. Previously guessed as 0=Center/1=Left/2=Right/3=Top/
// 4=Bottom, which was wrong for every value except Left (which happened to coincide). See project
// memory's "confirmed BitmapPosition mapping" section for the test log.
// --- Info panel (TilltplInfoTexts) constants ---------------------------------
// Added 2026-09-11 (5th pass) for the "Info Panel Designer" window (screenshots of both its tabs
// supplied). Field mapping is 1:1 against the real DDL for `tilltpl_info_texts`, which is fully known:
// id, till_template_id, layer_num, function_num, data_id, border_style, title_text, title_position,
// title_bg_color, title_fg_color, title_font_name, title_font_size, title_font_attributes, fg_color,
// bg_color, font_name, font_size, font_attributes, location_x/y, width, height, text, bitmap_id,
// bitmap_position, apply_skin, border_color. Every control in that window lands on one of these.
//
// BorderStyle is a real 3-value enum in the Kumo schema (TilltplInfoTextsBorderStyleEnum: 0,1,2) with
// no member names published, so these are matched to the ribbon's own button order
// (No borders / Square / Rounded) — ASSUMED, not confirmed.
const INFO_BORDER_STYLES = [
  { value: 0, label: 'No borders' },
  { value: 1, label: 'Square' },
  { value: 2, label: 'Rounded' },
];
// The Title Style ribbon's 5-way pad (left / up / red X / down / right). TitlePosition is a bare
// number in both the schema and the DDL — NO enum, no names — so this numbering is the button
// BitmapPosition mapping (0=Top,1=Left,2=Bottom,3=Right,4=Center, confirmed 2026-09-10 on a real till)
// applied on the assumption that tcPOS reused it here, with the centre slot reading as "no title bar"
// to match the red X. UNCONFIRMED — the raw stored value is shown next to the pad so a real-system
// comparison can settle it, rather than this being quietly presented as fact.
const TITLE_POSITION_BUTTONS = [
  { value: 0, glyph: '▲', col: 2, row: 1, title: 'Title above the body' },
  { value: 1, glyph: '◀', col: 1, row: 2, title: 'Title left of the body' },
  { value: 4, glyph: '✕', col: 2, row: 2, title: 'No title bar' },
  { value: 3, glyph: '▶', col: 3, row: 2, title: 'Title right of the body' },
  { value: 2, glyph: '▼', col: 2, row: 3, title: 'Title below the body' },
];
const COMMON_FONTS = ['Bai Jamjuree', 'Arial', 'Tahoma', 'Segoe UI', 'Verdana', 'Calibri', 'Courier New'];

// The Function combo's contents, transcribed from the user manual's "Admin - Key designer - 'New info'
// button" chapter (TCPOS.net_UserManual_V8.2.1, p.943-946) — the authoritative list of info panel
// types, in the manual's own categories and wording.
//
// IMPORTANT: the manual publishes the NAMES but no numeric codes for these, and the DB column is
// `function_num`. Unlike function KEYS (which have a "List of Function Keys {Function} in numeric
// order" chapter this app already mined into tcposFunctionCatalog.js), there is no such chapter for
// info panels, and no lookup table for them in the tcPOS database either — the list is hardcoded in
// the tcPOS Admin client, so codes can only come from a live system.
//
// TEN are now known and are marked below; the rest stay `number: null`, meaning the dropdown cannot
// select them and raw FunctionNum remains the authoritative field. Add more as they are confirmed —
// each `sample` string (what tcPOS's own preview substitutes when a panel has no fixed body text)
// starts rendering on the canvas and in the designer the moment its code is filled in.
//
// The codes are NOT sequential and do NOT follow the combo's order: 1, 2, 3, 4, 5, 9, 10, 12, 20, 21
// for info text / operator / subtotal / articles count / course / pricelevel / customer / date-time /
// shop / till. An earlier "maybe they just run in combo order" hunch (floated when 9 was the only known
// value) is therefore FALSIFIED — do not try to interpolate the missing ones, they have to be read off
// a real system one by one.
const INFO_FUNCTION_CATALOG = [
  { name: 'Function undefined', category: 'Messages and images', params: false, number: null },
  { name: 'Fixed text', category: 'Messages and images', params: false, number: null },
  { name: 'Info text', category: 'Messages and images', params: true, number: 1 },
  { name: 'File distribution set', category: 'Messages and images', params: true, number: null },
  { name: 'Date/time', category: 'Environments', params: false, number: 12, sample: '01/01/2007\n13:32:45' },
  { name: 'Current shop', category: 'Environments', params: false, number: 20, sample: '123 Sample Shop' },
  { name: 'Current till', category: 'Environments', params: false, number: 21, sample: '123 Sample Till' },
  // FunctionNum 9 = Current pricelevel. The one code recovered from real data rather than asked for:
  // this project's archived `kumo-api-validation-report.json` captured a live TilltplInfoTexts row from
  // the lab system — Id 16, TillTemplateId 2, LayerNum 1, FunctionNum 9, TitleText "Pricelevel",
  // DataId null — and "Current pricelevel" is the only catalog entry that panel can be. Strong, but the
  // evidence is the panel's own (operator-chosen) title, not a published mapping, so it is one step
  // weaker than the BitmapPosition values that were tested directly on a till. Sample text follows the
  // pattern of the four read off a real canvas ("123 Sample Shop"/"Till"/"Operator"); extrapolated, not
  // observed.
  { name: 'Current pricelevel', category: 'Environments', params: false, number: 9, sample: '123 Sample Pricelevel' },
  { name: 'Current operator', category: 'Environments', params: true, number: 2, sample: '123 Sample Operator' },
  { name: 'Current table', category: 'Environments', params: false, number: null },
  { name: 'Current seat', category: 'Environments', params: false, number: null },
  { name: 'Current course', category: 'Environments', params: true, number: 5 },
  { name: 'Current guests number', category: 'Environments', params: false, number: null },
  { name: 'Table owner', category: 'Environments', params: false, number: null },
  { name: 'Customer info', category: 'Customer', params: false, number: 10, sample: '123ABC Sample Customer Name' },
  { name: 'Customer info (extended)', category: 'Customer', params: false, number: null },
  { name: 'Selected article information', category: 'Sell', params: true, number: null },
  { name: 'Promotion suggested sale', category: 'Sell', params: false, number: null },
  { name: 'VAT information', category: 'Sell', params: false, number: null },
  { name: 'Articles count', category: 'Sell', params: false, number: 4 },
  { name: 'Extended article information', category: 'Sell', params: true, number: null },
  { name: 'Subtotal', category: 'Transaction closing', params: false, number: 3, sample: '1,234.50' },
  { name: 'Subtotal without tax', category: 'Transaction closing', params: false, number: null, sample: '1,234.50' },
  { name: 'Amount to pay', category: 'Transaction closing', params: false, number: null, sample: '1,234.50' },
  { name: 'Payments resume', category: 'Transaction closing', params: true, number: null },
  { name: 'Divide/split information', category: 'Transaction closing', params: false, number: null },
  { name: 'Software version', category: 'Software', params: false, number: null },
  { name: 'Computer name', category: 'Computer', params: false, number: null },
  { name: 'Handheld levels', category: 'Handheld', params: false, number: null },
  { name: 'PosConnectors Diagnostic Status', category: 'PosConnector', params: false, number: null },
  { name: 'Online/offline', category: 'DB connection', params: false, number: null },
  { name: 'Connect and send info', category: 'DB connection', params: false, number: null },
  { name: 'Loyalty provider Status', category: 'DB connection', params: false, number: null },
];
function infoFunctionByNumber(n) {
  if (n == null) return null;
  return INFO_FUNCTION_CATALOG.find((f) => f.number != null && f.number === Number(n)) || null;
}

const POSITION_BUTTONS = [
  { value: 0, glyph: '▲', col: 2, row: 1, title: 'Top' },
  { value: 1, glyph: '◂', col: 1, row: 2, title: 'Left' },
  { value: 4, glyph: '●', col: 2, row: 2, title: 'Center' },
  { value: 3, glyph: '▸', col: 3, row: 2, title: 'Right' },
  { value: 2, glyph: '▼', col: 2, row: 3, title: 'Bottom' },
];

// Resolves what a button actually looks like right now.
//
// 2026-09-09, two corrections in the same day:
//  1st: switched from "always read from the assigned Skin whenever ApplySkin is true" to "always read
//  the button's own stored fields, full stop" — based on the manual's "Button style" chapter, which
//  describes Apply Skin as a one-time COPY that seeds the button's own fields and then unlocks
//  further editing, not a live pass-through.
//  2nd (this one): reverted back to live resolution from the Skin while ApplySkin is on — the 1st
//  correction broke the actual visible behaviour ("the skin is not applied anymore to the preview"),
//  so whatever the manual's wording technically implies, matching real observed behaviour wins.
//  ApplySkin=true + a loaded skin now means "render from the Skin's Key* fields, live", same as the
//  very first version of this designer. The one-time copy-on-match (skinToKeyStylePatch, below) still
//  runs when Apply Skin is switched on, so the button's OWN fields are left holding sensible values
//  for whenever it's un-matched later — but rendering itself always prefers the live Skin while
//  matched. Font SIZE and Bold/Italic/Underline still always come from the button's own fields
//  regardless (Skins has no per-key equivalent for either — confirmed against the Skins schema).
function resolveKeyAppearance(item, skin) {
  const useSkin = !!item.ApplySkin && !!skin;
  return {
    fgColor: useSkin ? skin.KeyFgColor : item.FgColor,
    bgColor: useSkin ? skin.KeyBgColor : item.BgColor,
    borderColor: useSkin ? skin.KeyBorderColor : item.BorderColor,
    fontName: (useSkin ? skin.KeyFontName : item.FontName) || 'Arial',
    fontSize: item.FontSize || 10,
    fontAttributes: item.FontAttributes,
    fillMode: (useSkin ? skin.KeyFillMode : item.FillMode) ?? 0,
    cornerTopleft: !!(useSkin ? skin.KeyCornerTopleft : item.CornerTopleft),
    cornerTopright: !!(useSkin ? skin.KeyCornerTopright : item.CornerTopright),
    cornerBottomleft: !!(useSkin ? skin.KeyCornerBottomleft : item.CornerBottomleft),
    cornerBottomright: !!(useSkin ? skin.KeyCornerBottomright : item.CornerBottomright),
    cornerRadius: (useSkin ? skin.KeyCornerRadius : item.CornerRadius) || 0,
    drawShadow: !!(useSkin ? skin.KeyDrawShadow : item.DrawShadow),
    drawBorders: !!(useSkin ? skin.KeyDrawBorders : item.DrawBorders),
    borderWidth: (useSkin ? skin.KeyBorderWidth : item.BorderWidth) || 1,
    leftBorder: useSkin ? !!skin.KeyLeftBorder : item.LeftBorder !== false,
    topBorder: useSkin ? !!skin.KeyTopBorder : item.TopBorder !== false,
    rightBorder: useSkin ? !!skin.KeyRightBorder : item.RightBorder !== false,
    bottomBorder: useSkin ? !!skin.KeyBottomBorder : item.BottomBorder !== false,
  };
}

// The one-time "match a skin to this button" copy — called only when the Key Designer dialog's
// Apply Skin toggle goes OFF→ON (see KeyDesignerDialog). Mirrors the button's own Key* fields from
// the Skin; FontSize/FontAttributes are left untouched since Skins has no per-key equivalent for
// either (confirmed against the Skins entity schema — it has KeyFontName but no KeyFontSize/
// KeyFontAttributes).
function skinToKeyStylePatch(skin) {
  return {
    FgColor: skin.KeyFgColor, BgColor: skin.KeyBgColor, BorderColor: skin.KeyBorderColor,
    ...(skin.KeyFontName ? { FontName: skin.KeyFontName } : {}),
    FillMode: skin.KeyFillMode ?? 0,
    CornerTopleft: !!skin.KeyCornerTopleft, CornerTopright: !!skin.KeyCornerTopright,
    CornerBottomleft: !!skin.KeyCornerBottomleft, CornerBottomright: !!skin.KeyCornerBottomright,
    CornerRadius: skin.KeyCornerRadius ?? 0,
    DrawShadow: !!skin.KeyDrawShadow, DrawBorders: !!skin.KeyDrawBorders,
    BorderWidth: skin.KeyBorderWidth ?? 1,
    LeftBorder: !!skin.KeyLeftBorder, TopBorder: !!skin.KeyTopBorder,
    RightBorder: !!skin.KeyRightBorder, BottomBorder: !!skin.KeyBottomBorder,
  };
}

// Turns a resolved appearance (above) into real CSS — the single source of truth both the canvas
// preview and the Key Designer dialog's own live preview render through, so they can't drift apart.
//
// `scale` added 2026-09-09 per explicit report ("the rounded corner is not at scale"): the canvas
// multiplies every item's LocationX/Y/Width/Height by its zoom level, but CornerRadius/BorderWidth are
// stored (and were being rendered) as flat pixel counts with no relation to that zoom — so at any zoom
// below 1.0 the corners/borders stayed full-size while the button shrank around them, looking
// over-rounded/over-bordered relative to the button's own on-screen size. Passing the canvas's zoom in
// as `scale` keeps both proportional to whatever size the button is actually drawn at; the Key Designer
// dialog's own preview box isn't zoomed (it's a fixed-size box), so it calls this with the default
// scale of 1 — i.e. unchanged from before this fix.
function styleFromAppearance(a, scale = 1) {
  const style = {};
  const bg = oleColorToCss(a.bgColor);
  // FillMode CONFIRMED 2026-09-11 by live same-record testing (see FILL_MODE_OPTIONS' header comment) —
  // 0=Linear, 1=Radial, 2=Aqua, 5=Solid (flat single color, no gradient), 4=Flat, 3=Image only. Flat and
  // Image only aren't fill textures at all; both render as a plain solid fill here, and Image only goes
  // further below by also suppressing the border/shadow chrome so the bitmap is the only thing drawn.
  const isFlat = a.fillMode === 4;
  const isImageOnly = a.fillMode === 3;
  if (a.fillMode === 0) style.background = `linear-gradient(180deg, ${lighten(bg, 0.35)}, ${bg})`;
  else if (a.fillMode === 1) style.background = `radial-gradient(circle at 35% 30%, ${lighten(bg, 0.45)}, ${bg} 75%)`;
  else if (a.fillMode === 2) style.background = `linear-gradient(180deg, ${lighten(bg, 0.55)} 0%, ${bg} 55%, ${bg} 100%)`;
  else style.background = bg; // 5 (Solid), 4 (Flat), 3 (Image only, background largely moot under the bitmap)
  style.color = oleColorToCss(a.fgColor);
  // Corner booleans/CornerRadius are real per-corner rounding fields (confirmed via the tcPOS DB schema's
  // own column comments) — they're just a separate axis from Key Style. Flat (FillMode 4) is the one
  // state that's confirmed to override them at render time regardless of their stored values (Yann's
  // report: "when Flat is selected, corner radius and corners must be ignored") — everything else
  // (Rounded with any texture, or Image only) renders the stored per-corner radius normally.
  const r = isFlat ? 0 : a.cornerRadius * scale;
  style.borderRadius = `${a.cornerTopleft ? r : 0}px ${a.cornerTopright ? r : 0}px ${a.cornerBottomright ? r : 0}px ${a.cornerBottomleft ? r : 0}px`;
  if (a.drawBorders && !isImageOnly) {
    const bw = Math.max(0.75, a.borderWidth * scale);
    const bc = oleColorToCss(a.borderColor);
    style.borderTop = a.topBorder ? `${bw}px solid ${bc}` : 'none';
    style.borderRight = a.rightBorder ? `${bw}px solid ${bc}` : 'none';
    style.borderBottom = a.bottomBorder ? `${bw}px solid ${bc}` : 'none';
    style.borderLeft = a.leftBorder ? `${bw}px solid ${bc}` : 'none';
  } else {
    style.border = 'none';
  }
  if (a.drawShadow && !isImageOnly) style.boxShadow = `${2 * scale}px ${3 * scale}px ${7 * scale}px rgba(0,0,0,0.45)`;
  style.fontFamily = `${a.fontName}, Arial, sans-serif`;
  // FontSize was the one property this scale fix originally missed (2026-09-09, follow-up report
  // "apply the right font and size everywhere in the preview"): same bug as CornerRadius/BorderWidth
  // above — the model's FontSize is a flat point/pixel count with no relation to canvas zoom, so it was
  // rendering at full size regardless of how small the button itself had been zoomed down to. The Key
  // Designer dialog's preview box isn't zoomed (scale stays 1 there), so this is unchanged for it.
  style.fontSize = Math.max(scale < 1 ? 5 : 8, Math.round(a.fontSize * scale));
  const flags = fontFlagsFromAttr(a.fontAttributes);
  style.fontWeight = flags.bold ? 700 : 400;
  style.fontStyle = flags.italic ? 'italic' : 'normal';
  style.textDecoration = flags.underline ? 'underline' : 'none';
  return style;
}

// --- Button icon (Bitmap) ----------------------------------------------------
// TilltplEnhancedKeys.BitmapId is a FK to the shared `Bitmaps` entity (confirmed against
// kumo_api_reference_full_v2.md: Id/Code/Description/Transparent/LayerImage/ButtonImage/
// ForceTransmission/FileCrc/BitmapFile). `BitmapFile` is typed `byte` — Kumo's OpenAPI convention for
// that is a base64-encoded string, which is what's assumed below.
//
// FORMAT CONFIRMED 2026-09-09: a hex dump of a real decoded BitmapFile value was supplied — it starts
// `89 50 4E 47 0D 0A 1A 0A`, the exact 8-byte PNG file signature (not a Windows .bmp/Delphi TBitmap as
// originally guessed from the field's name), followed by a valid IHDR chunk (500×500, 8-bit, colour type
// 6 = truecolour+alpha). So these are ordinary PNGs with real transparency, not raw bitmaps at all. Given
// this, and that a wrongly-labelled data: URI mime type often still decodes fine anyway (browsers mostly
// sniff the real image format from its magic bytes rather than trusting the declared mime), the format
// itself was very likely never actually the blocking issue — see the Opacity bug noted below for what
// really was. image/png now leads the tried list, kept first since it's the one actually confirmed; the
// rest stay as a fallback chain for any older/different bitmap that isn't PNG.
// BitmapSizemode/BitmapPosition/BitmapTransparency were undocumented guesses until 2026-09-09, when a
// screenshot of the real Key Designer's own "Image" tab (Clear Image / Available images / Image
// Alignment / a Fit-Stretch-Crop size picker / Opacity / Text Space) confirmed what they actually are:
//  - BitmapTransparency IS labelled "Opacity" there, spinner 0-100 defaulting to 100 (fully visible) —
//    i.e. the stored double (0-1, confirmed range in the API reference) is the OPACITY fraction itself
//    (1 = fully opaque), not "how transparent" as originally guessed. That original guess had it
//    backwards (`1 - transparency`): a perfectly normal button at its default 100%/1.0 was being
//    rendered at CSS opacity 0 — invisible — which is almost certainly why an icon "wasn't displayed"
//    with no error/placeholder showing at all (the image loaded and decoded fine; it was just invisible).
//    Fixed below: opacity is now the raw value, clamped to [0,1].
//  - BitmapSizemode's real options are named Fit / Stretch / Crop (the screenshot's ribbon shows
//    "Stretch Image" as the active choice, with Fit/Stretch/Crop as the pickable set) — three genuinely
//    different behaviours, not the flat fill-vs-contain binary guessed before. Mapped below to CSS
//    object-fit contain/fill/cover respectively. The exact NUMBER for each (which of 0-3 means Fit vs.
//    Stretch vs. Crop, and what the 4th enum value is) is still not confirmed — this guesses 0=Fit,
//    1=Stretch, 2=Crop, 3=falls back to Fit — flip these if a saved button's picked mode doesn't match
//    what reloads.
//  - BitmapPosition is the screenshot's "Image Alignment" 5-way pad (centre + up/down/left/right) —
//    originally guessed as 0=centre/1=left/2=right/3=top/4=bottom, then 2026-09-10's real button
//    screenshot (see KeyBody's own comment below) confirmed what the layout for a non-centre alignment
//    actually LOOKS like: the icon in its own region hugging that edge, Key Text in a separate
//    non-overlapping strip — not one full-bleed image with text overlaid, which was this app's previous
//    (wrong) approach. Later the same day, the NUMBERING itself was tested directly against a real
//    physical till (all 5 values, one at a time) and turned out to be a different permutation: the
//    CONFIRMED real order is 0=Top, 1=Left, 2=Bottom, 3=Right, 4=Center (Left was the only one that
//    happened to coincide with the original guess). `POSITION_BUTTONS` and every `position === N` check
//    in KeyBody now use this confirmed numbering.
//  - "Text Space" (the screenshot's other, disabled-in-that-shot field) is TilltplEnhancedKeys.TextArea
//    (int32, 25-50) — since 2026-09-10 this is wired into the actual rendered layout (see KeyBody): it's
//    the percentage of the button given to the Key Text strip whenever BitmapPosition isn't Centre.
// 2026-09-10: this used to also take a `position` prop and map it straight to CSS object-position
// (e.g. 3/"Top" -> 'center top'), stretching/cropping the SAME image to hug one edge of the full
// button box. A real button screenshot supplied this session showed that's not what "Image Alignment"
// actually looks like in tcPOS: a Top-aligned icon sits in its own smaller region across the TOP of the
// button, with the Key Text in a separate plain strip below it — not one image object-positioned inside
// the full box with text overlaid on top. That real split-region layout is now built in `KeyBody` below;
// KeyIcon itself is only ever asked to fill whatever box it's given (the full button for Center, or one
// of KeyBody's two regions otherwise) — it no longer needs to know which edge it's meant to hug.
function KeyIcon({ base64, sizemode, transparency }) {
  const [mimeIndex, setMimeIndex] = useState(0);
  const mimes = ['image/png', 'image/bmp', 'image/x-ms-bmp', 'image/jpeg', 'image/gif', 'image/webp'];
  if (!base64) return null;
  const opacity = transparency == null ? 1 : Math.max(0, Math.min(1, transparency));
  const objectFit = sizemode === 1 ? 'fill' : sizemode === 2 ? 'cover' : 'contain'; // 0/3/other -> Fit
  if (mimeIndex >= mimes.length) {
    return (
      <div
        title="An icon is assigned here but this browser couldn't decode it as any tried image format"
        style={{
          position: 'absolute', inset: 4, border: '1px dashed rgba(120,0,0,0.5)', borderRadius: 3,
          display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10,
          color: 'rgba(120,0,0,0.7)', pointerEvents: 'none', background: 'rgba(255,255,255,0.35)',
        }}
      >
        🖼✕
      </div>
    );
  }
  return (
    <img
      src={`data:${mimes[mimeIndex]};base64,${base64}`}
      onError={() => setMimeIndex((i) => i + 1)}
      alt=""
      style={{
        position: 'absolute', inset: 0, width: '100%', height: '100%',
        objectFit, objectPosition: 'center', opacity, pointerEvents: 'none',
      }}
    />
  );
}

// 2026-09-10, explicit follow-up with a real button screenshot ("TILL MANAGEMENT" — icon across the top,
// its own text label in a plain strip below, no overlap): renders a key/button's icon + Key Text together,
// shared by both the canvas (renderItem) and the Key Designer dialog's own "Key Preview" box so the two
// can never drift apart. Two distinct layouts, chosen by `position` (BitmapPosition):
//
// - Center (4, null/undefined, or no icon at all) — UNCHANGED from before this request, per explicit
//   instruction ("Center must render as it is rendering at the moment"): the icon (if any) fills the
//   ENTIRE button, Key Text is centred on top of it with a text-shadow for legibility against whatever's
//   underneath. This is the only mode where icon and text ever overlap.
// - Top/Left/Bottom/Right (0/1/2/3) — a real split layout: the button is divided into an ICON region and
//   a separate, non-overlapping TEXT region, stacked in a column (Top/Bottom) or row (Left/Right)
//   depending on which edge the icon hugs, matching the real screenshot. `TextArea` ("Text Space" on the
//   Image tab, 25-50, same default of 35 used there) is the percentage of the cross-axis given to the
//   TEXT region; the icon gets the rest. This is also the first place TextArea actually affects the
//   rendered layout (previously saved but completely unused — see the scope-boundaries note in project
//   memory). BitmapSizemode (Fit/Stretch/Crop) still governs how the icon fills ITS region, same as
//   always — only the region's own size/position is new here.
//
// 2026-09-10 CONFIRMED against a real physical till, all 5 values tested one at a time (see project
// memory's "confirmed BitmapPosition mapping" section for the full test log): the real enum is
// 0=Top, 1=Left, 2=Bottom, 3=Right, 4=Center — NOT the originally guessed 0=Center/1=Left/2=Right/
// 3=Top/4=Bottom. Every `position === N` check below (and `POSITION_BUTTONS`' own values) was updated
// to this confirmed numbering. Any button whose alignment was set THROUGH THIS DESIGNER before this fix
// landed was saved with the OLD wrong numbers and needs to be re-picked/re-saved to display correctly.
//
// `label` is the raw Key Text (no placeholder baked in by the caller) — `placeholder` is what to show
// instead ONLY when there's no icon either (e.g. "(button)"). 2026-09-10, follow-up request with two
// icon screenshots ("if there is no text on the button, only the icon must appear"): when an icon IS
// assigned and Key Text is empty, no text/placeholder is rendered at all, and (for the split layouts)
// no text region is reserved either — the icon simply fills the whole button, same as a Center icon does.
function KeyBody({ iconEntry, sizemode, transparency, position, textArea, label, placeholder }) {
  const hasIcon = iconEntry?.status === 'ready';
  const hasText = !!label;
  if (hasIcon && !hasText) {
    return <KeyIcon base64={iconEntry.base64} sizemode={sizemode} transparency={transparency} />;
  }
  if (!hasIcon || position == null || position === 4) {
    return (
      <>
        {hasIcon && <KeyIcon base64={iconEntry.base64} sizemode={sizemode} transparency={transparency} />}
        <span style={hasIcon ? { position: 'relative', zIndex: 1, textShadow: '0 1px 2px rgba(0,0,0,0.6), 0 0 4px rgba(255,255,255,0.4)' } : undefined}>
          {hasText ? label : placeholder}
        </span>
      </>
    );
  }
  const textPct = Math.max(0, Math.min(100, textArea ?? 35));
  const column = position === 0 || position === 2; // Top(0)/Bottom(2) -> stacked vertically
  const textFirst = position === 2 || position === 3; // Bottom(2)/Right(3) -> text region comes first
  const iconRegion = (
    <div style={{
      position: 'relative', flexShrink: 0, overflow: 'hidden',
      ...(column ? { height: `${100 - textPct}%`, width: '100%' } : { width: `${100 - textPct}%`, height: '100%' }),
    }}
    >
      <KeyIcon base64={iconEntry.base64} sizemode={sizemode} transparency={transparency} />
    </div>
  );
  const textRegion = (
    <div style={{
      flexShrink: 0, overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center',
      ...(column ? { height: `${textPct}%`, width: '100%' } : { width: `${textPct}%`, height: '100%' }),
    }}
    >
      <span>{label}</span>
    </div>
  );
  return (
    <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: column ? 'column' : 'row' }}>
      {textFirst ? textRegion : iconRegion}
      {textFirst ? iconRegion : textRegion}
    </div>
  );
}

function getKey(item) { return `${item.kind}:${item._localId}`; }

let nextTempId = 1;
function tempId() { return `new-${nextTempId++}`; }

function defaultKeyItem(templateId, layerNum, x, y) {
  return {
    kind: 'key', _localId: tempId(), _isNew: true,
    TillTemplateId: templateId, LayerNum: layerNum,
    FunctionNum: 0, DataId: null, SecondaryDataId: null, KeyText: 'New button',
    FgColor: cssToOleColor('#000000'), BgColor: cssToOleColor('#f0f0f0'), BorderColor: cssToOleColor('#999999'),
    FontName: 'Arial', FontSize: 10, FontAttributes: 0,
    LocationX: x, LocationY: y, Width: 140, Height: 70,
    FillMode: 5, CornerTopleft: false, CornerTopright: false, CornerBottomleft: false, CornerBottomright: false,
    CornerRadius: 0, DrawShadow: false, DrawBorders: true, BitmapId: null, BitmapPosition: null,
    BitmapTransparency: null, BorderWidth: 1, AccessLevel: null, ApplySkin: false,
    LeftBorder: true, TopBorder: true, RightBorder: true, BottomBorder: true, BitmapSizemode: null, TextArea: null,
  };
}
function defaultInfoItem(templateId, layerNum, x, y) {
  return {
    kind: 'info', _localId: tempId(), _isNew: true,
    TillTemplateId: templateId, LayerNum: layerNum,
    FunctionNum: 0, DataId: null, BorderStyle: 1,
    TitleText: '', TitlePosition: 0, TitleBgColor: null, TitleFgColor: null, TitleFontName: null,
    TitleFontSize: null, TitleFontAttributes: null,
    FgColor: cssToOleColor('#000000'), BgColor: cssToOleColor('#ffffff'),
    FontName: 'Arial', FontSize: 10, FontAttributes: 0,
    LocationX: x, LocationY: y, Width: 160, Height: 40,
    Text: 'New info', BitmapId: null, BitmapPosition: null, ApplySkin: false, BorderColor: cssToOleColor('#999999'),
  };
}
function defaultGraphicItem(templateId, layerNum, x, y) {
  return {
    kind: 'graphic', _localId: tempId(), _isNew: true,
    TillTemplateId: templateId, LayerNum: layerNum,
    GraphicType: 0, BorderColor: cssToOleColor('#333333'), FillColor: cssToOleColor('#dddddd'),
    Radius: 0, ArrowShape: null, LineDirection: null, BorderWidth: 1,
    LocationX: x, LocationY: y, Width: 100, Height: 100,
  };
}
function defaultAbcPlacement(templateId, layerNum, abcAreaId, x, y) {
  return {
    kind: 'abc', _localId: tempId(), _isNew: true,
    TillTemplateId: templateId, LayerNum: layerNum, AbcAreaId: abcAreaId,
    LocationX: x, LocationY: y, Width: 260, Height: 320, ApplySkin: false,
  };
}

function toBody(item) {
  const { kind, _localId, _isNew, _dirty, _deleted, ...body } = item;
  return body;
}

export default function TillKeyboardDesigner({ proxyCall, tillTemplate, onClose }) {
  const templateId = tillTemplate.Id;
  const [layerNum, setLayerNum] = useState(1);
  const [items, setItems] = useState([]);
  const [layerParamsList, setLayerParamsList] = useState([]);
  // 2026-09-11 (2nd pass): which layer-singleton element's configuration window is open, if any
  // ('opdisplay' | 'sellinglist' | null). These two are NOT entries in the `items` array (they are
  // single fields on this layer's one TilltplLayerParameters record, not repeatable placed items), so
  // they can't reuse `editingKey`/the Key Designer path the way buttons do.
  const [layerElementDialog, setLayerElementDialog] = useState(null);
  // 2026-09-11 (3rd pass, "use double click to open the popup and click will select, then we can move
  // it or resize it"): pending drag/resize geometry for those same two elements, keyed
  // 'opdisplay' | 'sellinglist' -> { x, y, w, h } in STORED design-space units. A drag can't write
  // through patchLayerParams on every mousemove the way patchItem does for real items — patchLayerParams
  // is an immediate Kumo update/create, so that would fire one HTTP request per pixel. Instead the
  // gesture updates this local draft (which the canvas renders from, so dragging stays smooth) and the
  // final geometry is written ONCE on mouse-up, then the draft is dropped.
  const [layerGeomDraft, setLayerGeomDraft] = useState({});
  // The window-level mouseup handler lives in an effect with a narrow dep list, so it would close over a
  // stale commit function; this ref always points at the current one.
  const commitLayerGeomRef = useRef(null);
  const [abcAreaOptions, setAbcAreaOptions] = useState([]);
  const [selectedAbcAreaToPlace, setSelectedAbcAreaToPlace] = useState('');
  const [selection, setSelection] = useState(new Set());
  const [lastSelected, setLastSelected] = useState(null);
  const [zoom, setZoom] = useState(0.6);
  const [canvasSize, setCanvasSize] = useState(DEFAULT_CANVAS_SIZE);
  // 2026-09-09: raising the default reference canvas to 1920x1080 (see DEFAULT_CANVAS_SIZE above) made a
  // flat 0.6 starting zoom arbitrary. First implementation (same day) fit it to the page's available CSS
  // width. 2026-09-10 explicit follow-up overrode that: "1920x1080 must be pixel to pixel in my screen.
  // So if my resolution is higher it must be taken into consideration. the scale must be taken into
  // consideration as well" — "pixel to pixel" means one canvas design-pixel must equal one REAL PHYSICAL
  // screen pixel, not one CSS pixel. Those are NOT the same thing on any display with OS/browser scaling
  // (`window.devicePixelRatio` != 1) — which is most HiDPI/Retina/4K screens, and plenty of ordinary
  // Windows displays running 125%/150%/200% scaling: a CSS-declared "1920px" there actually measures
  // 1920 × devicePixelRatio physical pixels, i.e. LARGER on screen than a real 1920×1080 till. Dividing
  // the starting zoom by the real `devicePixelRatio` corrects for that, so the canvas is physically the
  // same pixel size on screen as an actual 1920×1080 till display would be — regardless of how many
  // physical pixels THIS monitor has ("if my resolution is higher") or how the OS scales it. This
  // intentionally no longer caps itself to the page's available width the way the previous version did
  // (pixel accuracy takes priority per the explicit "must be" wording) — the horizontally-scrolling
  // wrapper this box already sits in still handles a window too narrow to show the whole thing at once.
  // Still only the STARTING zoom — the slider is untouched afterwards, so a later manual zoom change (or
  // editing the "Canvas size" fields) never gets silently overridden by this.
  const canvasWrapRef = useRef(null);
  useLayoutEffect(() => {
    const dpr = window.devicePixelRatio || 1;
    // Round DOWN to the zoom slider's own 0.05 step so this can never render very slightly OVER
    // physical-pixel-accurate (e.g. 1920.4 physical px) due to floating-point rounding.
    const pixelPerfect = Math.floor((1 / dpr) * 20) / 20;
    setZoom(Math.max(0.25, Math.min(1.5, pixelPerfect)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // 2026-09-09, explicit follow-up ("re-scale the original canva to fit the right size according to the
  // design"): every item's LocationX/Y/Width/Height is assumed to have been authored against the OLD
  // per-AspectRatio reference (DESIGN_SIZE_BY_ASPECT — 1024x768 / 1024x576), not the new 1920x1080
  // DEFAULT_CANVAS_SIZE. `designScale` is the per-axis multiplier from that old assumed design space up
  // to the new one, applied at DISPLAY time only (renderItem, contentBounds, centering, drag/resize
  // conversion) — the raw LocationX/Y/Width/Height in `items` state, and whatever gets saved back to
  // tcPOS, are NEVER multiplied by this. That's deliberate: it keeps this purely a rendering transform,
  // so loading the same template twice, or dragging/saving a button, can never compound or drift the
  // stored coordinates — only how big they're drawn on screen changes. `uniformDesignScale` is a single
  // scalar (geometric mean of the two axes) for properties that aren't a width/height pair — corner
  // radius, border width, font size — since AspectRatio 1's old guess (1024x768, 4:3) doesn't scale
  // evenly onto 1920x1080 (16:9) the way AspectRatio 2's does (1024x576 is already exactly 16:9, so its
  // x/y scale is identical); those keys will see a slightly-approximated radius/border/font scale.
  const designScale = useMemo(() => designScaleForTemplate(tillTemplate.AspectRatio), [tillTemplate.AspectRatio]);
  const uniformDesignScale = Math.sqrt(designScale.x * designScale.y);
  const [loadStatus, setLoadStatus] = useState({ text: '', cls: '' });
  const [saveStatus, setSaveStatus] = useState({ text: '', cls: '' });
  const [itemErrors, setItemErrors] = useState({});
  const [addOffset, setAddOffset] = useState(0);
  const [templateSkin, setTemplateSkin] = useState(null);
  const [skinLoadStatus, setSkinLoadStatus] = useState('');
  const [editingKey, setEditingKey] = useState(null);
  const [bitmapCache, setBitmapCache] = useState({});
  const [allBitmaps, setAllBitmaps] = useState(null); // null = not loaded yet; [] once loaded
  const [allBitmapsStatus, setAllBitmapsStatus] = useState('');
  // 2026-09-11, explicit follow-up while fixing Key Style preset gating: "take into consideration the
  // layer background image as well" — TilltplLayerParameters has its OWN BitmapId/BitmapPosition (see
  // "Layer background image" section below), separate from any per-button icon, and this designer only
  // ever read the layer's BackgroundColor1 swatch before. Local toggle for showing the background-image
  // picker inline next to the existing colour swatch (kept collapsed by default so the toolbar doesn't
  // grow for templates that don't use one).
  const [showBgImagePicker, setShowBgImagePicker] = useState(false);

  const dragRef = useRef(null);
  const canvasRef = useRef(null);

  // Added 2026-09-09 for the Key Designer's new "Image" tab — a real image PICKER (the real window's
  // "Available images" gallery) needs the full Bitmaps catalog, not just the handful already referenced
  // by buttons on this template. Deliberately lazy: only fetched the first time someone opens the Image
  // tab on any button, not on template load, since `fetchKumoEntities(Bitmaps)` pages through EVERY
  // bitmap in the whole system (shared across every template/skin/printer) — exactly the fetch the
  // by-id cache above was built to avoid doing eagerly. Cached for the rest of this designer session.
  function loadAllBitmapsOnce() {
    if (allBitmaps !== null || allBitmapsStatus === 'loading') return;
    setAllBitmapsStatus('loading');
    fetchKumoEntities(proxyCall, BITMAPS_PATH).then((res) => {
      if (Array.isArray(res?.data)) {
        setAllBitmaps(res.data);
        setAllBitmapsStatus('');
        // Fold these into the same by-id cache the canvas/dialog preview read from, so a bitmap this
        // gallery just fetched doesn't get fetched AGAIN by-id the moment it's picked and rendered.
        setBitmapCache((prev) => {
          const next = { ...prev };
          res.data.forEach((b) => { if (b?.Id != null && b.BitmapFile) next[b.Id] = { status: 'ready', base64: b.BitmapFile }; });
          return next;
        });
      } else {
        setAllBitmapsStatus('error');
      }
    });
  }

  async function loadAll() {
    setLoadStatus({ text: 'Loading keyboard items…', cls: '' });
    const [keysRes, infosRes, graphicsRes, abcPlacementsRes, layerParamsRes, abcAreasRes] = await Promise.all([
      fetchKumoEntities(proxyCall, ENHANCED_KEYS_PATH),
      fetchKumoEntities(proxyCall, INFO_TEXTS_PATH),
      fetchKumoEntities(proxyCall, GRAPHIC_ITEMS_PATH),
      fetchKumoEntities(proxyCall, TILLTPL_ABC_AREAS_PATH),
      fetchKumoEntities(proxyCall, LAYER_PARAMETERS_PATH),
      fetchKumoEntities(proxyCall, ABC_AREAS_PATH),
    ]);
    const forThis = (res) => (Array.isArray(res?.data) ? res.data.filter((r) => r.TillTemplateId === templateId) : []);
    const loaded = [
      ...forThis(keysRes).map((r) => ({ kind: 'key', _localId: r.Id, ...r })),
      ...forThis(infosRes).map((r) => ({ kind: 'info', _localId: r.Id, ...r })),
      ...forThis(graphicsRes).map((r) => ({ kind: 'graphic', _localId: r.Id, ...r })),
      ...forThis(abcPlacementsRes).map((r) => ({ kind: 'abc', _localId: r.Id, ...r })),
    ];
    setItems(loaded);
    setLayerParamsList(forThis(layerParamsRes));
    if (Array.isArray(abcAreasRes?.data)) setAbcAreaOptions(abcAreasRes.data);
    setLoadStatus({ text: '', cls: '' });
  }

  useEffect(() => {
    loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [templateId]);

  // The template's assigned Skin (TillTemplates.SkinId) — the source "apply skin" resolves a
  // button's appearance from when its own ApplySkin flag is on. A template with no skin assigned
  // just means every button on it is effectively forced to "set completely" (see the Apply Skin
  // button's disabled state in the dialog below).
  useEffect(() => {
    let cancelled = false;
    if (tillTemplate.SkinId == null) { setTemplateSkin(null); setSkinLoadStatus(''); return; }
    setSkinLoadStatus('Loading skin…');
    fetchKumoEntities(proxyCall, SKINS_PATH).then((res) => {
      if (cancelled) return;
      const found = Array.isArray(res?.data) ? res.data.find((s) => s.Id === tillTemplate.SkinId) : null;
      setTemplateSkin(found || null);
      setSkinLoadStatus(found ? '' : 'Skin not found.');
    });
    return () => { cancelled = true; };
  }, [proxyCall, tillTemplate.SkinId]);

  // 2026-09-10: this used to fetch the image behind every button's BitmapId with one GET per distinct
  // Bitmap record, all fired in parallel the moment `items` loaded (`proxyCall('GET',
  // `${BITMAPS_PATH}/${id}`)`, no retry on failure). Real-world testing this session showed that burst
  // of concurrent per-id requests silently fails to load at least some icons on a template's first
  // render — no error surfaced anywhere, they just never appear — while opening ANY button's Key
  // Designer "Image" tab (which calls `loadAllBitmapsOnce` below, using the single paginated LIST
  // endpoint `fetchKumoEntities(BITMAPS_PATH)`) reliably "fixed" every other button's missing icon on
  // the same canvas too, not just the one being edited — proof the list endpoint succeeds where the
  // per-id burst doesn't, since both write into the same shared `bitmapCache`. Rather than chase the
  // exact cause of the per-id burst's unreliability (a concurrency limit somewhere between here and
  // Kumo? rate limiting? something else?) with no way to inspect the real network traffic remotely,
  // this switches the canvas's OWN eager load to that same already-proven-reliable bulk path — fired
  // automatically as soon as any visible item actually needs a bitmap, instead of only lazily once an
  // Image tab happens to be opened. Trade-off: this now fetches the WHOLE Bitmaps catalog (shared
  // across every template/skin/printer) up front rather than just the handful this template needs —
  // deliberately accepted here because a template whose buttons don't reliably show their own icons
  // isn't usable, and reliability wins; revisit if a real deployment's total Bitmaps catalog turns out
  // large enough to make this noticeably slow (see project memory for the full context).
  useEffect(() => {
    const needsAnyBitmap = items.some((it) => it.kind === 'key' && it.BitmapId != null);
    // 2026-09-11: a layer's own background image (TilltplLayerParameters.BitmapId — see "Layer background
    // image" section below) is fetched through this exact same shared bitmapCache/loadAllBitmapsOnce
    // path, so it needs to eagerly trigger this same load too — otherwise it would hit the identical
    // "only shows up after opening some button's Image tab" bug this effect was written to fix, just for
    // the layer background instead of a button's icon.
    const layerNeedsBitmap = layerParamsList.some((lp) => lp.LayerNum === layerNum && lp.BitmapId != null);
    if (needsAnyBitmap || layerNeedsBitmap) loadAllBitmapsOnce();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, layerParamsList, layerNum]);

  // Bounding box of everything actually placed on this template (any layer) — used below to make sure
  // the visible canvas is always at least big enough to show every item without clipping it, regardless
  // of whether the "Canvas size" fields' assumed reference resolution (see header comment's open
  // assumption #1) happens to be too small for this particular till. Reported 2026-09-09: buttons were
  // being cut off at the right/bottom edge because the canvas container was sized to exactly
  // canvasSize.w/h (with overflow:hidden) while several real items' LocationX/Y + Width/Height already
  // extended past that assumed 1024-wide reference box.
  // Converted through `designScale` (2026-09-09) so this stays in the same DISPLAY-space units as
  // `canvasSize`/DEFAULT_CANVAS_SIZE (1920x1080) — items' raw LocationX/Y/Width/Height are in the OLD
  // assumed design space, not this one, so comparing them to canvasSize unconverted would be comparing
  // two different unit scales.
  const contentBounds = useMemo(() => {
    let maxRight = 0, maxBottom = 0;
    items.forEach((it) => {
      if (it._deleted) return;
      maxRight = Math.max(maxRight, ((it.LocationX || 0) + (it.Width || 0)) * designScale.x);
      maxBottom = Math.max(maxBottom, ((it.LocationY || 0) + (it.Height || 0)) * designScale.y);
    });
    return { w: maxRight, h: maxBottom };
  }, [items, designScale.x, designScale.y]);
  // The visible canvas box: at least the declared "Canvas size" (still what centerVertical/
  // centerHorizontal center against — that's a deliberate choice of reference screen size, not just
  // "whatever's on it right now"), but never smaller than what's actually placed, plus a little
  // breathing room so the last item isn't flush against the edge.
  const effectiveCanvasSize = {
    w: Math.max(canvasSize.w, contentBounds.w + 24),
    h: Math.max(canvasSize.h, contentBounds.h + 24),
  };

  const visibleItems = useMemo(
    () => items.filter((it) => it.LayerNum === layerNum && !it._deleted),
    [items, layerNum],
  );
  const currentLayerParams = layerParamsList.find((lp) => lp.LayerNum === layerNum) || null;
  // 2026-09-11: the layer's own background image, read from the same shared bitmapCache every button
  // icon reads from (see "Layer background image" section above/below) — `status === 'ready'` once
  // `loadAllBitmapsOnce` (triggered eagerly whenever this layer has one, same as for button icons) has
  // actually fetched it.
  const layerBgBitmapEntry = currentLayerParams?.BitmapId != null ? bitmapCache[currentLayerParams.BitmapId] : null;

  // --- Operator Display / Selling List (TilltplLayerParameters singletons) --------------------
  // 2026-09-11 (2nd pass, after "still missing the Selling List"): `DisplayApplySkin` and
  // `ListboxApplySkin` are REAL persisted booleans on TilltplLayerParameters (confirmed in the raw
  // KUMO swagger alongside the layer-level `ApplySkin`), and the Skins entity carries its own
  // `OpDisplayFgcolor`/`OpDisplayBgcolor`/`SellingListBackcolor`/`SellingListAltcolor`. So these two
  // elements resolve their colours exactly like a button's ApplySkin does: live from the assigned
  // Skin while the flag is on, from the layer's own fields while it's off. That is what the real
  // "Display Configuration" window's "Apply skin" checkbox (screenshot) is bound to.
  const opDisplaySkinned = !!currentLayerParams?.DisplayApplySkin && !!templateSkin;
  const sellingListSkinned = !!currentLayerParams?.ListboxApplySkin && !!templateSkin;
  const opDisplayFg = opDisplaySkinned ? templateSkin.OpDisplayFgcolor : currentLayerParams?.OpDisplayFgcolor;
  const opDisplayBg = opDisplaySkinned ? templateSkin.OpDisplayBgcolor : currentLayerParams?.OpDisplayBgcolor;
  const sellingListBack = sellingListSkinned ? templateSkin.SellingListBackcolor : currentLayerParams?.SellingListBackcolor;
  const sellingListAlt = sellingListSkinned ? templateSkin.SellingListAltcolor : currentLayerParams?.SellingListAltcolor;
  // Both are drawn only once ALL FOUR of their own X/Y/Width/Height are stored — an element tcPOS has
  // never positioned on this layer has nowhere to be drawn. This is the single most likely reason the
  // Selling List looked "missing" while the Operator Display showed up, so it is now reported
  // explicitly in the toolbar instead of just silently rendering nothing.
  const opDisplayPlaced = !!currentLayerParams && currentLayerParams.OpDisplayX != null && currentLayerParams.OpDisplayY != null
    && currentLayerParams.OpDisplayWidth != null && currentLayerParams.OpDisplayHeight != null;
  const sellingListPlaced = !!currentLayerParams && currentLayerParams.SellingListX != null && currentLayerParams.SellingListY != null
    && currentLayerParams.SellingListWidth != null && currentLayerParams.SellingListHeight != null;
  // Defaults offered by each dialog's "Place on canvas" button, in STORED design-space units (the same
  // space LocationX/Y live in — designScale is a display-only transform, see its own comment above).
  const modelSpace = {
    w: Math.max(1, Math.round(canvasSize.w / designScale.x)),
    h: Math.max(1, Math.round(canvasSize.h / designScale.y)),
  };
  const defaultOpDisplayGeometry = {
    OpDisplayX: 8, OpDisplayY: 8,
    OpDisplayWidth: Math.round(modelSpace.w * 0.34), OpDisplayHeight: 54,
  };
  const defaultSellingListGeometry = {
    SellingListX: 8, SellingListY: 70,
    SellingListWidth: Math.round(modelSpace.w * 0.34), SellingListHeight: Math.round(modelSpace.h * 0.55),
  };

  // --- Operator Display / Selling List as selectable, draggable, resizable elements -------------
  // 2026-09-11 (3rd pass). They are still NOT in the `items` array — they are single fields on the
  // layer's one TilltplLayerParameters record, so they have no _localId, no kind, and nothing for
  // getKey/patchItem/saveAll to work with. Rather than fake item rows (which saveAll would then try to
  // POST as keys/infos/graphics), they get synthetic selection keys of their own, 'layer:opdisplay' and
  // 'layer:sellinglist', that join the SAME `selection` Set and the SAME dragRef gesture machinery.
  // Everything else that walks the selection (getSelectedItems, deleteSelected, the alignment toolbar,
  // selectionBounds, the detail panel) filters `items` by key, so these two keys are simply invisible to
  // all of it — no special-casing needed there, and no risk of one being saved or deleted as an item.
  const LAYER_ELEMENT_KEYS = { opdisplay: 'layer:opdisplay', sellinglist: 'layer:sellinglist' };
  // Effective geometry = the in-flight drag draft if there is one, else what's stored on the record.
  const opDisplayGeom = layerGeomDraft.opdisplay || (opDisplayPlaced ? {
    x: currentLayerParams.OpDisplayX, y: currentLayerParams.OpDisplayY,
    w: currentLayerParams.OpDisplayWidth, h: currentLayerParams.OpDisplayHeight,
  } : null);
  const sellingListGeom = layerGeomDraft.sellinglist || (sellingListPlaced ? {
    x: currentLayerParams.SellingListX, y: currentLayerParams.SellingListY,
    w: currentLayerParams.SellingListWidth, h: currentLayerParams.SellingListHeight,
  } : null);

  function layerGeomPatch(which, g) {
    return which === 'opdisplay'
      ? { OpDisplayX: g.x, OpDisplayY: g.y, OpDisplayWidth: g.w, OpDisplayHeight: g.h }
      : { SellingListX: g.x, SellingListY: g.y, SellingListWidth: g.w, SellingListHeight: g.h };
  }
  // Called on mouse-up (and by the detail panel's numeric fields). Writes once, then clears the draft so
  // the element goes back to rendering from the record. If the write fails the draft is dropped anyway
  // and the element visibly snaps back to its stored position — same failure behaviour as the layer
  // background colour, which also writes straight through.
  async function commitLayerGeometry(which) {
    const g = layerGeomDraft[which];
    if (!g) return;
    await patchLayerParams(layerGeomPatch(which, g));
    setLayerGeomDraft((d) => { const next = { ...d }; delete next[which]; return next; });
  }
  commitLayerGeomRef.current = commitLayerGeometry;
  // A draft belongs to the layer it was started on - switching layers drops it rather than risking it
  // being written onto the newly selected layer's record.
  useEffect(() => { setLayerGeomDraft({}); }, [layerNum]);

  // Mirrors handleItemMouseDown for a layer element: select (shift/ctrl to add to the current
  // selection) and arm the same dragRef gesture, tagged with `layerWhich` so the shared mousemove
  // handler knows to route the delta into layerGeomDraft instead of patchItem.
  function handleLayerElementMouseDown(e, which, mode) {
    e.stopPropagation();
    e.preventDefault();
    const key = LAYER_ELEMENT_KEYS[which];
    const geom = which === 'opdisplay' ? opDisplayGeom : sellingListGeom;
    if (!geom) return;
    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    let nextSelection;
    if (additive) {
      nextSelection = new Set(selection);
      if (nextSelection.has(key)) nextSelection.delete(key); else nextSelection.add(key);
    } else {
      nextSelection = new Set([key]);
    }
    setSelection(nextSelection);
    setLastSelected(key);
    const snapshot = new Map([[key, { ...geom }]]);
    dragRef.current = { mode, targetKey: key, layerWhich: which, startX: e.clientX, startY: e.clientY, snapshot };
  }

  function getItemByKey(key) { return items.find((it) => getKey(it) === key); }
  function getSelectedItems() { return items.filter((it) => selection.has(getKey(it))); }

  function patchItem(key, patch) {
    // `...it` already carries `_isNew` forward unchanged — this only needs to flag the row as having a
    // pending change; saveAll() below checks `_isNew` before `_dirty`, so a still-new row stays routed to
    // create, not update, regardless of this flag.
    setItems((prev) => prev.map((it) => (getKey(it) === key ? { ...it, ...patch, _dirty: true } : it)));
  }
  function applyToSelected(updaterFn) {
    setItems((prev) => prev.map((it) => (selection.has(getKey(it)) ? { ...it, ...updaterFn(it), _dirty: true } : it)));
  }

  function nextAddPosition() {
    const off = addOffset % 8;
    setAddOffset((n) => n + 1);
    return { x: 20 + off * 18, y: 20 + off * 18 };
  }
  function addButton() { const { x, y } = nextAddPosition(); setItems((prev) => [...prev, defaultKeyItem(templateId, layerNum, x, y)]); }
  function addInfo() { const { x, y } = nextAddPosition(); setItems((prev) => [...prev, defaultInfoItem(templateId, layerNum, x, y)]); }
  function addGraphic() { const { x, y } = nextAddPosition(); setItems((prev) => [...prev, defaultGraphicItem(templateId, layerNum, x, y)]); }
  function addAbcPlacement() {
    if (!selectedAbcAreaToPlace) return;
    const { x, y } = nextAddPosition();
    setItems((prev) => [...prev, defaultAbcPlacement(templateId, layerNum, Number(selectedAbcAreaToPlace), x, y)]);
  }

  function deleteSelected() {
    setItems((prev) => prev
      .map((it) => (selection.has(getKey(it)) ? (it._isNew ? null : { ...it, _deleted: true }) : it))
      .filter(Boolean));
    setSelection(new Set());
    setLastSelected(null);
  }

  // --- Selection + drag/resize -----------------------------------------------
  function handleItemMouseDown(e, key, mode) {
    e.stopPropagation();
    e.preventDefault();
    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    let nextSelection;
    if (additive) {
      nextSelection = new Set(selection);
      if (nextSelection.has(key)) nextSelection.delete(key); else nextSelection.add(key);
    } else if (selection.has(key) && selection.size > 1 && mode === 'move') {
      nextSelection = selection;
    } else {
      nextSelection = new Set([key]);
    }
    setSelection(nextSelection);
    setLastSelected(key);
    const snapshot = new Map();
    items.forEach((it) => { if (nextSelection.has(getKey(it))) snapshot.set(getKey(it), { x: it.LocationX, y: it.LocationY, w: it.Width, h: it.Height }); });
    dragRef.current = { mode, targetKey: key, startX: e.clientX, startY: e.clientY, snapshot };
  }

  useEffect(() => {
    function onMove(e) {
      const ds = dragRef.current;
      if (!ds) return;
      // Divides by `zoom * designScale` (not just `zoom`) so a screen-pixel drag converts back to the
      // SAME raw model-space delta that gets stored — renderItem below draws each item's raw units at
      // `zoom * designScale`, so dragging must invert that exact factor or the item would visibly lag
      // behind/outrun the cursor once designScale != 1 (2026-09-09, see designScale's own comment above).
      const dxModel = Math.round((e.clientX - ds.startX) / (zoom * designScale.x));
      const dyModel = Math.round((e.clientY - ds.startY) / (zoom * designScale.y));
      // 2026-09-11 (3rd pass): a layer element (Operator Display / Selling List) drags through exactly
      // the same delta math as a real item, but lands in layerGeomDraft instead of patchItem — see
      // handleLayerElementMouseDown above for why these two can't be items. Deliberately no grouped
      // move: they are singletons on the layer record, so a multi-select drag only moves real items.
      if (ds.layerWhich) {
        const pos = ds.snapshot.get(ds.targetKey);
        if (!pos) return;
        let next;
        if (ds.mode === 'move') {
          next = { ...pos, x: pos.x + dxModel, y: pos.y + dyModel };
        } else {
          const corner = ds.mode.slice('resize-'.length);
          let { x, y, w, h } = pos;
          if (corner.includes('e')) w = Math.max(20, pos.w + dxModel);
          if (corner.includes('s')) h = Math.max(20, pos.h + dyModel);
          if (corner.includes('w')) { w = Math.max(20, pos.w - dxModel); x = pos.x + dxModel; }
          if (corner.includes('n')) { h = Math.max(20, pos.h - dyModel); y = pos.y + dyModel; }
          next = { x, y, w, h };
        }
        setLayerGeomDraft((d) => ({ ...d, [ds.layerWhich]: next }));
        return;
      }
      if (ds.mode === 'move') {
        ds.snapshot.forEach((pos, key) => patchItem(key, { LocationX: pos.x + dxModel, LocationY: pos.y + dyModel }));
      } else {
        const pos = ds.snapshot.get(ds.targetKey);
        if (!pos) return;
        // ds.mode is "resize-nw"/"resize-ne"/"resize-sw"/"resize-se" — take only the corner suffix
        // (chars after "resize-") when testing for 'n'/'s'/'e'/'w'. Testing the FULL mode string here
        // was a real bug: the word "resize" itself contains both 'e' and 's', so every corner used to
        // behave like the south-east one — caught while sanity-checking this file before delivery.
        const corner = ds.mode.slice('resize-'.length);
        let { x, y, w, h } = pos;
        if (corner.includes('e')) w = Math.max(20, pos.w + dxModel);
        if (corner.includes('s')) h = Math.max(20, pos.h + dyModel);
        if (corner.includes('w')) { w = Math.max(20, pos.w - dxModel); x = pos.x + dxModel; }
        if (corner.includes('n')) { h = Math.max(20, pos.h - dyModel); y = pos.y + dyModel; }
        patchItem(ds.targetKey, { LocationX: x, LocationY: y, Width: w, Height: h });
      }
    }
    function onUp() {
      // A layer element's drag is written to tcPOS once, here, rather than on every mousemove (see
      // commitLayerGeometry). A plain click leaves no draft behind, so selecting one writes nothing.
      const ds = dragRef.current;
      dragRef.current = null;
      if (ds?.layerWhich && commitLayerGeomRef.current) commitLayerGeomRef.current(ds.layerWhich);
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom, designScale.x, designScale.y]);

  // --- Alignment toolbar (manual's "Settings" tab operations) -----------------
  function sameHeight() {
    const ref = lastSelected && getItemByKey(lastSelected);
    if (!ref) return;
    applyToSelected(() => ({ Height: ref.Height }));
  }
  function sameWidth() {
    const ref = lastSelected && getItemByKey(lastSelected);
    if (!ref) return;
    applyToSelected(() => ({ Width: ref.Width }));
  }
  // canvasSize.w/h are in the new 1920x1080 DISPLAY space; item Height/Width are still in the OLD raw
  // design space (designScale is a display-only transform, never applied to stored values — see its own
  // comment above) — divide canvasSize back down to that same raw space before centering against it, or
  // this would center against the wrong reference size once designScale != 1 (2026-09-09).
  function centerVertical() { applyToSelected((it) => ({ LocationY: Math.round((canvasSize.h / designScale.y - it.Height) / 2) })); }
  function centerHorizontal() { applyToSelected((it) => ({ LocationX: Math.round((canvasSize.w / designScale.x - it.Width) / 2) })); }
  function removeVerticalSpace() {
    const sel = getSelectedItems().slice().sort((a, b) => a.LocationY - b.LocationY);
    if (sel.length < 2) return;
    let cursor = sel[0].LocationY + sel[0].Height;
    sel.slice(1).forEach((it) => { patchItem(getKey(it), { LocationY: cursor }); cursor += it.Height; });
  }
  function removeHorizontalSpace() {
    const sel = getSelectedItems().slice().sort((a, b) => a.LocationX - b.LocationX);
    if (sel.length < 2) return;
    let cursor = sel[0].LocationX + sel[0].Width;
    sel.slice(1).forEach((it) => { patchItem(getKey(it), { LocationX: cursor }); cursor += it.Width; });
  }
  function selectionBounds() {
    const sel = getSelectedItems();
    if (sel.length === 0) return null;
    const minX = Math.min(...sel.map((it) => it.LocationX));
    const minY = Math.min(...sel.map((it) => it.LocationY));
    const maxRight = Math.max(...sel.map((it) => it.LocationX + it.Width));
    const maxBottom = Math.max(...sel.map((it) => it.LocationY + it.Height));
    return { minX, minY, maxRight, maxBottom };
  }
  function alignLeft() { const b = selectionBounds(); if (b) applyToSelected(() => ({ LocationX: b.minX })); }
  function alignRight() { const b = selectionBounds(); if (b) applyToSelected((it) => ({ LocationX: b.maxRight - it.Width })); }
  function alignTop() { const b = selectionBounds(); if (b) applyToSelected(() => ({ LocationY: b.minY })); }
  function alignBottom() { const b = selectionBounds(); if (b) applyToSelected((it) => ({ LocationY: b.maxBottom - it.Height })); }
  function alignHMiddle() { const b = selectionBounds(); if (b) applyToSelected((it) => ({ LocationY: Math.round((b.minY + b.maxBottom) / 2 - it.Height / 2) })); }
  function alignVMiddle() { const b = selectionBounds(); if (b) applyToSelected((it) => ({ LocationX: Math.round((b.minX + b.maxRight) / 2 - it.Width / 2) })); }

  // --- Layer background colour (TilltplLayerParameters) -----------------------
  async function setLayerBackground(hex) {
    const value = cssToOleColor(hex);
    if (currentLayerParams) {
      const result = await updateKumoEntity(proxyCall, LAYER_PARAMETERS_PATH, currentLayerParams.Id, { BackgroundColor1: value });
      if (result.ok) setLayerParamsList((prev) => prev.map((lp) => (lp.Id === currentLayerParams.Id ? { ...lp, BackgroundColor1: value } : lp)));
    } else {
      const result = await createKumoEntity(proxyCall, LAYER_PARAMETERS_PATH, { TillTemplateId: templateId, LayerNum: layerNum, BackgroundColor1: value, SellingListScalefont: false, ApplySkin: false, DisplayApplySkin: false, ListboxApplySkin: false });
      if (result.ok) setLayerParamsList((prev) => [...prev, result.data]);
    }
  }

  // --- Layer background IMAGE (TilltplLayerParameters.BitmapId/BitmapPosition) ------------------
  // 2026-09-11, explicit follow-up ("take into consideration the layer background image as well"):
  // TilltplLayerParameters carries its own BitmapId (FK -> Bitmaps) + BitmapPosition, entirely separate
  // from a button's own icon — this is the whole LAYER's background picture, sitting behind every
  // button/info/graphic/ABC item on it, distinct from (and layered under) the plain BackgroundColor1
  // swatch above. Mirrors `setLayerBackground`'s create-or-update shape so a layer with no
  // TilltplLayerParameters row yet still gets one created the first time an image is picked.
  async function patchLayerParams(patch) {
    if (currentLayerParams) {
      const result = await updateKumoEntity(proxyCall, LAYER_PARAMETERS_PATH, currentLayerParams.Id, patch);
      if (result.ok) setLayerParamsList((prev) => prev.map((lp) => (lp.Id === currentLayerParams.Id ? { ...lp, ...patch } : lp)));
    } else {
      const result = await createKumoEntity(proxyCall, LAYER_PARAMETERS_PATH, { TillTemplateId: templateId, LayerNum: layerNum, SellingListScalefont: false, ApplySkin: false, DisplayApplySkin: false, ListboxApplySkin: false, ...patch });
      if (result.ok) setLayerParamsList((prev) => [...prev, result.data]);
    }
  }
  function pickLayerBitmap(b) {
    // No BitmapSizemode/BitmapTransparency fields exist on this entity (confirmed against the API
    // reference — TilltplLayerParameters only has BitmapId + BitmapPosition for imagery, unlike a
    // button's Bitmap*), so there's nothing else to seed here the way a button's pickBitmap does.
    patchLayerParams({ BitmapId: b.Id });
  }
  function clearLayerBitmap() {
    patchLayerParams({ BitmapId: null, BitmapPosition: null });
  }

  // --- Save all pending changes ------------------------------------------------
  async function saveAll() {
    setSaveStatus({ text: 'Saving…', cls: '' });
    const errors = {};
    let okCount = 0;
    for (const it of items) {
      const key = getKey(it);
      if (it._deleted) {
        const result = await deleteKumoEntity(proxyCall, PATH_FOR_KIND[it.kind], it.Id);
        if (result.ok) { setItems((prev) => prev.filter((row) => getKey(row) !== key)); okCount++; }
        else errors[key] = describeError(result.data) || `HTTP ${result.status}`;
      } else if (it._isNew) {
        const result = await createKumoEntity(proxyCall, PATH_FOR_KIND[it.kind], toBody(it));
        if (result.ok) {
          setItems((prev) => prev.map((row) => (getKey(row) === key ? { ...row, ...result.data, _localId: result.data.Id, _isNew: false, _dirty: false } : row)));
          okCount++;
        } else errors[key] = describeError(result.data) || `HTTP ${result.status}`;
      } else if (it._dirty) {
        const body = toBody(it);
        delete body.Id;
        delete body.ConcurrencyCode;
        const result = await updateKumoEntity(proxyCall, PATH_FOR_KIND[it.kind], it.Id, body);
        if (result.ok) { setItems((prev) => prev.map((row) => (getKey(row) === key ? { ...row, _dirty: false } : row))); okCount++; }
        else errors[key] = describeError(result.data) || `HTTP ${result.status}`;
      }
    }
    setItemErrors(errors);
    const errCount = Object.keys(errors).length;
    setSaveStatus(errCount === 0
      ? { text: okCount === 0 ? 'Nothing to save.' : `✔ Saved ${okCount} change(s).`, cls: 'ok' }
      : { text: `✔ Saved ${okCount}, ✘ ${errCount} failed — see red items below.`, cls: 'err' });
  }

  const pendingCount = items.filter((it) => it._isNew || it._dirty || it._deleted).length;
  // 2026-09-11 (3rd pass): which layer element, if any, is the current single selection - drives the
  // small detail panel below (the item detail panel can't serve these two: they are not in `items`).
  const selectedLayerElement = lastSelected === LAYER_ELEMENT_KEYS.opdisplay ? 'opdisplay'
    : lastSelected === LAYER_ELEMENT_KEYS.sellinglist ? 'sellinglist' : null;
  // Numeric edit from that panel: update the draft only. The write happens on blur (commitLayerGeometry,
  // the same one the drag's mouse-up uses) - writing per keystroke would fire a Kumo update for every
  // digit typed, since this record has no batching Save step of its own.
  function setLayerElementGeometry(which, axis, rawValue) {
    const base = which === 'opdisplay' ? opDisplayGeom : sellingListGeom;
    if (!base) return;
    const value = rawValue === '' ? 0 : Math.max(0, Number(rawValue) || 0);
    const next = { ...base, [axis]: (axis === 'w' || axis === 'h') ? Math.max(1, value) : value };
    setLayerGeomDraft((d) => ({ ...d, [which]: next }));
  }
  const lastSelectedItem = lastSelected && getItemByKey(lastSelected);

  function renderItem(it) {
    const key = getKey(it);
    const isSelected = selection.has(key);
    const style = {
      position: 'absolute',
      // `designScale` (2026-09-09) scales raw model-space units up to the new 1920x1080 display space
      // BEFORE zoom is applied on top — see designScale's own comment above for why the raw LocationX/Y/
      // Width/Height in `items` state are never touched, only how big they're drawn here.
      left: it.LocationX * designScale.x * zoom,
      top: it.LocationY * designScale.y * zoom,
      width: Math.max(1, it.Width * designScale.x * zoom),
      height: Math.max(1, it.Height * designScale.y * zoom),
      boxSizing: 'border-box',
      cursor: 'move',
      outline: isSelected ? '2px solid var(--accent)' : itemErrors[key] ? '2px solid var(--err)' : '1px solid rgba(0,0,0,0.25)',
      outlineOffset: '-1px',
      overflow: 'hidden',
      fontSize: 11,
      userSelect: 'none',
      display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: 2,
    };
    if (it.kind === 'key') {
      // Rendered from the same resolveKeyAppearance/styleFromAppearance pair the Key Designer
      // dialog's own live preview uses (including `templateSkin`, so a skin-matched button renders
      // its actual live skin colours here too, not just inside the dialog) — `zoom * uniformDesignScale`
      // passed through as the scale factor so corner radius/border width shrink with the button instead
      // of staying full pixel-size regardless of zoom (see styleFromAppearance's own comment), AND scale
      // up along with the 2026-09-09 designScale content rescale (uniformDesignScale — see its own
      // comment above for why this one's a single approximated scalar rather than a per-axis pair).
      Object.assign(style, styleFromAppearance(resolveKeyAppearance(it, templateSkin), zoom * uniformDesignScale));
      if (it.ApplySkin && !templateSkin && !isSelected && !itemErrors[key]) style.outline = '2px dashed var(--warn)';
    } else if (it.kind === 'info') {
      style.background = oleColorToCss(it.BgColor);
      style.color = oleColorToCss(it.FgColor);
      // 2026-09-11: sample content can be multi-line (Date/time renders as date over time), so keep
      // explicit newlines instead of letting them collapse to a space; long text still wraps.
      style.whiteSpace = 'pre-line';
      style.border = `1px dashed ${oleColorToCss(it.BorderColor)}`;
      // Previously left at the base style's flat `fontSize: 11` above, ignoring FontName/FontSize/
      // FontAttributes entirely — TilltplInfoTexts has its own copy of all three (confirmed against
      // kumo_api_reference_full_v2.md), same as a key/button. Reported 2026-09-09 ("apply the right
      // font and size everywhere in the preview"). Falls back to the Title* variants only when there's
      // no body Text at all and the title is standing in as the label (see `label` below) — a real info
      // box with both would show the title in its own font/position, which this designer doesn't model.
      const usingTitleFont = !it.Text && !!it.TitleText;
      const infoFontName = (usingTitleFont ? it.TitleFontName : it.FontName) || 'Arial';
      const infoFontSize = (usingTitleFont ? it.TitleFontSize : it.FontSize) || 10;
      const infoFlags = fontFlagsFromAttr(usingTitleFont ? it.TitleFontAttributes : it.FontAttributes);
      style.fontFamily = `${infoFontName}, Arial, sans-serif`;
      style.fontSize = Math.max(zoom < 1 ? 5 : 8, Math.round(infoFontSize * zoom * uniformDesignScale));
      style.fontWeight = infoFlags.bold ? 700 : 400;
      style.fontStyle = infoFlags.italic ? 'italic' : 'normal';
      style.textDecoration = infoFlags.underline ? 'underline' : 'none';
    } else if (it.kind === 'graphic') {
      style.background = oleColorToCss(it.FillColor);
      style.border = `${it.BorderWidth || 1}px solid ${oleColorToCss(it.BorderColor)}`;
    } else if (it.kind === 'abc') {
      style.background = 'repeating-linear-gradient(45deg, #eef2fd, #eef2fd 8px, #dde5fb 8px, #dde5fb 16px)';
      style.border = '1px dashed var(--accent)';
      style.color = 'var(--accent-dark)';
      style.fontWeight = 600;
    }
    // 2026-09-10: for 'key' the placeholder ("(button)") is now applied inside KeyBody itself, not baked
    // in here — an icon with empty Key Text must render icon-only, with no placeholder at all.
    const label = it.kind === 'key' ? it.KeyText
      : it.kind === 'info' ? (
        // 2026-09-11 (10th pass, "show the sample in the main page for the info fields"): an info panel
        // whose content is produced at runtime has no stored text to draw, so tcPOS's own designer
        // canvas draws the function's SAMPLE content instead ("123 Sample Shop", "1,234.50", …). Same
        // precedence as the Info Panel Designer's preview: a fixed body Text wins, then the function's
        // sample, then the title as a stand-in, then a last-resort placeholder. The sample only appears
        // for a function whose numeric code is known (see INFO_FUNCTION_CATALOG) - an unmapped panel
        // still falls back to its title, exactly as before.
        (it.Text || '').trim()
        || infoFunctionByNumber(it.FunctionNum)?.sample
        || it.TitleText
        || '(info)'
      )
        : it.kind === 'graphic' ? '' : `ABC: ${(abcAreaOptions.find((a) => a.Id === it.AbcAreaId)?.Description) || `#${it.AbcAreaId}`}`;
    const iconEntry = it.kind === 'key' && it.BitmapId != null ? bitmapCache[it.BitmapId] : null;
    return (
      <div
        key={key}
        style={style}
        onMouseDown={(e) => handleItemMouseDown(e, key, 'move')}
        onDoubleClick={(it.kind === 'key' || it.kind === 'info')
          ? (e) => { e.stopPropagation(); setEditingKey(key); }
          : undefined}
        title={
          itemErrors[key]
          || (iconEntry?.status === 'error' ? `Icon #${it.BitmapId} is assigned but couldn't be fetched/decoded` : '')
          || (it.kind === 'key' ? 'Double-click to open the Key Designer'
            : it.kind === 'info' ? 'Double-click to open the Info Panel Designer' : '')
        }
      >
        <KeyBody iconEntry={iconEntry} sizemode={it.BitmapSizemode} transparency={it.BitmapTransparency} position={it.BitmapPosition} textArea={it.TextArea} label={label} placeholder={it.kind === 'key' ? '(button)' : undefined} />
        {
          // Surfaced directly on the canvas (not just inside the Key Designer dialog) after a real
          // button reportedly not showing its bitmap — previously an icon fetch/decode failure was
          // completely invisible here, indistinguishable from "no icon assigned at all". A small red
          // corner badge now marks it either way, so it's visible without opening the dialog for every
          // button just to check.
          iconEntry?.status === 'error' && (
            <div
              style={{
                position: 'absolute', top: 2, right: 2, width: 14, height: 14, borderRadius: '50%',
                background: 'rgba(192,57,43,0.85)', color: '#fff', fontSize: 9, fontWeight: 700,
                display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 2,
              }}
            >!</div>
          )
        }
        {isSelected && selection.size <= 1 && ['nw', 'ne', 'sw', 'se'].map((corner) => (
          <div
            key={corner}
            onMouseDown={(e) => handleItemMouseDown(e, key, `resize-${corner}`)}
            style={{
              position: 'absolute', width: 10, height: 10, background: 'var(--accent)', borderRadius: 2, cursor: `${corner}-resize`,
              top: corner.includes('n') ? -5 : undefined, bottom: corner.includes('s') ? -5 : undefined,
              left: corner.includes('w') ? -5 : undefined, right: corner.includes('e') ? -5 : undefined,
            }}
          />
        ))}
      </div>
    );
  }

  return (
    <div>
      <div className="btn-row" style={{ marginTop: 0 }}>
        <button className="btn muted" onClick={onClose}>← Back to Till templates</button>
        <span style={{ fontWeight: 600 }}>{tillTemplate.Code} — {tillTemplate.Description}</span>
        <span className={`status-line ${loadStatus.cls}`}>{loadStatus.text}</span>
      </div>

      <div className="row" style={{ marginTop: 10, alignItems: 'flex-end' }}>
        <div>
          <label>Keyboard layer</label>
          <div style={{ display: 'flex', gap: 6 }}>
            <button className="btn secondary tiny" onClick={() => setLayerNum((n) => Math.max(1, n - 1))}>◂</button>
            <input type="number" min={1} max={99} value={layerNum} onChange={(e) => setLayerNum(Math.min(99, Math.max(1, Number(e.target.value) || 1)))} style={{ maxWidth: 80, textAlign: 'center' }} />
            <button className="btn secondary tiny" onClick={() => setLayerNum((n) => Math.min(99, n + 1))}>▸</button>
          </div>
        </div>
        <div>
          <label className="opt">Zoom</label>
          <input type="range" min={0.25} max={1.5} step={0.05} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} />
          <p className="hint" style={{ marginTop: 3 }}>
            Starts at 1 ÷ your screen's device pixel ratio ({(window.devicePixelRatio || 1)}×), so 1920×1080
            here is physically the same size as a real 1920×1080 till screen — not just 1920 CSS pixels,
            which render larger on most HiDPI/scaled displays.
          </p>
        </div>
        <div>
          <label className="opt">Canvas size (default 1920×1080 — see header comment)</label>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input type="number" value={canvasSize.w} onChange={(e) => setCanvasSize((s) => ({ ...s, w: Number(e.target.value) || s.w }))} style={{ maxWidth: 90 }} />
            <span>×</span>
            <input type="number" value={canvasSize.h} onChange={(e) => setCanvasSize((s) => ({ ...s, h: Number(e.target.value) || s.h }))} style={{ maxWidth: 90 }} />
          </div>
          <p className="hint" style={{ marginTop: 3 }}>
            The reference size "Center Vertical/Horizontal" center against — the visible canvas below
            always auto-expands to whatever's actually placed, so items already past this size are never
            clipped. Content itself is separately rescaled up from the old ~1024px-wide design guess to
            the fixed 1920×1080 target (see header comment) regardless of what's typed in here.
          </p>
        </div>
        <div>
          <label className="opt">Layer background</label>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <input type="color" value={oleColorToCss(currentLayerParams?.BackgroundColor1)} onChange={(e) => setLayerBackground(e.target.value)} style={{ width: 44, padding: 2 }} title="Background colour (TilltplLayerParameters.BackgroundColor1)" />
            <button
              type="button"
              className="btn secondary tiny"
              onClick={() => { setShowBgImagePicker((v) => !v); loadAllBitmapsOnce(); }}
            >
              🖼 Background image{currentLayerParams?.BitmapId != null ? ' ✓' : ''}
            </button>
            {currentLayerParams?.BitmapId != null && (
              <button type="button" className="btn secondary tiny" onClick={clearLayerBitmap} title="Remove this layer's background image">🚫 Clear</button>
            )}
          </div>
          {showBgImagePicker && (
            <div style={{ marginTop: 6, padding: 8, border: '1px solid var(--border)', borderRadius: 6 }}>
              <p className="hint" style={{ margin: '0 0 6px' }}>
                Behind every button/info/graphic on this layer — separate from a button's own icon
                (TilltplLayerParameters.BitmapId, not a per-key Bitmap). Drawn full-bleed (cover) since
                this entity has no Fit/Stretch/Crop field of its own like a button does.
              </p>
              <div style={{ display: 'flex', gap: 5, overflowX: 'auto', maxWidth: 420, padding: '4px 0' }}>
                {allBitmapsStatus === 'loading' && <span className="hint" style={{ margin: 0 }}>Loading images…</span>}
                {allBitmapsStatus === 'error' && <span className="hint" style={{ margin: 0, color: 'var(--err)' }}>Couldn't load the image library.</span>}
                {Array.isArray(allBitmaps) && allBitmaps.length === 0 && <span className="hint" style={{ margin: 0 }}>No images in this system yet.</span>}
                {Array.isArray(allBitmaps) && allBitmaps.map((b) => (
                  <button
                    key={b.Id}
                    type="button"
                    onClick={() => pickLayerBitmap(b)}
                    title={b.Description || `Bitmap #${b.Id}`}
                    style={{
                      width: 44, height: 44, flex: '0 0 auto', padding: 0, position: 'relative',
                      border: currentLayerParams?.BitmapId === b.Id ? '2px solid var(--accent)' : '1px solid var(--border)',
                      borderRadius: 4, overflow: 'hidden', background: '#fff', cursor: 'pointer',
                    }}
                  >
                    <KeyIcon base64={b.BitmapFile} sizemode={0} transparency={1} />
                  </button>
                ))}
              </div>
              <div style={{ marginTop: 6, display: 'flex', gap: 6, alignItems: 'center' }}>
                <span style={{ fontSize: 11.5 }} title="Raw TilltplLayerParameters.BitmapPosition value (enum 1-7) — not yet confirmed against a real deployment, so exposed as-is rather than as named options like a button's 5-way alignment pad.">
                  Position (raw 1-7, unconfirmed)
                </span>
                <input
                  type="number" min={1} max={7}
                  disabled={currentLayerParams?.BitmapId == null}
                  value={currentLayerParams?.BitmapPosition ?? ''}
                  onChange={(e) => patchLayerParams({ BitmapPosition: e.target.value === '' ? null : Math.max(1, Math.min(7, Number(e.target.value) || 1)) })}
                  style={{ maxWidth: 56 }}
                />
              </div>
            </div>
          )}
        </div>
        <div>
          <label className="opt">Layer elements</label>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <button type="button" className="btn secondary tiny" onClick={() => setLayerElementDialog('opdisplay')}>
              &#128421; Operator Display{opDisplayPlaced ? ' \u2713' : ''}
            </button>
            <button type="button" className="btn secondary tiny" onClick={() => setLayerElementDialog('sellinglist')}>
              &#129534; Selling List{sellingListPlaced ? ' \u2713' : ''}
            </button>
          </div>
          <p className="hint" style={{ marginTop: 3 }}>
            {sellingListPlaced
              ? `Selling List at ${currentLayerParams.SellingListX},${currentLayerParams.SellingListY} - ${currentLayerParams.SellingListWidth}x${currentLayerParams.SellingListHeight}${sellingListSkinned ? ' (skinned)' : ''}.`
              : "Selling List is NOT drawn on this layer because its SellingListX/Y/Width/Height are empty on this layer's TilltplLayerParameters record - that, not a rendering bug, is why it looks missing. Open it to place it."}
            {' '}
            {opDisplayPlaced
              ? `Operator Display at ${currentLayerParams.OpDisplayX},${currentLayerParams.OpDisplayY} - ${currentLayerParams.OpDisplayWidth}x${currentLayerParams.OpDisplayHeight}${opDisplaySkinned ? ' (skinned)' : ''}.`
              : 'Operator Display has no geometry stored on this layer either.'}
          </p>
        </div>
      </div>

      <div className="btn-row">
        <button className="btn secondary" onClick={addButton}>+ New Button</button>
        <button className="btn secondary" onClick={addInfo}>+ New Info</button>
        <button className="btn secondary" onClick={addGraphic}>+ New Graphic</button>
        <select value={selectedAbcAreaToPlace} onChange={(e) => setSelectedAbcAreaToPlace(e.target.value)} style={{ maxWidth: 220 }}>
          <option value="">— pick an existing ABC area —</option>
          {abcAreaOptions.slice().sort((a, b) => String(a.Description ?? '').localeCompare(String(b.Description ?? ''))).map((a) => (
            <option key={a.Id} value={a.Id}>{a.Description} (#{a.Code})</option>
          ))}
        </select>
        <button className="btn secondary" onClick={addAbcPlacement} disabled={!selectedAbcAreaToPlace}>+ Place ABC area</button>
        {/* 2026-09-11 (3rd pass): the two layer elements can join the selection but are not deletable
            (they are fields on the layer record, not rows) - count only real items so this button
            isn't enabled for a selection it would silently do nothing to. */}
        <button className="btn danger" onClick={deleteSelected} disabled={getSelectedItems().length === 0}>Delete selected</button>
      </div>

      <p className="hint" style={{ marginTop: 0 }}>
        Click to select, shift/ctrl-click to multi-select. Drag a selected item to move the whole
        selection together; drag a corner handle to resize (single selection only) — same grouped-move
        behaviour the manual describes for the real "Configure keyboard" designer. Double-click a button
        to open the Key Designer, or the Operator Display / Selling List to open its own configuration
        window; those two move and resize the same way but are written to tcPOS as soon as you let go,
        not on Save.
      </p>

      {/* 2026-09-11 (6th pass): info-panel FunctionNum readout. The Function combo in the Info Panel
          Designer can only name a function whose numeric code this app knows, and NONE are known - the
          user manual publishes names for info panels but no "in numeric order" chapter like it has for
          buttons, and tcPOS's database has no lookup table for them either (see
          INFO_FUNCTION_CATALOG's comment). The codes therefore have to come from a real system. This
          line lists every info panel on this layer with its raw stored code and whatever text it
          carries, so the whole mapping can be read off at once instead of opening each panel's dialog
          in turn. It disappears as soon as every code on the layer is recognised. */}
      {visibleItems.some((it) => it.kind === 'info') && (
        <div className="detail-panel" style={{ marginTop: 8, padding: '8px 10px' }}>
          <p className="hint" style={{ margin: '0 0 6px' }}>
            Info panels on this layer, with the raw <code>FunctionNum</code> stored for each. This app has
            no published list of numeric codes for info-panel functions, so naming them (and showing
            tcPOS&apos;s own sample content - &quot;123ABC Sample Customer Name&quot;, &quot;123 Sample
            Shop&quot;, &quot;1,234.50&quot; and so on) needs these numbers matched to function names once.
          </p>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {visibleItems.filter((it) => it.kind === 'info').map((it) => {
              const known = infoFunctionByNumber(it.FunctionNum);
              const label = (it.Text || it.TitleText || '').trim();
              return (
                <button
                  key={getKey(it)}
                  type="button"
                  className="btn secondary tiny"
                  onClick={() => { setSelection(new Set([getKey(it)])); setLastSelected(getKey(it)); setEditingKey(getKey(it)); }}
                  title="Open this panel's Info Panel Designer"
                  style={{ fontFamily: 'monospace' }}
                >
                  FunctionNum {it.FunctionNum ?? '—'}
                  {it.DataId != null ? ` / param ${it.DataId}` : ''}
                  {known ? ` = ${known.name}` : ''}
                  {label ? ` — "${label.length > 22 ? `${label.slice(0, 22)}…` : label}"` : ''}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="btn-row" style={{ marginTop: 4 }}>
        <span className="hint" style={{ margin: 0 }}>Settings (alignment, 2+ selected):</span>
        <button className="btn muted tiny" onClick={sameHeight} disabled={selection.size < 2}>Same Height</button>
        <button className="btn muted tiny" onClick={sameWidth} disabled={selection.size < 2}>Same Width</button>
        <button className="btn muted tiny" onClick={centerVertical} disabled={selection.size < 1}>Center Vertical</button>
        <button className="btn muted tiny" onClick={centerHorizontal} disabled={selection.size < 1}>Center Horizontal</button>
        <button className="btn muted tiny" onClick={removeVerticalSpace} disabled={selection.size < 2}>Remove V. Space</button>
        <button className="btn muted tiny" onClick={removeHorizontalSpace} disabled={selection.size < 2}>Remove H. Space</button>
        <button className="btn muted tiny" onClick={alignLeft} disabled={selection.size < 2}>Align Left</button>
        <button className="btn muted tiny" onClick={alignRight} disabled={selection.size < 2}>Align Right</button>
        <button className="btn muted tiny" onClick={alignTop} disabled={selection.size < 2}>Align Top</button>
        <button className="btn muted tiny" onClick={alignBottom} disabled={selection.size < 2}>Align Bottom</button>
        <button className="btn muted tiny" onClick={alignHMiddle} disabled={selection.size < 2}>Align H.Middle</button>
        <button className="btn muted tiny" onClick={alignVMiddle} disabled={selection.size < 2}>Align V.Middle</button>
      </div>

      {
        // Scrolls horizontally instead of silently clipping: the old fixed-size box also carried
        // `maxWidth: '100%'`, which just shrinks the BOX visually once it's wider than the page while
        // every item inside stays positioned at its original (uncapped) pixel offset — so anything past
        // the shrunk edge was clipped by this container's own `overflow: hidden` with no way to see it.
        // Reported 2026-09-09 alongside the content-bounds fix above (both were cutting off the same
        // right-hand buttons for different reasons: items past the assumed reference resolution, and —
        // independently — the box itself being narrowed by this page's max-width once zoomed/sized up).
      }
      <div ref={canvasWrapRef} style={{ marginTop: 12, overflowX: 'auto', maxWidth: '100%' }}>
        <div
          ref={canvasRef}
          onMouseDown={() => { setSelection(new Set()); setLastSelected(null); }}
          style={{
            position: 'relative', width: effectiveCanvasSize.w * zoom, height: effectiveCanvasSize.h * zoom,
            background: oleColorToCss(currentLayerParams?.BackgroundColor1) === 'transparent' ? '#1c1e26' : oleColorToCss(currentLayerParams?.BackgroundColor1),
            border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden',
          }}
        >
          {/* 2026-09-11: the layer's own background image, drawn full-bleed behind every item on this
              layer — sits on top of the BackgroundColor1 fill above (so a colour still shows through
              while this loads, or if this layer has no image), and under every visibleItems entry below.
              Reuses KeyIcon for the same mime-fallback decoding every button icon already relies on;
              sizemode is hardcoded to 2 (cover) since this entity has no Sizemode field of its own. */}
          {layerBgBitmapEntry?.status === 'ready' && (
            <KeyIcon base64={layerBgBitmapEntry.base64} sizemode={2} transparency={1} />
          )}
          {/* 2026-09-11 (3rd pass): the Operator Display and the Selling List now behave like every
              other placed item — SINGLE click selects (shift/ctrl to add to the selection), dragging a
              selected one moves it, its corner handles resize it, and DOUBLE click opens the same
              configuration window tcPOS itself opens for it (the "Display Configuration" dialog
              screenshot supplied for the Operator Display: Foreground Color / Background Color group
              boxes with an R,G,B readout each, an "Apply skin" checkbox, a live two-line preview, and
              OK/Cancel). They are still not entries in the `items` array — both are single fields on
              this layer's one TilltplLayerParameters record — so they ride the synthetic selection keys
              and the drag draft set up above, and a move/resize is written to tcPOS once on mouse-up.
              Colours come from opDisplayFg/opDisplayBg and sellingListBack/sellingListAlt above, which
              resolve through DisplayApplySkin / ListboxApplySkin against the template's Skin. Each
              renders only once all four of its own X/Y/Width/Height are stored; when they are not, the
              toolbar says so out loud rather than the element just silently not being there (that was
              the "Selling List is still missing" report). A null colour falls back to a visible neutral
              here rather than `transparent`, so a positioned-but-uncoloured element can never render
              invisibly against the layer background either. */}
          {opDisplayGeom && (
            <div
              onMouseDown={(e) => handleLayerElementMouseDown(e, 'opdisplay', 'move')}
              onDoubleClick={(e) => { e.stopPropagation(); setLayerElementDialog('opdisplay'); }}
              style={{
                position: 'absolute',
                left: opDisplayGeom.x * designScale.x * zoom,
                top: opDisplayGeom.y * designScale.y * zoom,
                width: Math.max(1, opDisplayGeom.w * designScale.x * zoom),
                height: Math.max(1, opDisplayGeom.h * designScale.y * zoom),
                boxSizing: 'border-box',
                background: oleColorToCss(opDisplayBg) === 'transparent' ? '#000000' : oleColorToCss(opDisplayBg),
                color: oleColorToCss(opDisplayFg) === 'transparent' ? '#ffffff' : oleColorToCss(opDisplayFg),
                outline: selection.has(LAYER_ELEMENT_KEYS.opdisplay) ? '2px solid var(--accent)' : '1px solid rgba(0,0,0,0.35)',
                outlineOffset: '-1px',
                display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                fontSize: 12, fontFamily: 'monospace', fontWeight: 700, overflow: 'hidden',
                cursor: 'move', userSelect: 'none',
              }}
              title={`Operator Display (TilltplLayerParameters.OpDisplay*)${opDisplaySkinned ? ' - colours from the Skin (Apply skin on)' : ''} - click to select and drag, double-click to open Display Configuration`}
            >
              <div>Line 1</div>
              <div>Line 2</div>
              {selection.has(LAYER_ELEMENT_KEYS.opdisplay) && selection.size <= 1 && ['nw', 'ne', 'sw', 'se'].map((corner) => (
                <div
                  key={corner}
                  onMouseDown={(e) => handleLayerElementMouseDown(e, 'opdisplay', `resize-${corner}`)}
                  style={{
                    position: 'absolute', width: 10, height: 10, background: 'var(--accent)', borderRadius: 2, cursor: `${corner}-resize`,
                    top: corner.includes('n') ? -5 : undefined, bottom: corner.includes('s') ? -5 : undefined,
                    left: corner.includes('w') ? -5 : undefined, right: corner.includes('e') ? -5 : undefined,
                  }}
                />
              ))}
            </div>
          )}
          {sellingListGeom && (
            <div
              onMouseDown={(e) => handleLayerElementMouseDown(e, 'sellinglist', 'move')}
              onDoubleClick={(e) => { e.stopPropagation(); setLayerElementDialog('sellinglist'); }}
              style={{
                position: 'absolute',
                left: sellingListGeom.x * designScale.x * zoom,
                top: sellingListGeom.y * designScale.y * zoom,
                width: Math.max(1, sellingListGeom.w * designScale.x * zoom),
                height: Math.max(1, sellingListGeom.h * designScale.y * zoom),
                boxSizing: 'border-box',
                outline: selection.has(LAYER_ELEMENT_KEYS.sellinglist) ? '2px solid var(--accent)' : '1px solid rgba(0,0,0,0.35)',
                outlineOffset: '-1px',
                background: oleColorToCss(sellingListBack) === 'transparent' ? '#ffffff' : oleColorToCss(sellingListBack),
                color: '#111111',
                display: 'flex', flexDirection: 'row', overflow: 'hidden', fontSize: 11,
                cursor: 'move', userSelect: 'none',
              }}
              title={`Selling List (TilltplLayerParameters.SellingList*)${sellingListSkinned ? ' - colours from the Skin (Apply skin on)' : ''} - click to select and drag, double-click to configure`}
            >
              {/* 2026-09-11 (4th pass): alternating shading is drawn ONLY when an alternate colour is
                  actually stored - that null-vs-set state is what the real window's "Use alternate
                  background color" checkbox toggles (there is no separate boolean column; see the
                  Selling List dialog's own comment). No more 7%-black stand-in: it would show shading
                  for a list configured to have none. */}
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                {[0, 1, 2, 3, 4].map((i) => (
                  <div
                    key={i}
                    style={{
                      flex: '0 0 20%', display: 'flex', alignItems: 'center', padding: '0 6px',
                      background: (i % 2 === 1 && sellingListAlt != null) ? oleColorToCss(sellingListAlt) : 'transparent',
                    }}
                  >
                    Item {i}
                  </div>
                ))}
              </div>
              {/* Scroll buttons. Their width comes from SellingListScrollsize, and they disappear at 0 -
                  which is this app's reading of the real window's "Hide buttons" checkbox, since the
                  table has no column for it (UNCONFIRMED, see the dialog). */}
              {(currentLayerParams?.SellingListScrollsize || 0) > 0 && (
                <div
                  style={{
                    flex: `0 0 ${Math.max(6, (currentLayerParams.SellingListScrollsize || 0) * designScale.x * zoom)}px`,
                    display: 'flex', flexDirection: 'column', borderLeft: '1px solid rgba(0,0,0,0.25)',
                  }}
                >
                  <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.10)' }}>&#9650;</div>
                  <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.10)', borderTop: '1px solid rgba(0,0,0,0.2)' }}>&#9660;</div>
                </div>
              )}
              {selection.has(LAYER_ELEMENT_KEYS.sellinglist) && selection.size <= 1 && ['nw', 'ne', 'sw', 'se'].map((corner) => (
                <div
                  key={corner}
                  onMouseDown={(e) => handleLayerElementMouseDown(e, 'sellinglist', `resize-${corner}`)}
                  style={{
                    position: 'absolute', width: 10, height: 10, background: 'var(--accent)', borderRadius: 2, cursor: `${corner}-resize`,
                    top: corner.includes('n') ? -5 : undefined, bottom: corner.includes('s') ? -5 : undefined,
                    left: corner.includes('w') ? -5 : undefined, right: corner.includes('e') ? -5 : undefined,
                  }}
                />
              ))}
            </div>
          )}
          {visibleItems.map(renderItem)}
        </div>
      </div>

      {selectedLayerElement && (
        <div className="detail-panel" style={{ marginTop: 14 }}>
          <h3>Selected {selectedLayerElement === 'opdisplay' ? 'Operator Display' : 'Selling List'}</h3>
          <div className="row">
            <div>
              <label>Position</label>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type="number"
                  value={(selectedLayerElement === 'opdisplay' ? opDisplayGeom : sellingListGeom)?.x ?? ''}
                  onChange={(e) => setLayerElementGeometry(selectedLayerElement, 'x', e.target.value)}
                  onBlur={() => commitLayerGeometry(selectedLayerElement)}
                  onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                  placeholder="X"
                />
                <input
                  type="number"
                  value={(selectedLayerElement === 'opdisplay' ? opDisplayGeom : sellingListGeom)?.y ?? ''}
                  onChange={(e) => setLayerElementGeometry(selectedLayerElement, 'y', e.target.value)}
                  onBlur={() => commitLayerGeometry(selectedLayerElement)}
                  onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                  placeholder="Y"
                />
              </div>
            </div>
            <div>
              <label>Size</label>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type="number"
                  value={(selectedLayerElement === 'opdisplay' ? opDisplayGeom : sellingListGeom)?.w ?? ''}
                  onChange={(e) => setLayerElementGeometry(selectedLayerElement, 'w', e.target.value)}
                  onBlur={() => commitLayerGeometry(selectedLayerElement)}
                  onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                  placeholder="W"
                />
                <input
                  type="number"
                  value={(selectedLayerElement === 'opdisplay' ? opDisplayGeom : sellingListGeom)?.h ?? ''}
                  onChange={(e) => setLayerElementGeometry(selectedLayerElement, 'h', e.target.value)}
                  onBlur={() => commitLayerGeometry(selectedLayerElement)}
                  onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                  placeholder="H"
                />
              </div>
            </div>
            <div>
              <label className="opt">Configuration</label>
              <button className="btn secondary tiny" onClick={() => setLayerElementDialog(selectedLayerElement)}>
                Open {selectedLayerElement === 'opdisplay' ? 'Display Configuration' : 'Selling List Configuration'}
              </button>
            </div>
          </div>
          <p className="hint" style={{ marginBottom: 0 }}>
            This element is a set of fields on the layer&apos;s own TilltplLayerParameters record, not a
            placed item, so it is not covered by the designer&apos;s Save button or by Delete selected -
            every change here (and every drag/resize on the canvas) is written to tcPOS immediately, the
            same way the layer background colour is. The alignment tools act on real items only.
          </p>
        </div>
      )}

      {lastSelectedItem && !lastSelectedItem._deleted && (
        <div className="detail-panel" style={{ marginTop: 14 }}>
          <h3>Selected {lastSelectedItem.kind === 'key' ? 'button' : lastSelectedItem.kind === 'info' ? 'info text' : lastSelectedItem.kind === 'graphic' ? 'graphic' : 'ABC area placement'}</h3>
          <div className="row">
            <div>
              <label>Position</label>
              <div style={{ display: 'flex', gap: 6 }}>
                <input type="number" value={lastSelectedItem.LocationX} onChange={(e) => patchItem(lastSelected, { LocationX: Number(e.target.value) || 0 })} placeholder="X" />
                <input type="number" value={lastSelectedItem.LocationY} onChange={(e) => patchItem(lastSelected, { LocationY: Number(e.target.value) || 0 })} placeholder="Y" />
              </div>
            </div>
            <div>
              <label>Size</label>
              <div style={{ display: 'flex', gap: 6 }}>
                <input type="number" value={lastSelectedItem.Width} onChange={(e) => patchItem(lastSelected, { Width: Math.max(1, Number(e.target.value) || 1) })} placeholder="W" />
                <input type="number" value={lastSelectedItem.Height} onChange={(e) => patchItem(lastSelected, { Height: Math.max(1, Number(e.target.value) || 1) })} placeholder="H" />
              </div>
            </div>
            {(lastSelectedItem.kind === 'key' || lastSelectedItem.kind === 'info') && (
              <div>
                <label>{lastSelectedItem.kind === 'key' ? 'Key text' : 'Text'}</label>
                <input
                  type="text"
                  maxLength={lastSelectedItem.kind === 'key' ? 40 : 255}
                  value={lastSelectedItem.kind === 'key' ? (lastSelectedItem.KeyText || '') : (lastSelectedItem.Text || '')}
                  onChange={(e) => patchItem(lastSelected, lastSelectedItem.kind === 'key' ? { KeyText: e.target.value } : { Text: e.target.value })}
                />
              </div>
            )}
          </div>
          <div className="row" style={{ marginTop: 10 }}>
            {(lastSelectedItem.kind === 'key' || lastSelectedItem.kind === 'info') && (
              <>
                {(() => {
                  const skinLocked = lastSelectedItem.kind === 'key' && !!lastSelectedItem.ApplySkin && !!templateSkin;
                  const bg = skinLocked ? templateSkin.KeyBgColor : lastSelectedItem.BgColor;
                  const fg = skinLocked ? templateSkin.KeyFgColor : lastSelectedItem.FgColor;
                  const bd = skinLocked ? templateSkin.KeyBorderColor : lastSelectedItem.BorderColor;
                  return (
                    <>
                      <div>
                        <label className="opt">Background colour</label>
                        <input type="color" disabled={skinLocked} value={oleColorToCss(bg)} onChange={(e) => patchItem(lastSelected, { BgColor: cssToOleColor(e.target.value) })} style={{ width: 44, padding: 2 }} />
                      </div>
                      <div>
                        <label className="opt">Text colour</label>
                        <input type="color" disabled={skinLocked} value={oleColorToCss(fg)} onChange={(e) => patchItem(lastSelected, { FgColor: cssToOleColor(e.target.value) })} style={{ width: 44, padding: 2 }} />
                      </div>
                      <div>
                        <label className="opt">Border colour</label>
                        <input type="color" disabled={skinLocked} value={oleColorToCss(bd)} onChange={(e) => patchItem(lastSelected, { BorderColor: cssToOleColor(e.target.value) })} style={{ width: 44, padding: 2 }} />
                      </div>
                      {skinLocked && <p className="hint" style={{ width: '100%' }}>Colours come from this template's Skin while it's matched — open the Key Designer to remove the match and set them manually.</p>}
                    </>
                  );
                })()}
              </>
            )}
            {lastSelectedItem.kind === 'graphic' && (
              <>
                <div>
                  <label className="opt">Fill colour</label>
                  <input type="color" value={oleColorToCss(lastSelectedItem.FillColor)} onChange={(e) => patchItem(lastSelected, { FillColor: cssToOleColor(e.target.value) })} style={{ width: 44, padding: 2 }} />
                </div>
                <div>
                  <label className="opt">Border colour</label>
                  <input type="color" value={oleColorToCss(lastSelectedItem.BorderColor)} onChange={(e) => patchItem(lastSelected, { BorderColor: cssToOleColor(e.target.value) })} style={{ width: 44, padding: 2 }} />
                </div>
              </>
            )}
          </div>
          {lastSelectedItem.kind === 'key' && (
            <>
              <div className="btn-row" style={{ marginTop: 8 }}>
                <button className="btn secondary tiny" onClick={() => setEditingKey(lastSelected)}>Open Key Designer…</button>
                <span className="hint" style={{ margin: 0 }}>
                  {lastSelectedItem.ApplySkin ? 'Skin matched' : 'No skin matched'} · FunctionNum {lastSelectedItem.FunctionNum ?? 0}
                </span>
              </div>
              <p className="hint">
                Open the Key Designer to set this button's style (incl. Apply Skin) and its function
                (Category/Functions/Current function, or a raw FunctionNum/DataId for a code this app's
                catalog doesn't cover — see that dialog's "Key functionality" section for details).
              </p>
            </>
          )}
        </div>
      )}

      <div className="btn-row" style={{ marginTop: 16 }}>
        <button className="btn" onClick={saveAll} disabled={pendingCount === 0}>Save ({pendingCount} pending change{pendingCount === 1 ? '' : 's'})</button>
        <button className="btn secondary" onClick={loadAll}>Reload from tcPOS (discards unsaved changes)</button>
        <span className={`status-line ${saveStatus.cls}`}>{saveStatus.text}</span>
      </div>

      {editingKey && getItemByKey(editingKey) && getItemByKey(editingKey).kind === 'key' && (
        <KeyDesignerDialog
          item={getItemByKey(editingKey)}
          skin={templateSkin}
          skinLoadStatus={skinLoadStatus}
          bitmapCache={bitmapCache}
          allBitmaps={allBitmaps}
          allBitmapsStatus={allBitmapsStatus}
          onLoadAllBitmaps={loadAllBitmapsOnce}
          onPatch={(patch) => patchItem(editingKey, patch)}
          onClose={() => setEditingKey(null)}
        />
      )}

      {editingKey && getItemByKey(editingKey) && getItemByKey(editingKey).kind === 'info' && (
        <InfoPanelDesignerDialog
          item={getItemByKey(editingKey)}
          skin={templateSkin}
          bitmapCache={bitmapCache}
          allBitmaps={allBitmaps}
          allBitmapsStatus={allBitmapsStatus}
          onLoadAllBitmaps={loadAllBitmapsOnce}
          onPatch={(patch) => patchItem(editingKey, patch)}
          onClose={() => setEditingKey(null)}
        />
      )}

      {layerElementDialog === 'opdisplay' && (
        <OperatorDisplayDialog
          params={currentLayerParams}
          skin={templateSkin}
          defaultGeometry={defaultOpDisplayGeometry}
          onApply={(patch) => { patchLayerParams(patch); setLayerElementDialog(null); }}
          onClose={() => setLayerElementDialog(null)}
        />
      )}
      {layerElementDialog === 'sellinglist' && (
        <SellingListDialog
          params={currentLayerParams}
          skin={templateSkin}
          defaultGeometry={defaultSellingListGeometry}
          onApply={(patch) => { patchLayerParams(patch); setLayerElementDialog(null); }}
          onClose={() => setLayerElementDialog(null)}
        />
      )}
    </div>
  );
}

// --- Key Designer dialog -----------------------------------------------------
// Reproduces tcPOS's own "Key Designer" window (screenshot supplied 2026-09-09: ribbon toolbar with
// Save/Apply Skin/Key Style/Font/Corners/Borders groups, a Key functionality panel, Key Text, Key
// Preview, and Background/Foreground/Border colour fields with an RGB readout next to each swatch).
//
// ApplySkin: while it's on and a skin is loaded, EVERY style field (including colour) renders live
// from the assigned Skin's Key* fields (resolveKeyAppearance, above) — reported back on 2026-09-09
// ("the skin is not applied anymore to the preview") after a same-day edit briefly made rendering
// ignore the skin entirely and read only the button's own fields; that was wrong, reverted. While
// matched, every control below (Key Style, Font, Corners & Borders, and the three colour fields) is
// disabled and shows the Skin's live values — matching what's actually visible: editing a field the
// canvas is about to override from the Skin anyway would be misleading. Turning Apply Skin OFF
// ("Remove Skin match") switches back to the button's own stored fields for both rendering and
// editing. Turning it ON also copies the Skin's current values onto the button's own fields
// (skinToKeyStylePatch, above) so there's a sensible starting point already in place if it's ever
// un-matched later — but for as long as it stays matched, the live Skin is what's actually drawn.
//
// BUG FIXED 2026-09-09 ("the borders and corners are not settable currently"): `skinMatched` below is
// true while ApplySkin is matched — the colour fields correctly used it directly as their `disabled`
// (locked while matched), but the Key Style/Font/Corners/Borders controls were wired with `disabled=
// {!controlsEnabled}` (the same value, negated) — backwards from the very behaviour this comment
// describes. That meant those controls were disabled whenever the skin was NOT matched, i.e. exactly
// during "set completely" mode — the one case they're actually supposed to be editable — and enabled
// only while matched, when they're supposed to be locked. Every one of those `disabled` props below now
// reads `skinMatched` directly, same as the colour fields, so all of them agree.
function KeyDesignerDialog({ item, skin, skinLoadStatus, bitmapCache, allBitmaps, allBitmapsStatus, onLoadAllBitmaps, onPatch, onClose }) {
  const skinMatched = !!item.ApplySkin && !!skin;
  const appearance = resolveKeyAppearance(item, skin);
  const fontFlags = fontFlagsFromAttr(item.FontAttributes);
  const previewStyle = {
    ...styleFromAppearance(appearance),
    width: 170, height: 64, display: 'flex', alignItems: 'center', justifyContent: 'center',
    textAlign: 'center', padding: 6, boxSizing: 'border-box', overflow: 'hidden', position: 'relative',
  };
  const iconEntry = item.BitmapId != null ? bitmapCache?.[item.BitmapId] : null;
  const hasBitmap = item.BitmapId != null;

  // Added 2026-09-09: reproduces the real window's own tab strip ("Button style" | "Image" — screenshot
  // supplied) instead of folding bitmap controls into the single ribbon. Bitmap fields (BitmapId/
  // Position/Sizemode/Transparency) live entirely on TilltplEnhancedKeys itself, not on Skins, so unlike
  // every "Button style" control above, nothing on this tab is ever locked by `skinMatched` — Apply Skin
  // has no bearing on a button's own image.
  const [dialogTab, setDialogTab] = useState('style');

  function toggleApplySkin() {
    if (item.ApplySkin) { onPatch({ ApplySkin: false }); return; }
    if (!skin) return;
    onPatch({ ApplySkin: true, ...skinToKeyStylePatch(skin) });
  }
  function setFontFlag(flag, value) {
    const next = { ...fontFlags, [flag]: value };
    onPatch({ FontAttributes: attrFromFontFlags(next) });
  }
  function clearImage() {
    onPatch({ BitmapId: null, BitmapPosition: null, BitmapTransparency: null, BitmapSizemode: null, TextArea: null });
  }
  function pickBitmap(b) {
    // Seeds sensible defaults the FIRST time an image is assigned (nothing to seed if one was already
    // set — an existing Position/Sizemode/Transparency is left alone when just swapping the picture).
    const patch = { BitmapId: b.Id };
    if (item.BitmapTransparency == null) patch.BitmapTransparency = 1;
    if (item.BitmapSizemode == null) patch.BitmapSizemode = 0;
    // 2026-09-10: Center's confirmed real value is 4, not 0 (see the BitmapPosition mapping fix) — this
    // seeds a freshly-assigned image to Center by default (the simplest, full-bleed treatment) until the
    // user picks a different alignment; it previously wrote 0, which is now confirmed to mean Top.
    if (item.BitmapPosition == null) patch.BitmapPosition = 4;
    onPatch(patch);
  }
  function setOpacityPercent(pct) {
    onPatch({ BitmapTransparency: Math.max(0, Math.min(100, Math.round(pct))) / 100 });
  }
  // CONFIRMED 2026-09-11 (see FILL_MODE_OPTIONS' header comment): Key Style is FillMode itself — Flat is
  // FillMode 4 and Image only is FillMode 3, full stop, not a bundle of corner/border/shadow booleans.
  function applyCornerPreset(preset) {
    if (preset === 'flat') onPatch({ FillMode: 4 });
    else if (preset === 'image') onPatch({ FillMode: 3 });
    // 'rounded': FillMode already holds a texture value (0/1/2/5) whenever the button isn't Flat/Image
    // only, so clicking Rounded from either of those just needs a sensible texture to land on — Solid,
    // matching what a fresh Rounded button defaults to. If it's already Rounded (0/1/2/5), leave the
    // current texture alone rather than stomping it back to Solid.
    else if (preset === 'rounded' && (item.FillMode === 3 || item.FillMode === 4)) onPatch({ FillMode: 5 });
  }
  // Key Style (Rounded/Flat/Image only) went through several wrong guesses before this — corner booleans
  // (individually, then all-four-true), then CornerRadius, then DrawBorders were each tried and each
  // falsified by Yann testing the same real button (TOTAL, then Key 7) live in Admin. The field that
  // actually is it: FillMode. CONFIRMED 2026-09-11 by watching Key 7's own record change on every single
  // save, not inferred from a schema doc — see FILL_MODE_OPTIONS' header comment for the full value list
  // and the exact same-record diffs (only FillMode — plus a moot BitmapSizemode, since this test key had
  // no bitmap — moved between saves; every corner/border/shadow field stayed byte-identical throughout).
  // Flat is FillMode 4 and Image only is FillMode 3; anything else (0/1/2/5) is Rounded with that texture.
  const flatActive = appearance.fillMode === 4;
  const imageOnlyActive = appearance.fillMode === 3;
  const roundedActive = !flatActive && !imageOnlyActive;

  // --- Key functionality (Category/Functions/Current function/Parameters) --------------------
  const [funcCategory, setFuncCategory] = useState('');
  const [funcFilter, setFuncFilter] = useState('');
  const [selectedFunc, setSelectedFunc] = useState(null);
  const catalog = useMemo(() => [
    ...FUNCTIONS_BY_NUMBER.map((f) => ({ ...f, isNumbered: true })),
    ...FUNCTION_CATALOG_REFERENCE_ONLY.map((f) => ({ ...f, isNumbered: false })),
  ], []);
  const filteredFunctions = useMemo(() => {
    const q = funcFilter.trim().toLowerCase();
    return catalog
      .filter((f) => !funcCategory || f.category === funcCategory)
      .filter((f) => !q || f.name.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [catalog, funcCategory, funcFilter]);
  const currentFunctionEntry = FUNCTIONS_BY_NUMBER.find((f) => f.number === item.FunctionNum);
  const currentFunctionLabel = currentFunctionEntry
    ? `${currentFunctionEntry.name} (#${currentFunctionEntry.number})`
    : (item.FunctionNum == null || item.FunctionNum === 0)
      ? 'Not used'
      : `Unrecognized code #${item.FunctionNum} — not in this app's catalog (doesn't mean it's invalid)`;

  return (
    <div className="modal-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal-panel" style={{ maxWidth: 860 }} onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-panel-header">
          <h3>Key Designer — {item.KeyText || '(button)'}</h3>
          <button className="btn secondary tiny" onClick={onClose}>✕ Close</button>
        </div>
        <div className="modal-panel-body">
          <div className="tab-strip">
            <button className={dialogTab === 'style' ? 'active' : ''} onClick={() => setDialogTab('style')}>Button style</button>
            <button className={dialogTab === 'image' ? 'active' : ''} onClick={() => { setDialogTab('image'); onLoadAllBitmaps && onLoadAllBitmaps(); }}>Image</button>
          </div>
          {dialogTab === 'style' && (
          <div className="kd-toolbar">
            <div className="kd-toolbar-group">
              <span className="kd-toolbar-group-label">Skin</span>
              <button
                className={`kd-applyskin-btn ${item.ApplySkin ? 'active' : ''}`}
                disabled={!item.ApplySkin && !skin}
                onClick={toggleApplySkin}
                title={skin ? '' : (skinLoadStatus || 'This till template has no Skin assigned (Manage Till Templates → Skin).')}
              >
                🎨 {item.ApplySkin ? 'Remove Skin match' : 'Apply Skin'}
              </button>
              <span className="kd-note">{item.ApplySkin ? 'Skin matched — style renders live from the Skin' : 'No skin matched — style comes from this button\'s own fields'}</span>
            </div>

            <div className="kd-toolbar-group">
              <span className="kd-toolbar-group-label">Key style</span>
              <div className="kd-toolbar-row">
                <button type="button" className={`kd-toggle-btn ${roundedActive ? 'active' : ''}`} disabled={skinMatched} onClick={() => applyCornerPreset('rounded')}>Rounded</button>
                <button type="button" className={`kd-toggle-btn ${flatActive ? 'active' : ''}`} disabled={skinMatched} onClick={() => applyCornerPreset('flat')}>Flat</button>
                <button
                  type="button"
                  className={`kd-toggle-btn ${imageOnlyActive ? 'active' : ''}`}
                  disabled={skinMatched || !hasBitmap}
                  title={hasBitmap ? 'Sets FillMode to Image only — no fill/border/shadow drawn, just the image' : 'Assign an image first, on the Image tab'}
                  onClick={() => applyCornerPreset('image')}
                >
                  Image only
                </button>
              </div>
              {/* CONFIRMED 2026-09-11 — Key Style IS FillMode, the same field as the Linear/Radial/Aqua/
                  Solid row right below. Flat=4, Image only=3, Rounded=whichever of 0/1/2/5 is currently
                  set. Confirmed live: Yann set one real button through all seven options in turn, saving
                  after each, and every single save round-tripped through Kumo showing only FillMode move
                  (plus a moot BitmapSizemode on a bitmap-less test key) — every corner boolean, CornerRadius,
                  DrawBorders/DrawShadow and border-edge field stayed byte-identical throughout. Corners/
                  Radius/Draw Shadow below are still real, independent per-corner rounding fields — Flat
                  just overrides them at render time (see styleFromAppearance) rather than reading them. */}
              <p className="hint" style={{ margin: '2px 0 0' }}>
                FillMode={appearance.fillMode} · corners TL={String(!!appearance.cornerTopleft)} TR=
                {String(!!appearance.cornerTopright)} BL={String(!!appearance.cornerBottomleft)} BR=
                {String(!!appearance.cornerBottomright)}, radius={appearance.cornerRadius}, shadow=
                {String(!!appearance.drawShadow)}, borders={String(!!appearance.drawBorders)}, hasImage=
                {String(hasBitmap)}
              </p>
              <div className="kd-toolbar-row">
                {FILL_MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className={`kd-toggle-btn ${appearance.fillMode === opt.value ? 'active' : ''}`}
                    disabled={skinMatched || flatActive || imageOnlyActive}
                    title={flatActive ? 'Not applicable while Flat is selected' : imageOnlyActive ? 'Not applicable while Image only is selected' : ''}
                    onClick={() => onPatch({ FillMode: opt.value })}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="kd-toolbar-group">
              <span className="kd-toolbar-group-label">Font</span>
              <div className="kd-toolbar-row">
                <input type="text" value={appearance.fontName} disabled={skinMatched} onChange={(e) => onPatch({ FontName: e.target.value })} placeholder="Font" style={{ maxWidth: 130 }} />
                <input type="number" value={item.FontSize || 10} min={6} max={60} disabled={skinMatched} onChange={(e) => onPatch({ FontSize: Number(e.target.value) || 10 })} style={{ maxWidth: 64 }} />
              </div>
              <div className="kd-toolbar-row">
                <label className="checkbox-line" style={{ marginTop: 0 }}><input type="checkbox" checked={fontFlags.bold} disabled={skinMatched} onChange={(e) => setFontFlag('bold', e.target.checked)} /> Bold</label>
                <label className="checkbox-line" style={{ marginTop: 0 }}><input type="checkbox" checked={fontFlags.italic} disabled={skinMatched} onChange={(e) => setFontFlag('italic', e.target.checked)} /> Italic</label>
                <label className="checkbox-line" style={{ marginTop: 0 }}><input type="checkbox" checked={fontFlags.underline} disabled={skinMatched} onChange={(e) => setFontFlag('underline', e.target.checked)} /> Underlined</label>
              </div>
            </div>

            <div className="kd-toolbar-group">
              <span className="kd-toolbar-group-label">Corners</span>
              <div className="kd-toolbar-row">
                {[
                  ['CornerTopleft', 'cornerTopleft', '◤'], ['CornerTopright', 'cornerTopright', '◥'],
                  ['CornerBottomleft', 'cornerBottomleft', '◣'], ['CornerBottomright', 'cornerBottomright', '◢'],
                ].map(([field, appearanceField, glyph]) => (
                  <button
                    key={field}
                    type="button"
                    className={`kd-corner-btn ${appearance[appearanceField] ? 'active' : ''}`}
                    // Disabled while Flat (FillMode 4) is active — real Admin greys Corners/Radius out
                    // under Flat regardless of what these booleans hold, since Flat overrides them at
                    // render time (see styleFromAppearance).
                    disabled={skinMatched || flatActive}
                    title={field.replace('Corner', '')}
                    onClick={() => onPatch({ [field]: !item[field] })}
                  >
                    {glyph}
                  </button>
                ))}
              </div>
              <div className="kd-toolbar-row">
                <label className="checkbox-line" style={{ marginTop: 0 }}>
                  {/* Greyed out under Flat (FillMode 4), editable under Rounded/Image only. */}
                  <input type="checkbox" checked={appearance.drawShadow} disabled={skinMatched || flatActive} onChange={(e) => onPatch({ DrawShadow: e.target.checked })} /> Draw Shadow
                </label>
                <span style={{ fontSize: 11.5 }}>Radius</span>
                {/* Greyed out under Flat (FillMode 4), editable under Rounded/Image only. */}
                <input type="number" min={0} max={50} value={appearance.cornerRadius} disabled={skinMatched || flatActive} onChange={(e) => onPatch({ CornerRadius: Math.max(0, Math.min(50, Number(e.target.value) || 0)) })} style={{ maxWidth: 56 }} />
              </div>
            </div>

            <div className="kd-toolbar-group">
              <span className="kd-toolbar-group-label">Borders</span>
              <label className="checkbox-line" style={{ marginTop: 0 }}>
                {/* Image only (FillMode 3) makes styleFromAppearance skip borders entirely regardless of
                    this field's stored value — disabled here so the control doesn't look editable while
                    it has no visible effect. */}
                <input type="checkbox" checked={appearance.drawBorders} disabled={skinMatched || imageOnlyActive} onChange={(e) => onPatch({ DrawBorders: e.target.checked })} /> Draw borders
              </label>
              <div className="kd-toolbar-row">
                {[['LeftBorder', 'leftBorder', 'L'], ['TopBorder', 'topBorder', 'T'], ['RightBorder', 'rightBorder', 'R'], ['BottomBorder', 'bottomBorder', 'B']].map(([field, appearanceField, letter]) => (
                  <label key={field} className="checkbox-line" style={{ marginTop: 0 }}>
                    <input type="checkbox" checked={appearance[appearanceField]} disabled={skinMatched || !appearance.drawBorders || imageOnlyActive} onChange={(e) => onPatch({ [field]: e.target.checked })} /> {letter}
                  </label>
                ))}
                {/* Image only (FillMode 3) doesn't clear DrawBorders/the per-side flags — it just makes
                    styleFromAppearance ignore them at render time — so these are disabled here purely so
                    the controls don't look editable while they have no visible effect, not because the
                    underlying fields were forced. */}
                <input type="number" min={1} max={20} value={appearance.borderWidth} disabled={skinMatched || imageOnlyActive} onChange={(e) => onPatch({ BorderWidth: Math.max(1, Number(e.target.value) || 1) })} style={{ maxWidth: 50 }} title="Border width" />
              </div>
            </div>
          </div>
          )}

          {dialogTab === 'image' && (
          <div className="kd-toolbar">
            <div className="kd-toolbar-group">
              <span className="kd-toolbar-group-label">Available images</span>
              <div className="kd-toolbar-row">
                <button type="button" className="kd-toggle-btn" onClick={clearImage} disabled={!hasBitmap} title="Remove this button's image">🚫 Clear Image</button>
              </div>
              <div style={{ display: 'flex', gap: 5, overflowX: 'auto', maxWidth: 280, padding: '4px 0' }}>
                {allBitmapsStatus === 'loading' && <span className="hint" style={{ margin: 0 }}>Loading images…</span>}
                {allBitmapsStatus === 'error' && <span className="hint" style={{ margin: 0, color: 'var(--err)' }}>Couldn't load the image library.</span>}
                {Array.isArray(allBitmaps) && allBitmaps.length === 0 && <span className="hint" style={{ margin: 0 }}>No images in this system yet.</span>}
                {Array.isArray(allBitmaps) && allBitmaps.map((b) => (
                  <button
                    key={b.Id}
                    type="button"
                    onClick={() => pickBitmap(b)}
                    title={b.Description || `Bitmap #${b.Id}`}
                    style={{
                      width: 38, height: 38, padding: 0, flex: '0 0 auto', position: 'relative', overflow: 'hidden',
                      border: item.BitmapId === b.Id ? '2px solid var(--accent)' : '1px solid var(--border)',
                      borderRadius: 4, background: '#fff', cursor: 'pointer',
                    }}
                  >
                    {b.BitmapFile && <KeyIcon base64={b.BitmapFile} sizemode={0} transparency={1} />}
                  </button>
                ))}
              </div>
            </div>

            <div className="kd-toolbar-group">
              <span className="kd-toolbar-group-label">Image Alignment</span>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 26px)', gridTemplateRows: 'repeat(3, 26px)', gap: 2 }}>
                {POSITION_BUTTONS.map((p) => (
                  <button
                    key={p.value}
                    type="button"
                    className={`kd-corner-btn ${item.BitmapPosition === p.value ? 'active' : ''}`}
                    disabled={!hasBitmap}
                    title={p.title}
                    style={{ gridColumn: p.col, gridRow: p.row, borderRadius: '50%' }}
                    onClick={() => onPatch({ BitmapPosition: p.value })}
                  >
                    {p.glyph}
                  </button>
                ))}
              </div>
              {/* 2026-09-11: shows the RAW stored value next to the pad, in the same numbering this app's
                  pad currently sends/reads (0=Top,1=Left,2=Bottom,3=Right,4=Center — confirmed against a
                  real physical till on 2026-09-10, see project memory). If this designer's highlighted
                  button doesn't match the real till's own alignment for the same raw number, that's the
                  number to report back — it pins the mismatch to a concrete value instead of a re-guess. */}
              <p className="hint" style={{ margin: '4px 0 0' }}>
                Raw BitmapPosition: {item.BitmapPosition == null ? '(none)' : item.BitmapPosition}
              </p>
            </div>

            <div className="kd-toolbar-group">
              <span className="kd-toolbar-group-label">Image size</span>
              <div className="kd-toolbar-row">
                {SIZEMODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className={`kd-toggle-btn ${item.BitmapSizemode === opt.value ? 'active' : ''}`}
                    disabled={!hasBitmap}
                    onClick={() => onPatch({ BitmapSizemode: opt.value })}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="kd-toolbar-group">
              <span className="kd-toolbar-group-label">Image Settings</span>
              <div className="kd-toolbar-row">
                <span style={{ fontSize: 11.5 }}>Opacity</span>
                <input
                  type="number" min={0} max={100} disabled={!hasBitmap}
                  value={item.BitmapTransparency == null ? 100 : Math.round(item.BitmapTransparency * 100)}
                  onChange={(e) => setOpacityPercent(Number(e.target.value))}
                  style={{ maxWidth: 60 }}
                />
              </div>
              <div className="kd-toolbar-row">
                {
                  // 2026-09-10: previously gated on BitmapSizemode === Crop (a guess about when the real
                  // dialog enables this field) and had no effect on rendering at all. A real button
                  // screenshot then showed what this field is actually FOR: reserving a real, separate
                  // strip for Key Text next to the icon — which only makes sense once the icon isn't
                  // Centered (Center still overlays text on top of the full icon, unaffected by this).
                  // Gating switched to that instead, and it now genuinely drives the canvas/preview layout
                  // — see KeyBody's own comment.
                }
                <span style={{ fontSize: 11.5 }} title="Percentage of the button given to the Key Text strip when the icon isn't Centered; the icon fills the rest.">Text Space</span>
                <input
                  type="number" min={25} max={50}
                  // 2026-09-10: Center's confirmed real value is 4, not 0 (see the BitmapPosition mapping
                  // fix), so `!item.BitmapPosition` (falsy check) no longer correctly detects Center —
                  // it would now wrongly disable this for Top (0, falsy) and wrongly enable it for Center
                  // (4, truthy). Checks the actual confirmed Center value directly instead.
                  disabled={!hasBitmap || item.BitmapPosition == null || item.BitmapPosition === 4}
                  value={item.TextArea ?? 35}
                  onChange={(e) => onPatch({ TextArea: Math.max(25, Math.min(50, Number(e.target.value) || 25)) })}
                  style={{ maxWidth: 60 }}
                />
                <span style={{ fontSize: 11.5 }}>%</span>
              </div>
              <p className="kd-note">
                Fit/Stretch/Crop and Image Alignment's exact numeric codes aren't confirmed against a live
                deployment yet (see KeyIcon's own comment) — reload a saved button and check its picked
                option came back the same if this matters for how it's actually set up.
              </p>
            </div>
          </div>
          )}

          <div className="kd-grid-2">
            <div>
              <label>Key Text</label>
              <textarea rows={3} maxLength={40} value={item.KeyText || ''} onChange={(e) => onPatch({ KeyText: e.target.value })} />
              <label className="opt" style={{ marginTop: 8 }}>Access Level</label>
              <input type="number" value={item.AccessLevel ?? ''} onChange={(e) => onPatch({ AccessLevel: e.target.value === '' ? null : Number(e.target.value) })} style={{ maxWidth: 100 }} />

              <div className="kd-toolbar-row" style={{ marginTop: 12 }}>
                {[
                  ['bgColor', 'BgColor', 'Background colour'],
                  ['fgColor', 'FgColor', 'Foreground colour'],
                  ['borderColor', 'BorderColor', 'Border colour'],
                ].map(([appearanceField, itemField, label]) => (
                  <div key={itemField} className="kd-color-field" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 3 }}>
                    <label className="opt" style={{ margin: 0 }}>{label}</label>
                    <div className="kd-color-field">
                      <input
                        type="color"
                        disabled={skinMatched}
                        value={oleColorToCss(appearance[appearanceField])}
                        onChange={(e) => onPatch({ [itemField]: cssToOleColor(e.target.value) })}
                      />
                      <span>{oleColorToRgbText(appearance[appearanceField])}</span>
                    </div>
                  </div>
                ))}
              </div>
              {skinMatched && <p className="hint" style={{ marginTop: 6 }}>Colours come from the assigned Skin while it's matched — "Remove Skin match" above to set them manually.</p>}
            </div>

            <div>
              <label>Key Preview</label>
              <div className="kd-preview-box">
                <div style={previewStyle}>
                  <KeyBody
                    iconEntry={iconEntry}
                    sizemode={item.BitmapSizemode}
                    transparency={item.BitmapTransparency}
                    position={item.BitmapPosition}
                    textArea={item.TextArea}
                    label={item.KeyText}
                    placeholder="(button)"
                  />
                </div>
              </div>
              <p className="kd-note">
                Live preview — resolved the same way the canvas draws this button.
                {item.BitmapId != null && iconEntry?.status !== 'ready' && (
                  iconEntry?.status === 'error'
                    ? ` Icon #${item.BitmapId} is assigned but couldn't be loaded/decoded.`
                    : ` Loading icon #${item.BitmapId}…`
                )}
              </p>
            </div>
          </div>

          <div className="kd-section">
            <h4>Key functionality</h4>
            <p className="hint" style={{ marginTop: 0 }}>
              Current function: <strong>{currentFunctionLabel}</strong>
              {item.DataId != null ? `, DataId: ${item.DataId}` : ''}
              {item.SecondaryDataId != null ? `, SecondaryDataId: ${item.SecondaryDataId}` : ''}
            </p>
            <div className="row">
              <div>
                <label className="opt">Category</label>
                <select value={funcCategory} onChange={(e) => setFuncCategory(e.target.value)}>
                  <option value="">All categories</option>
                  {ALL_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <div>
                <label className="opt">Filter</label>
                <input type="text" value={funcFilter} onChange={(e) => setFuncFilter(e.target.value)} placeholder="Search function name…" />
              </div>
            </div>
            <div style={{ maxHeight: 170, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 6, marginTop: 8 }}>
              {filteredFunctions.length === 0 && <p className="hint" style={{ margin: 8 }}>No matching functions.</p>}
              {filteredFunctions.map((f) => {
                const rowKey = f.isNumbered ? `n${f.number}` : `r${f.name}`;
                const isSel = selectedFunc && (selectedFunc.isNumbered ? selectedFunc.number === f.number : selectedFunc.name === f.name);
                return (
                  <div
                    key={rowKey}
                    className="tree-row"
                    style={{ background: isSel ? '#eef2fd' : undefined, justifyContent: 'space-between' }}
                    onClick={() => setSelectedFunc(f)}
                  >
                    <span>{f.name}</span>
                    <span className={`pill ${f.isNumbered ? '' : 'muted'}`}>{f.isNumbered ? `#${f.number}` : 'no code'}</span>
                  </div>
                );
              })}
            </div>
            {selectedFunc && (
              <div style={{ marginTop: 8 }}>
                <p className="hint" style={{ margin: 0 }}>{selectedFunc.desc}</p>
                {selectedFunc.isNumbered ? (
                  <button
                    className="btn secondary tiny"
                    style={{ marginTop: 6 }}
                    onClick={() => onPatch({ FunctionNum: selectedFunc.number, DataId: null, SecondaryDataId: null })}
                  >
                    Use "{selectedFunc.name}" (FunctionNum {selectedFunc.number})
                  </button>
                ) : (
                  <p className="kd-note">
                    No published FunctionNum for this one — tcPOS keeps it in an internal code table
                    ("KeyData class", per the SQL schema's own column comment) this app can't read.
                    Enter the code directly below if you already know it.
                  </p>
                )}
              </div>
            )}
            <div className="row" style={{ marginTop: 10 }}>
              <div>
                <label className="opt">FunctionNum (raw)</label>
                <input type="number" value={item.FunctionNum ?? 0} onChange={(e) => onPatch({ FunctionNum: Number(e.target.value) || 0 })} />
              </div>
              <div>
                <label className="opt">DataId (raw)</label>
                <input type="number" value={item.DataId ?? ''} onChange={(e) => onPatch({ DataId: e.target.value === '' ? null : Number(e.target.value) })} />
              </div>
              <div>
                <label className="opt">SecondaryDataId (raw)</label>
                <input type="number" value={item.SecondaryDataId ?? ''} onChange={(e) => onPatch({ SecondaryDataId: e.target.value === '' ? null : Number(e.target.value) })} />
              </div>
            </div>
            <p className="kd-note">
              Catalog: {FUNCTIONS_BY_NUMBER.length - 1} functions with a manual-confirmed FunctionNum (from
              the manual's "List of Function Keys {'{Function}'} in numeric order" chapter), plus{' '}
              {FUNCTION_CATALOG_REFERENCE_ONLY.length} more named functions (from "List of all Function Keys
              by category") whose numeric code isn't published anywhere available to this app — Parameter
              1/Parameter 2 option wiring isn't built for any of them yet, only the raw DataId/
              SecondaryDataId fields above. See those two manual chapters for the complete reference.
            </p>
          </div>

          <div className="btn-row" style={{ marginTop: 14 }}>
            <button className="btn" onClick={onClose}>Done</button>
            <span className="hint" style={{ margin: 0 }}>
              Changes apply immediately to this session — use the designer's own "Save" button to write them to tcPOS.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

// --- Operator Display / Selling List configuration dialogs -------------------
// Added 2026-09-11 (2nd pass). Two asks in one message: the Selling List was still not visible on the
// canvas, and the Operator Display should open tcPOS's own window instead of being an inert preview
// (screenshot of "Display Configuration" supplied: a Foreground Color group box and a Background Color
// group box, each with a swatch + an "R, G, B" readout + a picker; an "Apply skin" checkbox; a live
// black-bordered two-line preview; OK and Cancel).
//
// Both elements are single fields on the layer's ONE TilltplLayerParameters record, not repeatable
// placed items, so these are plain modals over that record rather than anything in the designer's
// `items` array. Confirmed field sets (raw KUMO swagger, TilltplLayerParametersOut):
//   SellingListX/Y/Width/Height, SellingListScrollsize, SellingListScalefont,
//   SellingListBackcolor, SellingListAltcolor, ListboxApplySkin
//   OpDisplayX/Y/Width/Height, OpDisplayFgcolor, OpDisplayBgcolor, DisplayApplySkin
// ("Apply skin" is therefore a REAL persisted field per element, not a UI-only toggle - and the Skins
// entity carries the matching OpDisplayFgcolor/OpDisplayBgcolor/SellingListBackcolor/SellingListAltcolor
// for it to read from, exactly like a button's ApplySkin reads the Skin's Key* fields.)
//
// Edits are held in local draft state and only written on OK, matching the real window's OK/Cancel;
// Cancel discards. OK writes straight through patchLayerParams (immediate Kumo update/create, same as
// the layer background colour) rather than being queued behind the designer's own Save button.
//
// NOT built: dragging/resizing either element directly on the canvas the way the real designer does -
// that needs the getKey/patchItem machinery the `items` array has and a layer-singleton field does not.
// Geometry is edited numerically here instead. PrintButtons* (the third element on the same record) is
// still entirely unbuilt - never requested.

function colorInputValue(oleValue, fallback) {
  const css = oleColorToCss(oleValue);
  return css === 'transparent' ? fallback : css;
}

function ColorGroupBox({ label, value, onChange, disabled }) {
  return (
    <div className="kd-toolbar-group" style={{ minWidth: 248 }}>
      <span className="kd-toolbar-group-label">{label}</span>
      <div className="kd-toolbar-row" style={{ alignItems: 'center', gap: 8 }}>
        <span
          style={{
            width: 28, height: 16, display: 'inline-block', borderRadius: 2,
            border: '1px solid #7a7a7a', background: colorInputValue(value, '#ffffff'),
          }}
        />
        <span style={{ fontSize: 12, minWidth: 88 }}>{colorLabel(value)}</span>
        <input
          type="color"
          disabled={disabled}
          value={colorInputValue(value, '#ffffff')}
          onChange={(e) => onChange(cssToOleColor(e.target.value))}
          style={{ width: 44, padding: 2 }}
        />
      </div>
    </div>
  );
}

function PlacementFields({ x, y, w, h, onChange, onPlaceDefaults, placed }) {
  const shown = (v) => (v == null ? '' : v);
  const set = (axis) => (e) => onChange(axis, e.target.value === '' ? null : Math.max(0, Number(e.target.value) || 0));
  return (
    <div className="kd-toolbar-group" style={{ minWidth: 330 }}>
      <span className="kd-toolbar-group-label">Placement (X / Y / Width / Height)</span>
      <div className="kd-toolbar-row" style={{ gap: 6, alignItems: 'center' }}>
        <input type="number" value={shown(x)} onChange={set('x')} placeholder="X" style={{ maxWidth: 70 }} />
        <input type="number" value={shown(y)} onChange={set('y')} placeholder="Y" style={{ maxWidth: 70 }} />
        <input type="number" value={shown(w)} onChange={set('w')} placeholder="W" style={{ maxWidth: 70 }} />
        <input type="number" value={shown(h)} onChange={set('h')} placeholder="H" style={{ maxWidth: 70 }} />
        {!placed && (
          <button type="button" className="btn secondary tiny" onClick={onPlaceDefaults}>Place on canvas</button>
        )}
      </div>
      <p className="kd-note">
        All four must be filled in or the element is not drawn at all - an empty set here is exactly why
        an element can look "missing" on the canvas. Values are stored design-space units, the same ones
        every button&apos;s LocationX/Y use, not on-screen pixels. The real tcPOS designer sets these by
        dragging the element on its own canvas; this app edits them numerically (dragging these two is
        not built - they are single fields on the layer record, not placed items).
      </p>
    </div>
  );
}

function OperatorDisplayDialog({ params, skin, defaultGeometry, onApply, onClose }) {
  const [draft, setDraft] = useState(() => ({
    OpDisplayX: params?.OpDisplayX ?? null,
    OpDisplayY: params?.OpDisplayY ?? null,
    OpDisplayWidth: params?.OpDisplayWidth ?? null,
    OpDisplayHeight: params?.OpDisplayHeight ?? null,
    OpDisplayFgcolor: params?.OpDisplayFgcolor ?? null,
    OpDisplayBgcolor: params?.OpDisplayBgcolor ?? null,
    DisplayApplySkin: !!params?.DisplayApplySkin,
  }));
  const patch = (p) => setDraft((d) => ({ ...d, ...p }));
  const skinned = !!draft.DisplayApplySkin && !!skin;
  const fg = skinned ? skin.OpDisplayFgcolor : draft.OpDisplayFgcolor;
  const bg = skinned ? skin.OpDisplayBgcolor : draft.OpDisplayBgcolor;
  const placed = draft.OpDisplayX != null && draft.OpDisplayY != null
    && draft.OpDisplayWidth != null && draft.OpDisplayHeight != null;
  const geomKeys = { x: 'OpDisplayX', y: 'OpDisplayY', w: 'OpDisplayWidth', h: 'OpDisplayHeight' };

  return (
    <div className="modal-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal-panel" style={{ maxWidth: 620 }} onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-panel-header">
          <h3>Display Configuration</h3>
          <button className="btn secondary tiny" onClick={onClose}>&#10005; Close</button>
        </div>
        <div className="modal-panel-body">
          <div className="kd-toolbar">
            <ColorGroupBox
              label="Foreground Color"
              value={fg}
              disabled={skinned}
              onChange={(v) => patch({ OpDisplayFgcolor: v })}
            />
            <ColorGroupBox
              label="Background Color"
              value={bg}
              disabled={skinned}
              onChange={(v) => patch({ OpDisplayBgcolor: v })}
            />
            <div className="kd-toolbar-group" style={{ minWidth: 300 }}>
              <span className="kd-toolbar-group-label">Skin</span>
              <label className="kd-toolbar-row" style={{ gap: 6, alignItems: 'center', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={!!draft.DisplayApplySkin}
                  onChange={(e) => patch({ DisplayApplySkin: e.target.checked })}
                />
                <span>Apply skin</span>
              </label>
              <p className="kd-note">
                {!skin
                  ? "This template has no Skin assigned, so turning this on has nothing to read from - the layer's own two colours stay in use."
                  : draft.DisplayApplySkin
                    ? "On - the display renders live from the template's Skin (Skins.OpDisplayFgcolor / OpDisplayBgcolor) and the two colour fields above are locked, exactly like a button's Apply Skin."
                    : "Off - the two colour fields above are this layer's own stored OpDisplayFgcolor / OpDisplayBgcolor."}
              </p>
            </div>
            <PlacementFields
              x={draft.OpDisplayX}
              y={draft.OpDisplayY}
              w={draft.OpDisplayWidth}
              h={draft.OpDisplayHeight}
              placed={placed}
              onChange={(axis, v) => patch({ [geomKeys[axis]]: v })}
              onPlaceDefaults={() => patch(defaultGeometry)}
            />
          </div>

          <div style={{ marginTop: 14 }}>
            <label className="opt">Preview</label>
            <div
              style={{
                width: 262, height: 78, boxSizing: 'border-box', padding: '8px 12px',
                border: '3px solid #000000', display: 'flex', flexDirection: 'column',
                justifyContent: 'center', gap: 4, fontFamily: 'monospace', fontWeight: 700, fontSize: 13,
                background: colorInputValue(bg, '#ffffff'),
                color: colorInputValue(fg, '#000000'),
              }}
            >
              <div>Line 1</div>
              <div>Line 2</div>
            </div>
          </div>

          <div className="btn-row" style={{ marginTop: 14 }}>
            <button className="btn" onClick={() => onApply(draft)}>OK</button>
            <button className="btn secondary" onClick={onClose}>Cancel</button>
            <span className="hint" style={{ margin: 0 }}>
              OK writes this layer&apos;s TilltplLayerParameters record in tcPOS straight away (same as the
              layer background colour) - it is not queued behind the designer&apos;s Save button. Cancel
              discards.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

// Rebuilt 2026-09-11 (4th pass) from a screenshot of the REAL window ("This is what can be edited for
// the selling list"): a "Define scroll buttons size" slider, an "Auto scale items fonts" checkbox, a
// "Use alternate background color" checkbox, a "Hide buttons" checkbox, a "Background color" group box
// and a greyed-out "Alternate color" group box reading "Transparent", an "Apply skin" checkbox, and
// OK/Cancel.
//
// TWO of those controls have NO column of their own. Verified against the real DDL in this project's own
// `tcPOS Database Schema.sql` (table `tilltpl_layer_parameters`), whose columns are exactly the Kumo
// fields and nothing more: id, till_template_id, layer_num, label, selling_list_x/y/width/height,
// selling_list_scrollsize, selling_list_scalefont, selling_list_backcolor, selling_list_altcolor,
// op_display_*, print_buttons_*, background_color_1/2, bitmap_id, bitmap_position, apply_skin,
// display_apply_skin, listbox_apply_skin. So unlike the Key Style saga (a field hunted for and never
// found), here the table is fully known and both controls MUST be derived from a column that does exist:
//
//   - "Use alternate background color" <-> whether `selling_list_altcolor` IS NULL. The screenshot backs
//     this directly: the checkbox is clear and the Alternate color box beside it is greyed out reading
//     "Transparent", which is exactly a null colour. Unticking here writes NULL; ticking restores the
//     last colour (or white).  CONFIDENT.
//   - "Hide buttons" <-> `selling_list_scrollsize` being 0 (or null), the only column the scroll buttons
//     could possibly live in. Ticking writes 0 and disables the slider; unticking restores the previous
//     size (or 10).  PLAUSIBLE BUT UNCONFIRMED - the raw stored value is printed under the slider so a
//     real-system comparison can settle it, per this project's rule about not silently guessing.
//
// Placement (X/Y/W/H) is this app's own addition, not part of the real window - the real designer sets
// geometry by dragging on the canvas, which this app now also supports; the fields stay for placing an
// element that has no geometry at all yet.
function SellingListDialog({ params, skin, defaultGeometry, onApply, onClose }) {
  const [draft, setDraft] = useState(() => ({
    SellingListX: params?.SellingListX ?? null,
    SellingListY: params?.SellingListY ?? null,
    SellingListWidth: params?.SellingListWidth ?? null,
    SellingListHeight: params?.SellingListHeight ?? null,
    SellingListBackcolor: params?.SellingListBackcolor ?? null,
    SellingListAltcolor: params?.SellingListAltcolor ?? null,
    SellingListScrollsize: params?.SellingListScrollsize ?? null,
    SellingListScalefont: !!params?.SellingListScalefont,
    ListboxApplySkin: !!params?.ListboxApplySkin,
  }));
  // Remembers what to restore when a derived checkbox is ticked back on, so turning one off and on again
  // doesn't silently lose the value it had.
  const lastAltColor = useRef(params?.SellingListAltcolor ?? 0xffffff);
  const lastScrollSize = useRef(params?.SellingListScrollsize || 10);
  const patch = (p) => setDraft((d) => ({ ...d, ...p }));
  const skinned = !!draft.ListboxApplySkin && !!skin;
  const back = skinned ? skin.SellingListBackcolor : draft.SellingListBackcolor;
  const alt = skinned ? skin.SellingListAltcolor : draft.SellingListAltcolor;
  const useAltColor = alt != null;
  const scrollSize = draft.SellingListScrollsize || 0;
  const hideButtons = scrollSize === 0;
  const placed = draft.SellingListX != null && draft.SellingListY != null
    && draft.SellingListWidth != null && draft.SellingListHeight != null;
  const geomKeys = { x: 'SellingListX', y: 'SellingListY', w: 'SellingListWidth', h: 'SellingListHeight' };

  function toggleAltColor(on) {
    if (on) patch({ SellingListAltcolor: lastAltColor.current ?? 0xffffff });
    else { if (draft.SellingListAltcolor != null) lastAltColor.current = draft.SellingListAltcolor; patch({ SellingListAltcolor: null }); }
  }
  function toggleHideButtons(on) {
    if (on) { if (scrollSize > 0) lastScrollSize.current = scrollSize; patch({ SellingListScrollsize: 0 }); }
    else patch({ SellingListScrollsize: lastScrollSize.current || 10 });
  }

  return (
    <div className="modal-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal-panel" style={{ maxWidth: 640 }} onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-panel-header">
          <h3>Selling List Configuration</h3>
          <button className="btn secondary tiny" onClick={onClose}>&#10005; Close</button>
        </div>
        <div className="modal-panel-body">
          <div style={{ marginBottom: 10 }}>
            <label className="opt">Define scroll buttons size</label>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <input
                type="range" min={0} max={99} step={1}
                disabled={hideButtons}
                value={scrollSize}
                onChange={(e) => patch({ SellingListScrollsize: Number(e.target.value) })}
                style={{ flex: 1, maxWidth: 380 }}
              />
              <span style={{ fontSize: 12, minWidth: 150 }}>
                SellingListScrollsize: {draft.SellingListScrollsize == null ? 'not set' : draft.SellingListScrollsize}
              </span>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', marginBottom: 4 }}>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={!!draft.SellingListScalefont}
                onChange={(e) => patch({ SellingListScalefont: e.target.checked })}
              />
              <span>Auto scale items fonts</span>
            </label>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: skinned ? 'default' : 'pointer' }}>
              <input
                type="checkbox"
                disabled={skinned}
                checked={useAltColor}
                onChange={(e) => toggleAltColor(e.target.checked)}
              />
              <span>Use alternate background color</span>
            </label>
          </div>
          <div style={{ marginBottom: 10 }}>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer', width: 'fit-content' }}>
              <input type="checkbox" checked={hideButtons} onChange={(e) => toggleHideButtons(e.target.checked)} />
              <span>Hide buttons</span>
            </label>
          </div>

          <div className="kd-toolbar">
            <ColorGroupBox
              label="Background color"
              value={back}
              disabled={skinned}
              onChange={(v) => patch({ SellingListBackcolor: v })}
            />
            <ColorGroupBox
              label="Alternate color"
              value={alt}
              disabled={skinned || !useAltColor}
              onChange={(v) => patch({ SellingListAltcolor: v })}
            />
            <div className="kd-toolbar-group" style={{ minWidth: 290 }}>
              <span className="kd-toolbar-group-label">Skin</span>
              <label className="kd-toolbar-row" style={{ gap: 6, alignItems: 'center', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={!!draft.ListboxApplySkin}
                  onChange={(e) => patch({ ListboxApplySkin: e.target.checked })}
                />
                <span>Apply skin</span>
              </label>
              <p className="kd-note">
                {!skin
                  ? 'This template has no Skin assigned, so turning this on has nothing to read from.'
                  : draft.ListboxApplySkin
                    ? "On - rows render live from the Skin (Skins.SellingListBackcolor / SellingListAltcolor) and both colour boxes are locked."
                    : "Off - both colour boxes are this layer's own stored values."}
              </p>
            </div>
            <PlacementFields
              x={draft.SellingListX}
              y={draft.SellingListY}
              w={draft.SellingListWidth}
              h={draft.SellingListHeight}
              placed={placed}
              onChange={(axis, v) => patch({ [geomKeys[axis]]: v })}
              onPlaceDefaults={() => patch(defaultGeometry)}
            />
          </div>

          <div style={{ marginTop: 14 }}>
            <label className="opt">Preview</label>
            <div
              style={{
                width: 300, height: 150, boxSizing: 'border-box', border: '3px solid #000000',
                background: colorInputValue(back, '#ffffff'), color: '#111111', fontSize: 12,
                display: 'flex', flexDirection: 'row', overflow: 'hidden',
              }}
            >
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                {[0, 1, 2, 3, 4].map((i) => (
                  <div
                    key={i}
                    style={{
                      flex: '0 0 20%', display: 'flex', alignItems: 'center', padding: '0 8px',
                      background: (i % 2 === 1 && alt != null) ? oleColorToCss(alt) : 'transparent',
                    }}
                  >
                    Item {i}
                  </div>
                ))}
              </div>
              {!hideButtons && (
                <div style={{ flex: `0 0 ${Math.max(10, scrollSize)}px`, display: 'flex', flexDirection: 'column', borderLeft: '1px solid rgba(0,0,0,0.25)' }}>
                  <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.10)' }}>&#9650;</div>
                  <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.10)', borderTop: '1px solid rgba(0,0,0,0.2)' }}>&#9660;</div>
                </div>
              )}
            </div>
            <p className="kd-note">
              The real window has no separate column for &quot;Use alternate background color&quot; or
              &quot;Hide buttons&quot; - checked against the actual `tilltpl_layer_parameters` DDL. The
              first is the alternate colour being NULL (confirmed by the screenshot&apos;s greyed
              &quot;Transparent&quot;); the second is this app&apos;s reading of a scroll size of 0, which
              is PLAUSIBLE BUT UNCONFIRMED - compare the raw value above against a real till before
              trusting it. Item font (Skins.SellinglistFontName) and what &quot;Auto scale items fonts&quot;
              does to it are not rendered here.
            </p>
          </div>

          <div className="btn-row" style={{ marginTop: 14 }}>
            <button className="btn" onClick={() => onApply(draft)}>OK</button>
            <button className="btn secondary" onClick={onClose}>Cancel</button>
            <span className="hint" style={{ margin: 0 }}>
              OK writes this layer&apos;s TilltplLayerParameters record in tcPOS straight away. Cancel
              discards.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

// --- Info Panel Designer -----------------------------------------------------
// Added 2026-09-11 (5th pass), per "The info boxes actually have this editor" + screenshots of BOTH
// tabs of tcPOS's own "Info Panel Designer" window. Opened by double-clicking an info panel on the
// canvas, mirroring how a button opens the Key Designer.
//
// Reproduced from the screenshots, control by control:
//   Ribbon  - Main: Save | Skin: Apply Skin | Panel Borders: No borders / Square / Rounded
//             Title Style: Font, Font Size, b/i/u, 5-way position pad (left/up/red-X/down/right)
//             Body Style: Font, Font Size, b/i/u | Close
//   Left    - Info Panel Title: Foreground Color, Background Color, Title Text
//   Middle  - Info Panel Functionality: Function combo, Parameter (disabled unless the function takes
//             one), Preview
//   Right   - Info Panel Body: Border Color, Foreground Color, Background color, Body Text
//   Tab 2   - Image: Clear Image, Available images, Image Alignment pad
//
// Every one of those lands on a real column of `tilltpl_info_texts` (full DDL checked) - no derived
// controls here, unlike the Selling List window. The two soft spots are BorderStyle's member order and
// TitlePosition's numbering, both flagged at their constants above and surfaced raw in the UI.
//
// Edits go through onPatch -> patchItem, so an info panel behaves like every other item: changes are
// pending until the designer's own Save button, NOT written immediately (the layer-singleton elements
// are the exception, not this).
function InfoPanelDesignerDialog({ item, skin, bitmapCache, allBitmaps, allBitmapsStatus, onLoadAllBitmaps, onPatch, onClose }) {
  const [tab, setTab] = useState('style');
  const skinMatched = !!item.ApplySkin && !!skin;
  const titleFlags = fontFlagsFromAttr(item.TitleFontAttributes);
  const bodyFlags = fontFlagsFromAttr(item.FontAttributes);
  const catalogEntry = infoFunctionByNumber(item.FunctionNum);
  const hasBitmap = item.BitmapId != null;
  const iconEntry = hasBitmap ? bitmapCache?.[item.BitmapId] : null;
  const showTitleBar = item.TitlePosition !== 4 && !!(item.TitleText || '').trim();
  const titleAbove = item.TitlePosition === 0 || item.TitlePosition == null;
  const radius = item.BorderStyle === 2 ? 8 : 0;
  const bordered = item.BorderStyle !== 0;
  // What the real Admin preview shows: the function's own sample content when the panel has no fixed
  // body text of its own. Only available for a function whose numeric code this app knows - see
  // INFO_FUNCTION_CATALOG's comment on why none are known yet.
  const previewBody = (item.Text || '').trim() || catalogEntry?.sample || '';

  const categories = Array.from(new Set(INFO_FUNCTION_CATALOG.map((f) => f.category)));

  return (
    <div className="modal-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal-panel" style={{ maxWidth: 980 }} onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-panel-header">
          <h3>Info Panel Designer</h3>
          <button className="btn secondary tiny" onClick={onClose}>&#10005; Close</button>
        </div>
        <div className="modal-panel-body">
          <div className="tab-strip">
            <button className={tab === 'style' ? 'active' : ''} onClick={() => setTab('style')}>Info Panel Style</button>
            <button className={tab === 'image' ? 'active' : ''} onClick={() => { setTab('image'); onLoadAllBitmaps && onLoadAllBitmaps(); }}>Image</button>
          </div>

          {tab === 'style' && (
            <>
              <div className="kd-toolbar">
                <div className="kd-toolbar-group">
                  <span className="kd-toolbar-group-label">Skin</span>
                  <div className="kd-toolbar-row">
                    <button
                      type="button"
                      className={`kd-applyskin-btn ${item.ApplySkin ? 'active' : ''}`}
                      disabled={!item.ApplySkin && !skin}
                      onClick={() => onPatch({ ApplySkin: !item.ApplySkin })}
                    >
                      &#127912; {item.ApplySkin ? 'Remove Skin match' : 'Apply Skin'}
                    </button>
                  </div>
                  <p className="kd-note">
                    {skinMatched
                      ? "Matched - the Skin's Info* fields (InfoTitleFontName/FgColor/BgColor, InfoContFontName/FgColor/BgColor, InfoBorderStyle, InfoContBorderColor) are what the till actually draws."
                      : skin
                        ? "Not matched - this panel's own fields below are what the till draws."
                        : 'This template has no Skin assigned.'}
                  </p>
                </div>

                <div className="kd-toolbar-group">
                  <span className="kd-toolbar-group-label">Panel Borders</span>
                  <div className="kd-toolbar-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 3 }}>
                    {INFO_BORDER_STYLES.map((b) => (
                      <button
                        key={b.value}
                        type="button"
                        className={`kd-toggle-btn ${Number(item.BorderStyle) === b.value ? 'active' : ''}`}
                        onClick={() => onPatch({ BorderStyle: b.value })}
                      >{b.label}</button>
                    ))}
                  </div>
                  <p className="kd-note">BorderStyle = {String(item.BorderStyle ?? '—')} (enum 0-2, member order assumed)</p>
                </div>

                <div className="kd-toolbar-group" style={{ minWidth: 300 }}>
                  <span className="kd-toolbar-group-label">Title Style</span>
                  <div className="kd-toolbar-row" style={{ gap: 6, alignItems: 'center' }}>
                    <span style={{ fontSize: 12 }}>Font</span>
                    <input
                      list="info-font-list"
                      value={item.TitleFontName || ''}
                      onChange={(e) => onPatch({ TitleFontName: e.target.value })}
                      style={{ maxWidth: 150 }}
                    />
                    <span style={{ fontSize: 12 }}>Size</span>
                    <input
                      type="number" min={1} max={99} step={0.5}
                      value={item.TitleFontSize ?? ''}
                      onChange={(e) => onPatch({ TitleFontSize: e.target.value === '' ? null : Number(e.target.value) })}
                      style={{ maxWidth: 70 }}
                    />
                  </div>
                  <div className="kd-toolbar-row" style={{ gap: 4, alignItems: 'center' }}>
                    {[['bold', 'B'], ['italic', 'I'], ['underline', 'U']].map(([flag, glyph]) => (
                      <button
                        key={flag}
                        type="button"
                        className={`kd-toggle-btn ${titleFlags[flag] ? 'active' : ''}`}
                        onClick={() => onPatch({ TitleFontAttributes: attrFromFontFlags({ ...titleFlags, [flag]: !titleFlags[flag] }) })}
                        style={{ fontWeight: flag === 'bold' ? 700 : 400, fontStyle: flag === 'italic' ? 'italic' : 'normal', textDecoration: flag === 'underline' ? 'underline' : 'none', minWidth: 30 }}
                      >{glyph}</button>
                    ))}
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 26px)', gridTemplateRows: 'repeat(3, 22px)', marginLeft: 8 }}>
                      {TITLE_POSITION_BUTTONS.map((p) => (
                        <button
                          key={p.value}
                          type="button"
                          title={p.title}
                          onClick={() => onPatch({ TitlePosition: p.value })}
                          className={`kd-toggle-btn ${Number(item.TitlePosition) === p.value ? 'active' : ''}`}
                          style={{ gridColumn: p.col, gridRow: p.row, padding: 0, color: p.value === 4 ? 'var(--err)' : undefined }}
                        >{p.glyph}</button>
                      ))}
                    </div>
                  </div>
                  <p className="kd-note">TitlePosition = {String(item.TitlePosition ?? '—')} (raw; numbering unconfirmed)</p>
                </div>

                <div className="kd-toolbar-group" style={{ minWidth: 260 }}>
                  <span className="kd-toolbar-group-label">Body Style</span>
                  <div className="kd-toolbar-row" style={{ gap: 6, alignItems: 'center' }}>
                    <span style={{ fontSize: 12 }}>Font</span>
                    <input
                      list="info-font-list"
                      value={item.FontName || ''}
                      onChange={(e) => onPatch({ FontName: e.target.value })}
                      style={{ maxWidth: 150 }}
                    />
                    <span style={{ fontSize: 12 }}>Size</span>
                    <input
                      type="number" min={1} max={99} step={0.5}
                      value={item.FontSize ?? ''}
                      onChange={(e) => onPatch({ FontSize: e.target.value === '' ? null : Number(e.target.value) })}
                      style={{ maxWidth: 70 }}
                    />
                  </div>
                  <div className="kd-toolbar-row" style={{ gap: 4 }}>
                    {[['bold', 'B'], ['italic', 'I'], ['underline', 'U']].map(([flag, glyph]) => (
                      <button
                        key={flag}
                        type="button"
                        className={`kd-toggle-btn ${bodyFlags[flag] ? 'active' : ''}`}
                        onClick={() => onPatch({ FontAttributes: attrFromFontFlags({ ...bodyFlags, [flag]: !bodyFlags[flag] }) })}
                        style={{ fontWeight: flag === 'bold' ? 700 : 400, fontStyle: flag === 'italic' ? 'italic' : 'normal', textDecoration: flag === 'underline' ? 'underline' : 'none', minWidth: 30 }}
                      >{glyph}</button>
                    ))}
                  </div>
                </div>
              </div>
              <datalist id="info-font-list">
                {COMMON_FONTS.map((f) => <option key={f} value={f} />)}
              </datalist>

              <div className="kd-grid-2" style={{ marginTop: 12, display: 'grid', gridTemplateColumns: '1fr 1.4fr 1fr', gap: 12, alignItems: 'start' }}>
                <div className="kd-section">
                  <h4 style={{ margin: '0 0 8px' }}>Info Panel Title</h4>
                  <ColorGroupBox label="Foreground Color" value={item.TitleFgColor} disabled={skinMatched} onChange={(v) => onPatch({ TitleFgColor: v })} />
                  <ColorGroupBox label="Background Color" value={item.TitleBgColor} disabled={skinMatched} onChange={(v) => onPatch({ TitleBgColor: v })} />
                  <div className="kd-toolbar-group">
                    <span className="kd-toolbar-group-label">Title Text</span>
                    <input
                      type="text" maxLength={40}
                      value={item.TitleText || ''}
                      onChange={(e) => onPatch({ TitleText: e.target.value })}
                    />
                  </div>
                </div>

                <div className="kd-section">
                  <h4 style={{ margin: '0 0 8px' }}>Info Panel Functionality</h4>
                  <div className="kd-toolbar-row" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 12, minWidth: 62 }}>Function</span>
                    <select
                      value={catalogEntry ? catalogEntry.name : ''}
                      onChange={(e) => {
                        const entry = INFO_FUNCTION_CATALOG.find((f) => f.name === e.target.value);
                        if (entry?.number != null) onPatch({ FunctionNum: entry.number });
                      }}
                      style={{ flex: 1, minWidth: 220 }}
                    >
                      <option value="">
                        {item.FunctionNum == null ? '— not set —' : `Stored code #${item.FunctionNum} — name unknown to this app`}
                      </option>
                      {categories.map((cat) => (
                        <optgroup key={cat} label={cat}>
                          {INFO_FUNCTION_CATALOG.filter((f) => f.category === cat).map((f) => (
                            <option key={f.name} value={f.name} disabled={f.number == null}>
                              {f.name}{f.number == null ? ' (code unknown)' : ` (#${f.number})`}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  </div>
                  <div className="kd-toolbar-row" style={{ gap: 6, alignItems: 'center', marginTop: 6 }}>
                    <span style={{ fontSize: 12, minWidth: 62 }}>FunctionNum</span>
                    <input
                      type="number" min={0} max={99999}
                      value={item.FunctionNum ?? ''}
                      onChange={(e) => onPatch({ FunctionNum: e.target.value === '' ? null : Number(e.target.value) })}
                      style={{ maxWidth: 110 }}
                    />
                    <span style={{ fontSize: 12, minWidth: 62 }}>Parameter</span>
                    <input
                      type="number" min={0} max={999999999}
                      value={item.DataId ?? ''}
                      onChange={(e) => onPatch({ DataId: e.target.value === '' ? null : Number(e.target.value) })}
                      style={{ maxWidth: 130 }}
                      title="DataId — the real window's Parameter combo, whose contents depend on the chosen function (an Info text, a File distribution set, a Currency, a Custom attribute…)"
                    />
                  </div>
                  <p className="kd-note">
                    The names above come from the user manual&apos;s own info-panel chapter, but the manual
                    publishes NO numeric codes for them (there is a &quot;Function Keys in numeric order&quot;
                    chapter for buttons, and no equivalent for info panels), and tcPOS&apos;s database has no
                    lookup table for them either. So the dropdown can only select a function whose code is
                    already known to this app — none are yet — and FunctionNum above is the authoritative
                    field. Tell me the codes for the ones you use and both the dropdown and the
                    function-specific preview below start working.
                  </p>

                  <div className="kd-toolbar-group" style={{ marginTop: 10 }}>
                    <span className="kd-toolbar-group-label">Preview</span>
                    <div style={{ padding: 14, background: '#f4f6f8', border: '1px solid var(--border)', borderRadius: 4, minHeight: 120, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <div
                        style={{
                          minWidth: 180, maxWidth: 260,
                          border: bordered ? `1px solid ${oleColorToCss(item.BorderColor)}` : 'none',
                          borderRadius: radius, overflow: 'hidden',
                          display: 'flex', flexDirection: titleAbove ? 'column' : 'column',
                        }}
                      >
                        {showTitleBar && (
                          <div
                            style={{
                              padding: '4px 8px',
                              background: colorInputValue(item.TitleBgColor, '#ffffff'),
                              color: colorInputValue(item.TitleFgColor, '#000000'),
                              fontFamily: `${item.TitleFontName || 'Arial'}, Arial, sans-serif`,
                              fontSize: Math.max(9, Number(item.TitleFontSize) || 10) + 2,
                              fontWeight: titleFlags.bold ? 700 : 400,
                              fontStyle: titleFlags.italic ? 'italic' : 'normal',
                              textDecoration: titleFlags.underline ? 'underline' : 'none',
                            }}
                          >{item.TitleText}</div>
                        )}
                        <div
                          style={{
                            padding: '8px 10px', minHeight: 44,
                            background: colorInputValue(item.BgColor, '#ffffff'),
                            color: colorInputValue(item.FgColor, '#000000'),
                            fontFamily: `${item.FontName || 'Arial'}, Arial, sans-serif`,
                            fontSize: Math.max(9, Number(item.FontSize) || 10) + 2,
                            fontWeight: bodyFlags.bold ? 700 : 400,
                            fontStyle: bodyFlags.italic ? 'italic' : 'normal',
                            textDecoration: bodyFlags.underline ? 'underline' : 'none',
                            whiteSpace: 'pre-wrap',
                          }}
                        >
                          {previewBody || <span style={{ opacity: 0.45 }}>(no body text; this function&apos;s sample content is unknown to this app)</span>}
                        </div>
                      </div>
                    </div>
                    <p className="kd-note">
                      tcPOS&apos;s own preview substitutes the function&apos;s sample content when there is no
                      fixed body text - &quot;123ABC Sample Customer Name&quot;, &quot;123 Sample Shop&quot;,
                      &quot;123 Sample Till&quot;, &quot;123 Sample Operator&quot;, &quot;1,234.50&quot;. Those
                      strings are already stored against the matching catalog entries here; they can only be
                      shown once the function&apos;s numeric code is known.
                    </p>
                  </div>
                </div>

                <div className="kd-section">
                  <h4 style={{ margin: '0 0 8px' }}>Info Panel Body</h4>
                  <ColorGroupBox label="Border Color" value={item.BorderColor} disabled={skinMatched} onChange={(v) => onPatch({ BorderColor: v })} />
                  <ColorGroupBox label="Foreground Color" value={item.FgColor} disabled={skinMatched} onChange={(v) => onPatch({ FgColor: v })} />
                  <ColorGroupBox label="Background color" value={item.BgColor} disabled={skinMatched} onChange={(v) => onPatch({ BgColor: v })} />
                  <div className="kd-toolbar-group">
                    <span className="kd-toolbar-group-label">Body Text</span>
                    <textarea
                      maxLength={255}
                      rows={6}
                      value={item.Text || ''}
                      onChange={(e) => onPatch({ Text: e.target.value })}
                      style={{ width: '100%', resize: 'vertical' }}
                    />
                  </div>
                </div>
              </div>
            </>
          )}

          {tab === 'image' && (
            <div className="kd-toolbar">
              <div className="kd-toolbar-group">
                <span className="kd-toolbar-group-label">Available images</span>
                <div className="kd-toolbar-row">
                  <button
                    type="button"
                    className="kd-toggle-btn"
                    onClick={() => onPatch({ BitmapId: null, BitmapPosition: null })}
                    disabled={!hasBitmap}
                    title="Remove this panel's image"
                  >&#128683; Clear Image</button>
                </div>
                <div style={{ display: 'flex', gap: 5, overflowX: 'auto', maxWidth: 460, padding: '4px 0' }}>
                  {allBitmapsStatus === 'loading' && <span className="kd-note" style={{ margin: 0 }}>Loading images…</span>}
                  {allBitmapsStatus === 'error' && <span className="kd-note" style={{ margin: 0, color: 'var(--err)' }}>Couldn&apos;t load the image library.</span>}
                  {Array.isArray(allBitmaps) && allBitmaps.length === 0 && <span className="kd-note" style={{ margin: 0 }}>No images in this system yet.</span>}
                  {Array.isArray(allBitmaps) && allBitmaps.map((b) => (
                    <button
                      key={b.Id}
                      type="button"
                      onClick={() => onPatch({ BitmapId: b.Id })}
                      title={b.Description || `Bitmap #${b.Id}`}
                      style={{
                        width: 48, height: 48, flex: '0 0 auto', padding: 0, position: 'relative',
                        border: item.BitmapId === b.Id ? '2px solid var(--accent)' : '1px solid var(--border)',
                        borderRadius: 4, overflow: 'hidden', background: '#fff', cursor: 'pointer',
                      }}
                    >
                      <KeyIcon base64={b.BitmapFile} sizemode={0} transparency={1} />
                    </button>
                  ))}
                </div>
              </div>
              <div className="kd-toolbar-group">
                <span className="kd-toolbar-group-label">Image Alignment</span>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 30px)', gridTemplateRows: 'repeat(3, 26px)' }}>
                  {POSITION_BUTTONS.map((p) => (
                    <button
                      key={p.value}
                      type="button"
                      title={p.title}
                      disabled={!hasBitmap}
                      onClick={() => onPatch({ BitmapPosition: p.value })}
                      className={`kd-toggle-btn ${Number(item.BitmapPosition) === p.value ? 'active' : ''}`}
                      style={{ gridColumn: p.col, gridRow: p.row, padding: 0 }}
                    >{p.glyph}</button>
                  ))}
                </div>
                <p className="kd-note">
                  Same 5-way mapping as a button&apos;s image (0=Top, 1=Left, 2=Bottom, 3=Right, 4=Center),
                  confirmed on a real till 2026-09-10. Raw BitmapPosition = {String(item.BitmapPosition ?? '—')}.
                  This entity has no Fit/Stretch/Crop or Opacity field of its own, unlike a button.
                </p>
              </div>
              {hasBitmap && (
                <div className="kd-toolbar-group">
                  <span className="kd-toolbar-group-label">Current image</span>
                  <div style={{ width: 96, height: 96, border: '1px solid var(--border)', borderRadius: 4, overflow: 'hidden', background: '#fff', position: 'relative' }}>
                    {iconEntry?.status === 'ready'
                      ? <KeyIcon base64={iconEntry.base64} sizemode={0} transparency={1} />
                      : <span className="kd-note" style={{ margin: 6, display: 'block' }}>{iconEntry?.status === 'error' ? `Bitmap #${item.BitmapId} could not be decoded` : 'Loading…'}</span>}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="btn-row" style={{ marginTop: 14 }}>
            <button className="btn" onClick={onClose}>Done</button>
            <span className="hint" style={{ margin: 0 }}>
              Changes apply immediately to this session — use the designer&apos;s own &quot;Save&quot; button to
              write them to tcPOS.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
