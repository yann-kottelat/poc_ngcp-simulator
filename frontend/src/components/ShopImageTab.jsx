import { useEffect, useState } from 'react';
import { fetchKumoEntities, createKumoEntity, updateKumoEntity, deleteKumoEntity } from '../api.js';

// Admin › Outlets › Outlets › "Image" tab — per a screenshot of the real
// Admin screen: a single "Default Image" box, empty ("No image data") for
// a shop with no image set yet.
//
// Confirmed real Kumo entity **`ShopImages`**: `{ Id, ConcurrencyCode,
// ShopId (FK→Shops), ImageNumber (int32, max:99 min:0), FileCrc (int32),
// BitmapFile (byte) }` (kumo_api_reference_full_v2.md). Confirmed full CRUD
// directly against the raw `KUMO swagger.json` `paths` (get/post on the
// collection route, get/delete/put/patch on `/{key}/{concurrencycode}`) —
// per this session's point 24 lesson, never trust the reference doc's
// `in:`/`out:` notation for this, always check the raw swagger paths.
// `BitmapFile` is typed `byte` (OpenAPI's base64-string convention) —
// treated here as a plain base64 string, rendered via a `data:` URI, no
// separate decode step needed.
//
// This is the FIRST image-upload/display feature anywhere in this app —
// no prior pattern to reuse. `ImageNumber` isn't documented anywhere as
// having a specific "default" value, but the real screen only shows one
// image slot ("Default Image"), so this tab manages the single row with
// the LOWEST `ImageNumber` for this Shop (creating a new one at
// `ImageNumber: 0` if none exists yet) rather than exposing the general
// multi-image capability the entity's own schema suggests — flagged as a
// scope simplification, not a confirmed 1:1 mapping of "Default" to a
// specific raw number.
const SHOP_IMAGES_PATH = '/api/erp/1.0/ShopImages';
const MAX_FILE_BYTES = 2 * 1024 * 1024; // 2MB, a reasonable sanity cap — not confirmed against any real limit

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export default function ShopImageTab({ proxyCall, shopId }) {
  const [loaded, setLoaded] = useState(false);
  const [imageRow, setImageRow] = useState(null);
  const [status, setStatus] = useState({ text: '', cls: '' });

  async function loadImage() {
    const result = await fetchKumoEntities(proxyCall, SHOP_IMAGES_PATH);
    if (result.ok && Array.isArray(result.data)) {
      const mine = result.data.filter((r) => r.ShopId === shopId).sort((a, b) => (a.ImageNumber ?? 0) - (b.ImageNumber ?? 0));
      setImageRow(mine[0] || null);
    }
  }

  useEffect(() => {
    if (shopId == null) return;
    loadImage().then(() => setLoaded(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId]);

  if (shopId == null) {
    return (
      <p className="desc" style={{ marginTop: 4 }}>
        Save this shop first (see "Main definitions") — then reopen it here to set the default image.
      </p>
    );
  }

  if (!loaded) return <p className="desc" style={{ marginTop: 4 }}>Loading…</p>;

  async function handleFileChange(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      setStatus({ text: `✘ File too large (max ${Math.round(MAX_FILE_BYTES / 1024 / 1024)}MB)`, cls: 'err' });
      return;
    }
    setStatus({ text: 'Uploading…', cls: '' });
    const base64 = await fileToBase64(file);
    let result;
    if (imageRow) {
      result = await updateKumoEntity(proxyCall, SHOP_IMAGES_PATH, imageRow.Id, { BitmapFile: base64 });
    } else {
      result = await createKumoEntity(proxyCall, SHOP_IMAGES_PATH, { ShopId: shopId, ImageNumber: 0, FileCrc: 0, BitmapFile: base64 });
    }
    if (result.ok) {
      await loadImage();
      setStatus({ text: '✔ Saved', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  async function handleRemove() {
    if (!imageRow) return;
    setStatus({ text: 'Removing…', cls: '' });
    const result = await deleteKumoEntity(proxyCall, SHOP_IMAGES_PATH, imageRow.Id);
    if (result.ok) {
      setImageRow(null);
      setStatus({ text: '✔ Removed', cls: 'ok' });
    } else {
      setStatus({ text: `✘ ${result.status}: ${JSON.stringify(result.data).slice(0, 200)}`, cls: 'err' });
    }
  }

  return (
    <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 0 }}>
      <p className="hint" style={{ marginTop: 0 }}>
        Confirmed against a real Admin screenshot ("Image" tab) and the real <code>ShopImages</code> entity
        (full CRUD confirmed directly against the raw swagger <code>paths</code>).
      </p>

      <div className="location-group">
        <div className="location-group-header">Default Image</div>
        {imageRow && imageRow.BitmapFile ? (
          <img
            src={`data:image/png;base64,${imageRow.BitmapFile}`}
            alt="Shop default"
            style={{ maxWidth: 300, maxHeight: 200, display: 'block', margin: '8px 0' }}
          />
        ) : (
          <p className="desc" style={{ margin: '8px 0' }}>No image data</p>
        )}
        <div className="btn-row">
          <label className="btn secondary tiny" style={{ cursor: 'pointer' }}>
            {imageRow ? 'Replace image' : 'Upload image'}
            <input type="file" accept="image/*" onChange={handleFileChange} style={{ display: 'none' }} />
          </label>
          {imageRow && <button className="btn muted tiny" onClick={handleRemove}>Remove</button>}
          <span className={`status-line ${status.cls}`}>{status.text}</span>
        </div>
      </div>
    </div>
  );
}
