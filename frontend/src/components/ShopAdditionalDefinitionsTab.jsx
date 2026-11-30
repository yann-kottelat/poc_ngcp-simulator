import { useEffect, useState } from 'react';
import { updateKumoEntity } from '../api.js';

// Admin › Outlets › Outlets › "Additional definitions" tab — per a
// screenshot of the real Admin screen: Company / TVA number / Address /
// City / ZIP code / Country / Country ISO Code / IBAN / Phone Number /
// Fax Number, all plain text boxes.
//
// Confirmed via the manual's own "Admin - Outlets - Additional definitions"
// section (manual page ~782-784): "This form is used to manage additional
// data that have to be printed on the bill according to the French fiscal
// rules... Only for Country France, the definition of these fields is
// mandatory." Every field documented there in this exact order, each
// described as "Optional... printed in the ticket header."
//
// **Important correction to how this app had these fields organized
// before this tab existed**: `CompanyName`/`TvaNumber`/`Iban`/`Address`/
// `City`/`ZipCode`/`Country`/`CountryIsoCode`/`PhoneNumber` were already
// rendered under "Main definitions" in `ShopsManagerPage.jsx`/
// `HierarchyPage.jsx` (added in an earlier session as a generic "optional
// fiscal/contact identity" bundle, without a screenshot confirming their
// real tab placement) — the manual now confirms their ACTUAL home in the
// real Admin is this dedicated "Additional definitions" tab, not "Main
// definitions". `FaxNumber` is genuinely new here (not surfaced on Main
// definitions before, though it is already editable on the "Address" tab
// added earlier this session). Rather than removing the fields from Main
// definitions (which could break a workflow the user already relies on),
// this tab is simply added as its own dedicated editor over the SAME live
// `Shops` fields — some duplication across tabs is unavoidable given how
// this session's earlier placement guess differs from the real screen, but
// every field here is still the identical live value wherever else it's
// shown.
//
// Same "save the shop first" gate + `updateKumoEntity(proxyCall,
// SHOPS_PATH, shopId, {...})` GET-merge-PUT pattern as every other focused
// Shops-field editor in this app.
const SHOPS_PATH = '/api/erp/1.0/Shops';

export default function ShopAdditionalDefinitionsTab({ proxyCall, shopId }) {
  const [loaded, setLoaded] = useState(false);

  const [companyName, setCompanyName] = useState('');
  const [tvaNumber, setTvaNumber] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [zipCode, setZipCode] = useState('');
  const [country, setCountry] = useState('');
  const [countryIsoCode, setCountryIsoCode] = useState('');
  const [iban, setIban] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [faxNumber, setFaxNumber] = useState('');

  const [status, setStatus] = useState({ text: '', cls: '' });

  async function loadShop() {
    const result = await proxyCall('GET', `${SHOPS_PATH}/${shopId}`);
    if (!result.ok) return;
    const s = result.data;
    setCompanyName(s.CompanyName ?? '');
    setTvaNumber(s.TvaNumber ?? '');
    setAddress(s.Address ?? '');
    setCity(s.City ?? '');
    setZipCode(s.ZipCode ?? '');
    setCountry(s.Country ?? '');
    setCountryIsoCode(s.CountryIsoCode ?? '');
    setIban(s.Iban ?? '');
    setPhoneNumber(s.PhoneNumber ?? '');
    setFaxNumber(s.FaxNumber ?? '');
  }

  useEffect(() => {
    if (shopId == null) return;
    loadShop().then(() => setLoaded(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId]);

  if (shopId == null) {
    return (
      <p className="desc" style={{ marginTop: 4 }}>
        Save this shop first (see "Main definitions") — then reopen it here to configure additional
        definitions.
      </p>
    );
  }

  if (!loaded) return <p className="desc" style={{ marginTop: 4 }}>Loading…</p>;

  async function handleSave() {
    setStatus({ text: 'Saving…', cls: '' });
    const body = {
      CompanyName: companyName || null,
      TvaNumber: tvaNumber || null,
      Address: address || null,
      City: city || null,
      ZipCode: zipCode || null,
      Country: country || null,
      CountryIsoCode: (countryIsoCode || '').toUpperCase() || null,
      Iban: iban || null,
      PhoneNumber: phoneNumber || null,
      FaxNumber: faxNumber || null,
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
        Confirmed against a real Admin screenshot ("Additional definitions" tab) and against the manual's
        own "Admin - Outlets - Additional definitions" section — data printed on the bill/ticket header,
        mandatory only for Country France. These are the same live <code>Shops</code> fields also shown on
        "Main definitions" and (partially) "Address".
      </p>

      <div style={{ maxWidth: 420, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div><label className="opt">Company</label><input type="text" maxLength={100} value={companyName} onChange={(e) => setCompanyName(e.target.value)} /></div>
        <div><label className="opt">TVA number</label><input type="text" maxLength={20} value={tvaNumber} onChange={(e) => setTvaNumber(e.target.value)} /></div>
        <div><label className="opt">Address</label><input type="text" maxLength={100} value={address} onChange={(e) => setAddress(e.target.value)} /></div>
        <div><label className="opt">City</label><input type="text" maxLength={40} value={city} onChange={(e) => setCity(e.target.value)} /></div>
        <div><label className="opt">ZIP code</label><input type="text" maxLength={10} value={zipCode} onChange={(e) => setZipCode(e.target.value)} /></div>
        <div><label className="opt">Country</label><input type="text" maxLength={40} value={country} onChange={(e) => setCountry(e.target.value)} /></div>
        <div><label className="opt">Country ISO Code</label><input type="text" maxLength={2} value={countryIsoCode} onChange={(e) => setCountryIsoCode(e.target.value.toUpperCase())} /></div>
        <div><label className="opt">IBAN</label><input type="text" maxLength={34} value={iban} onChange={(e) => setIban(e.target.value)} /></div>
        <div><label className="opt">Phone Number</label><input type="text" maxLength={32} value={phoneNumber} onChange={(e) => setPhoneNumber(e.target.value)} /></div>
        <div><label className="opt">Fax Number</label><input type="text" maxLength={32} value={faxNumber} onChange={(e) => setFaxNumber(e.target.value)} /></div>
      </div>

      <div className="btn-row" style={{ marginTop: 14 }}>
        <button className="btn" onClick={handleSave}>Save</button>
        <span className={`status-line ${status.cls}`}>{status.text}</span>
      </div>
    </div>
  );
}
