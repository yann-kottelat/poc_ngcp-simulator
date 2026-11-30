import { useEffect, useState } from 'react';
import { updateKumoEntity } from '../api.js';

// Admin › Outlets › Outlets › "Address" tab — per two screenshots of the real
// Admin screen: Street / Invoicing shop owner (top row), C/O, ZIP / City,
// Country / State/Province, Phone / Fax, E-mail, Latitude / Longitude, a
// large "Other info" text box, and an "Area Zones" grid at the bottom.
//
// Cross-checked every field against the 94-field `Shops` entity
// (kumo_api_reference_full_v2.md + raw KUMO swagger.json schema properties,
// both checked directly) AND against the manual's own text (grepped
// /tmp/tcpos_manual.txt for "Latitude", "Longitude", "Area zone",
// "Invoicing" — zero hits; this manual edition doesn't document this tab
// at all, and the raw swagger has no `AreaZone`-anything entity and no
// "Invoicing" path anywhere in its ~5200 schemas). This looks like a
// newer-than-this-manual real Admin feature that our Kumo snapshot doesn't
// expose (same situation as "Auto-refresh table screen on slave devices" on
// the P2P Parameters tab, just several fields at once here instead of one).
//
// So, field by field:
//  - Street → `Shops.Address` (real, max:100) — already also editable on
//    "Main definitions" (this app shows it in both places, same live field).
//  - ZIP → `Shops.ZipCode` (real, max:10) — same story.
//  - City → `Shops.City` (real, max:40) — same story.
//  - Country → `Shops.Country` (real, free-text, max:40) — same story
//    ("Country ISO code" already has its own home on Main definitions and
//    isn't duplicated here since the real screenshot only shows one
//    "Country" box).
//  - Phone → `Shops.PhoneNumber` (real, max:32) — same story.
//  - Fax → `Shops.FaxNumber` (real, max:32) — NOT surfaced anywhere else in
//    this app yet, genuinely new here.
//  - Other info → `Shops.Notes1` + `Shops.Notes2` (both real, max:40 each,
//    confirmed unused anywhere else in this app for the Shops entity) —
//    stacked on top of each other as two lines, same convention as
//    SubsidiesManagerPage.jsx's Notes1/Notes2 "notes" grouping, to
//    approximate the real screen's single larger "Other info" box using two
//    genuinely real fields instead of one fabricated big one.
//  - C/O, State/Province, E-mail, Latitude, Longitude, Invoicing shop owner,
//    Area Zones → **no corresponding field or entity exists anywhere in
//    Kumo** for any of these (checked the reference doc, the raw swagger
//    schema properties for `Shops`, and the raw swagger `paths` for any
//    Area-Zone-like entity — none found), and the manual doesn't document
//    them either. Rendered disabled/flagged for visual parity only, per
//    this app's standing rule for screenshot controls with zero backing.
const SHOPS_PATH = '/api/erp/1.0/Shops';

export default function ShopAddressTab({ proxyCall, shopId }) {
  const [loaded, setLoaded] = useState(false);

  const [street, setStreet] = useState('');
  const [zipCode, setZipCode] = useState('');
  const [city, setCity] = useState('');
  const [country, setCountry] = useState('');
  const [phone, setPhone] = useState('');
  const [fax, setFax] = useState('');
  const [notes1, setNotes1] = useState('');
  const [notes2, setNotes2] = useState('');

  const [status, setStatus] = useState({ text: '', cls: '' });

  async function loadShop() {
    const result = await proxyCall('GET', `${SHOPS_PATH}/${shopId}`);
    if (!result.ok) return;
    const s = result.data;
    setStreet(s.Address ?? '');
    setZipCode(s.ZipCode ?? '');
    setCity(s.City ?? '');
    setCountry(s.Country ?? '');
    setPhone(s.PhoneNumber ?? '');
    setFax(s.FaxNumber ?? '');
    setNotes1(s.Notes1 ?? '');
    setNotes2(s.Notes2 ?? '');
  }

  useEffect(() => {
    if (shopId == null) return;
    loadShop().then(() => setLoaded(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId]);

  if (shopId == null) {
    return (
      <p className="desc" style={{ marginTop: 4 }}>
        Save this shop first (see "Main definitions") — then reopen it here to configure the address.
      </p>
    );
  }

  if (!loaded) return <p className="desc" style={{ marginTop: 4 }}>Loading…</p>;

  async function handleSave() {
    setStatus({ text: 'Saving…', cls: '' });
    const body = {
      Address: street || null,
      ZipCode: zipCode || null,
      City: city || null,
      Country: country || null,
      PhoneNumber: phone || null,
      FaxNumber: fax || null,
      Notes1: notes1 || null,
      Notes2: notes2 || null,
    };
    const result = await updateKumoEntity(proxyCall, SHOPS_PATH, shopId, body);
    if (result.ok) {
      setStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  return (
    <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 0 }}>
      <p className="hint" style={{ marginTop: 0 }}>
        Confirmed against two real Admin screenshots ("Address" tab). Street/ZIP/City/Country/Phone are the
        same live <code>Shops</code> fields already editable on "Main definitions"; Fax and Other info are new
        here. C/O, State/Province, E-mail, Latitude, Longitude, Invoicing shop owner and Area Zones have no
        corresponding field anywhere in Kumo (checked directly against the API reference and the raw swagger
        schema) and aren't in the manual either — shown disabled for visual parity only.
      </p>

      <div className="row">
        <div style={{ flex: 2 }}>
          <label className="opt">Street</label>
          <input type="text" maxLength={100} value={street} onChange={(e) => setStreet(e.target.value)} />
        </div>
        <div>
          <label className="opt">Invoicing shop owner</label>
          <select disabled value="">
            <option value="">None</option>
          </select>
        </div>
      </div>

      <div className="row">
        <div>
          <label className="opt" style={{ opacity: 0.6 }}>C/O</label>
          <input type="text" disabled placeholder="Not exposed by Kumo" style={{ opacity: 0.6 }} />
        </div>
      </div>

      <div className="row">
        <div>
          <label className="opt">ZIP</label>
          <input type="text" maxLength={10} value={zipCode} onChange={(e) => setZipCode(e.target.value)} />
        </div>
        <div style={{ flex: 2 }}>
          <label className="opt">City</label>
          <input type="text" maxLength={40} value={city} onChange={(e) => setCity(e.target.value)} />
        </div>
      </div>

      <div className="row">
        <div>
          <label className="opt">Country</label>
          <input type="text" maxLength={40} value={country} onChange={(e) => setCountry(e.target.value)} />
        </div>
        <div>
          <label className="opt" style={{ opacity: 0.6 }}>State/Province</label>
          <input type="text" disabled placeholder="Not exposed by Kumo" style={{ opacity: 0.6 }} />
        </div>
      </div>

      <div className="row">
        <div>
          <label className="opt">Phone</label>
          <input type="text" maxLength={32} value={phone} onChange={(e) => setPhone(e.target.value)} />
        </div>
        <div>
          <label className="opt">Fax</label>
          <input type="text" maxLength={32} value={fax} onChange={(e) => setFax(e.target.value)} />
        </div>
      </div>

      <div className="row">
        <div>
          <label className="opt" style={{ opacity: 0.6 }}>E-mail</label>
          <input type="text" disabled placeholder="Not exposed by Kumo" style={{ opacity: 0.6 }} />
        </div>
      </div>

      <div className="row">
        <div>
          <label className="opt" style={{ opacity: 0.6 }}>Latitude</label>
          <input type="text" disabled placeholder="Not exposed by Kumo" style={{ opacity: 0.6 }} />
        </div>
        <div>
          <label className="opt" style={{ opacity: 0.6 }}>Longitude</label>
          <input type="text" disabled placeholder="Not exposed by Kumo" style={{ opacity: 0.6 }} />
        </div>
      </div>

      <div style={{ marginTop: 8 }}>
        <label className="opt">Other info</label>
        <input type="text" maxLength={40} value={notes1} onChange={(e) => setNotes1(e.target.value)} style={{ marginBottom: 4 }} />
        <input type="text" maxLength={40} value={notes2} onChange={(e) => setNotes2(e.target.value)} />
      </div>

      <div className="location-group" style={{ marginTop: 14, opacity: 0.6 }}>
        <div className="location-group-header">Area Zones</div>
        <table className="summary-table">
          <thead>
            <tr><th>Area zone</th></tr>
          </thead>
          <tbody>
            <tr><td><span className="desc">No entity backs this grid in Kumo — shown for visual parity only.</span></td></tr>
          </tbody>
        </table>
      </div>

      <div className="btn-row" style={{ marginTop: 14 }}>
        <button className="btn" onClick={handleSave}>Save</button>
        <span className={`status-line ${status.cls}`}>{status.text}</span>
      </div>
    </div>
  );
}
