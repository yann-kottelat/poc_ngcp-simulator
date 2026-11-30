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
//   TilltplLayerParameters — only used here for the one "Background colour" swatch (BackgroundColor1);
//                           every other field on it (selling-list/operator-display/print-buttons geometry)
//                           is out of scope.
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

// Confirmed against kumo_api_reference_full_v2.md: TilltplEnhancedKeys.FillMode is a genuine
// `enum (0,1,2,3)` — exactly 4 values. tcPOS's own "Key Designer" window shows a *seven*-name style
// row (Rounded/Flat/Image only/Solid/Linear/Aqua/Radial); the first three don't fit a 4-value enum
// and read instead as quick corner/bitmap presets (see CORNER_PRESETS below), while these four names
// line up exactly with FillMode 0-3 in the order tcPOS lists them.
const FILL_MODE_OPTIONS = [
  { value: 0, label: 'Solid' },
  { value: 1, label: 'Linear' },
  { value: 2, label: 'Aqua' },
  { value: 3, label: 'Radial' },
];

// Added 2026-09-09 for the Key Designer's new "Image" tab — see KeyIcon's own comment above for how
// these two guessed enum mappings were derived from the real window's own "Image" tab screenshot
// (Fit/Stretch/Crop size picker; a 5-way Image Alignment pad). Numbers are still unconfirmed guesses.
const SIZEMODE_OPTIONS = [
  { value: 0, label: 'Fit' },
  { value: 1, label: 'Stretch' },
  { value: 2, label: 'Crop' },
];
const POSITION_BUTTONS = [
  { value: 3, glyph: '▲', col: 2, row: 1, title: 'Top' },
  { value: 1, glyph: '◂', col: 1, row: 2, title: 'Left' },
  { value: 0, glyph: '●', col: 2, row: 2, title: 'Center' },
  { value: 2, glyph: '▸', col: 3, row: 2, title: 'Right' },
  { value: 4, glyph: '▼', col: 2, row: 3, title: 'Bottom' },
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
  if (a.fillMode === 1) style.background = `linear-gradient(180deg, ${lighten(bg, 0.35)}, ${bg})`;
  else if (a.fillMode === 2) style.background = `linear-gradient(180deg, ${lighten(bg, 0.55)} 0%, ${bg} 55%, ${bg} 100%)`;
  else if (a.fillMode === 3) style.background = `radial-gradient(circle at 35% 30%, ${lighten(bg, 0.45)}, ${bg} 75%)`;
  else style.background = bg;
  style.color = oleColorToCss(a.fgColor);
  const r = a.cornerRadius * scale;
  style.borderRadius = `${a.cornerTopleft ? r : 0}px ${a.cornerTopright ? r : 0}px ${a.cornerBottomright ? r : 0}px ${a.cornerBottomleft ? r : 0}px`;
  if (a.drawBorders) {
    const bw = Math.max(0.75, a.borderWidth * scale);
    const bc = oleColorToCss(a.borderColor);
    style.borderTop = a.topBorder ? `${bw}px solid ${bc}` : 'none';
    style.borderRight = a.rightBorder ? `${bw}px solid ${bc}` : 'none';
    style.borderBottom = a.bottomBorder ? `${bw}px solid ${bc}` : 'none';
    style.borderLeft = a.leftBorder ? `${bw}px solid ${bc}` : 'none';
  } else {
    style.border = 'none';
  }
  if (a.drawShadow) style.boxShadow = `${2 * scale}px ${3 * scale}px ${7 * scale}px rgba(0,0,0,0.45)`;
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
//    guessed order 0=centre, 1=left, 2=right, 3=top, 4=bottom (values beyond that, e.g. 5, fall back to
//    centre). Still unconfirmed which NUMBER is which direction, but 2026-09-10's real button screenshot
//    (see KeyBody's own comment below) confirmed what the layout for a non-centre alignment actually
//    LOOKS like: the icon in its own region hugging that edge, Key Text in a separate non-overlapping
//    strip — not one full-bleed image with text overlaid, which was this app's previous (wrong) approach.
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
// - Center (0, null/undefined, or no icon at all) — UNCHANGED from before this request, per explicit
//   instruction ("Center must render as it is rendering at the moment"): the icon (if any) fills the
//   ENTIRE button, Key Text is centred on top of it with a text-shadow for legibility against whatever's
//   underneath. This is the only mode where icon and text ever overlap.
// - Left/Right/Top/Bottom (1/2/3/4) — a real split layout: the button is divided into an ICON region and
//   a separate, non-overlapping TEXT region, stacked in a column (Top/Bottom) or row (Left/Right)
//   depending on which edge the icon hugs, matching the real screenshot. `TextArea` ("Text Space" on the
//   Image tab, 25-50, same default of 35 used there) is the percentage of the cross-axis given to the
//   TEXT region; the icon gets the rest. This is also the first place TextArea actually affects the
//   rendered layout (previously saved but completely unused — see the scope-boundaries note in project
//   memory). BitmapSizemode (Fit/Stretch/Crop) still governs how the icon fills ITS region, same as
//   always — only the region's own size/position is new here.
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
  if (!hasIcon || position == null || position === 0) {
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
  const column = position === 3 || position === 4; // Top/Bottom -> stacked vertically
  const textFirst = position === 4 || position === 2; // Bottom/Right -> text region comes first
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
    FillMode: 0, CornerTopleft: false, CornerTopright: false, CornerBottomleft: false, CornerBottomright: false,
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

  // Fetches (once, cached by Id) the actual image behind every button's BitmapId, across ALL loaded
  // layers of this template — not just the currently-viewed one — so flipping layers doesn't re-fetch
  // images already seen. Deliberately one GET per distinct Bitmap record (proxyCall('GET',
  // `${BITMAPS_PATH}/${id}`), the same single-record shape updateKumoEntity/deleteKumoEntity already
  // use elsewhere in this file) rather than fetchKumoEntities(BITMAPS_PATH), which pages through EVERY
  // Bitmap in the whole system (shared across every template/skin/printer that references one) — most
  // of which have nothing to do with this template's buttons.
  useEffect(() => {
    const neededIds = new Set();
    items.forEach((it) => { if (it.kind === 'key' && it.BitmapId != null) neededIds.add(it.BitmapId); });
    const toFetch = [...neededIds].filter((id) => !bitmapCache[id]);
    if (toFetch.length === 0) return;
    let cancelled = false;
    setBitmapCache((prev) => {
      const next = { ...prev };
      toFetch.forEach((id) => { next[id] = { status: 'loading' }; });
      return next;
    });
    toFetch.forEach((id) => {
      proxyCall('GET', `${BITMAPS_PATH}/${id}`).then((result) => {
        if (cancelled) return;
        setBitmapCache((prev) => ({
          ...prev,
          [id]: result.ok && result.data?.BitmapFile
            ? { status: 'ready', base64: result.data.BitmapFile }
            : { status: 'error' },
        }));
      });
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);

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
    function onUp() { dragRef.current = null; }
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
      : it.kind === 'info' ? (it.Text || it.TitleText || '(info)')
        : it.kind === 'graphic' ? '' : `ABC: ${(abcAreaOptions.find((a) => a.Id === it.AbcAreaId)?.Description) || `#${it.AbcAreaId}`}`;
    const iconEntry = it.kind === 'key' && it.BitmapId != null ? bitmapCache[it.BitmapId] : null;
    return (
      <div
        key={key}
        style={style}
        onMouseDown={(e) => handleItemMouseDown(e, key, 'move')}
        onDoubleClick={it.kind === 'key' ? (e) => { e.stopPropagation(); setEditingKey(key); } : undefined}
        title={
          itemErrors[key]
          || (iconEntry?.status === 'error' ? `Icon #${it.BitmapId} is assigned but couldn't be fetched/decoded` : '')
          || (it.kind === 'key' ? 'Double-click to open the Key Designer' : '')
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
          <input type="color" value={oleColorToCss(currentLayerParams?.BackgroundColor1)} onChange={(e) => setLayerBackground(e.target.value)} style={{ width: 44, padding: 2 }} />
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
        <button className="btn danger" onClick={deleteSelected} disabled={selection.size === 0}>Delete selected</button>
      </div>

      <p className="hint" style={{ marginTop: 0 }}>
        Click to select, shift/ctrl-click to multi-select. Drag a selected item to move the whole
        selection together; drag a corner handle to resize (single selection only) — same grouped-move
        behaviour the manual describes for the real "Configure keyboard" designer.
      </p>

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
          {visibleItems.map(renderItem)}
        </div>
      </div>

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
    if (item.BitmapPosition == null) patch.BitmapPosition = 0;
    onPatch(patch);
  }
  function setOpacityPercent(pct) {
    onPatch({ BitmapTransparency: Math.max(0, Math.min(100, Math.round(pct))) / 100 });
  }
  function applyCornerPreset(preset) {
    if (preset === 'rounded') onPatch({ CornerTopleft: true, CornerTopright: true, CornerBottomleft: true, CornerBottomright: true, CornerRadius: item.CornerRadius > 0 ? item.CornerRadius : 12 });
    else if (preset === 'flat') onPatch({ CornerTopleft: false, CornerTopright: false, CornerBottomleft: false, CornerBottomright: false, CornerRadius: 0 });
    // Added 2026-09-09 alongside the Image tab: strips the border/shadow chrome so an assigned bitmap
    // is the only thing visibly drawn — a reasonable reading of "Image only" now that this designer can
    // actually assign one, though the real window's exact effect for this preset isn't confirmed.
    else if (preset === 'image') onPatch({ DrawBorders: false, DrawShadow: false });
  }
  const allCorners = appearance.cornerTopleft && appearance.cornerTopright && appearance.cornerBottomleft && appearance.cornerBottomright;
  const noCorners = !appearance.cornerTopleft && !appearance.cornerTopright && !appearance.cornerBottomleft && !appearance.cornerBottomright;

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
                <button type="button" className={`kd-toggle-btn ${allCorners ? 'active' : ''}`} disabled={skinMatched} onClick={() => applyCornerPreset('rounded')}>Rounded</button>
                <button type="button" className={`kd-toggle-btn ${noCorners ? 'active' : ''}`} disabled={skinMatched} onClick={() => applyCornerPreset('flat')}>Flat</button>
                <button
                  type="button"
                  className="kd-toggle-btn"
                  disabled={skinMatched || !hasBitmap}
                  title={hasBitmap ? 'Hide border/shadow so the image is the only thing drawn' : 'Assign an image first, on the Image tab'}
                  onClick={() => applyCornerPreset('image')}
                >
                  Image only
                </button>
              </div>
              <div className="kd-toolbar-row">
                {FILL_MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className={`kd-toggle-btn ${appearance.fillMode === opt.value ? 'active' : ''}`}
                    disabled={skinMatched}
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
                    disabled={skinMatched}
                    title={field.replace('Corner', '')}
                    onClick={() => onPatch({ [field]: !item[field] })}
                  >
                    {glyph}
                  </button>
                ))}
              </div>
              <div className="kd-toolbar-row">
                <label className="checkbox-line" style={{ marginTop: 0 }}>
                  <input type="checkbox" checked={appearance.drawShadow} disabled={skinMatched} onChange={(e) => onPatch({ DrawShadow: e.target.checked })} /> Draw Shadow
                </label>
                <span style={{ fontSize: 11.5 }}>Radius</span>
                <input type="number" min={0} max={50} value={appearance.cornerRadius} disabled={skinMatched} onChange={(e) => onPatch({ CornerRadius: Math.max(0, Math.min(50, Number(e.target.value) || 0)) })} style={{ maxWidth: 56 }} />
              </div>
            </div>

            <div className="kd-toolbar-group">
              <span className="kd-toolbar-group-label">Borders</span>
              <label className="checkbox-line" style={{ marginTop: 0 }}>
                <input type="checkbox" checked={appearance.drawBorders} disabled={skinMatched} onChange={(e) => onPatch({ DrawBorders: e.target.checked })} /> Draw borders
              </label>
              <div className="kd-toolbar-row">
                {[['LeftBorder', 'leftBorder', 'L'], ['TopBorder', 'topBorder', 'T'], ['RightBorder', 'rightBorder', 'R'], ['BottomBorder', 'bottomBorder', 'B']].map(([field, appearanceField, letter]) => (
                  <label key={field} className="checkbox-line" style={{ marginTop: 0 }}>
                    <input type="checkbox" checked={appearance[appearanceField]} disabled={skinMatched || !appearance.drawBorders} onChange={(e) => onPatch({ [field]: e.target.checked })} /> {letter}
                  </label>
                ))}
                <input type="number" min={1} max={20} value={appearance.borderWidth} disabled={skinMatched} onChange={(e) => onPatch({ BorderWidth: Math.max(1, Number(e.target.value) || 1) })} style={{ maxWidth: 50 }} title="Border width" />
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
                  disabled={!hasBitmap || !item.BitmapPosition}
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
