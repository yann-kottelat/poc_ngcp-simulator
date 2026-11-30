import { useEffect, useState } from 'react';

// The per-product link editor shown inside an expanded row on the Products (Odoo) tab. Added
// 2026-09-15 per explicit instruction ("add a way to link my products in Medusa and others with Odoo"),
// with placement ("on the Products (Odoo) tab") and matching behaviour ("auto-suggest by barcode, then
// reference") both confirmed by a clarifying question first.
//
// Split out of OdooProductsManagerPage.jsx purely for size — the page was already doing field probing,
// category faceting and paging, and this adds two independent pickers plus suggestion handling.
//
// The two sides are INDEPENDENT on purpose. A product can be linked to a tcPOS Article only, a Medusa
// product only, or both, and each is saved separately. That mirrors the storage shape
// (ngcp_odoo_product_link's two nullable counterpart columns) and it matches reality: not everything in
// the ERP is rung up on a till, and not everything on a till is sold online.
//
// Nothing here writes to Odoo, tcPOS or Medusa — it only records the correspondence in this app's own
// ledger. Unlinking forgets the pairing; it never deletes a product anywhere.

function suggestionLabel(kind) {
  if (kind === 'barcode') return 'barcode match';
  if (kind === 'reference') return 'reference match';
  return kind;
}

export default function OdooProductLinkPanel({
  odooRow,
  link,
  suggestion,
  articles,
  articlesStatus,
  medusaProducts,
  medusaStatus,
  onSave,
  onUnlinkAll,
}) {
  const [articleId, setArticleId] = useState('');
  const [medusaKey, setMedusaKey] = useState(''); // "productId::variantId"
  const [status, setStatus] = useState({ text: '', cls: '' });
  const [busy, setBusy] = useState(false);

  // Re-seed the draft whenever the saved link changes (including the first render for this row, and
  // after a save elsewhere) so the pickers always open showing what is actually stored.
  useEffect(() => {
    setArticleId(link?.kumo_article_id != null ? String(link.kumo_article_id) : '');
    setMedusaKey(link?.medusa_product_id ? `${link.medusa_product_id}::${link.medusa_variant_id || ''}` : '');
    setStatus({ text: '', cls: '' });
  }, [link?.kumo_article_id, link?.medusa_product_id, link?.medusa_variant_id]);

  // Flattened "product — variant" options: the link stores a variant id alongside the product id
  // (matching ngcp_article_medusa_link's own shape), because a barcode/SKU lives on the VARIANT in
  // Medusa, not on the product. A single-variant product still gets its one variant recorded, so a
  // later consumer never has to guess which one was meant.
  const medusaOptions = [];
  (medusaProducts || []).forEach((p) => {
    const variants = Array.isArray(p.variants) && p.variants.length ? p.variants : [null];
    variants.forEach((v) => {
      medusaOptions.push({
        key: `${p.id}::${v?.id || ''}`,
        label: variants.length > 1 && v ? `${p.title} — ${v.title || v.sku || v.id}` : p.title,
        sku: v?.sku || '',
      });
    });
  });

  async function save(patch, successText) {
    setBusy(true);
    setStatus({ text: 'Saving…', cls: '' });
    const result = await onSave(patch);
    setBusy(false);
    if (result?.ok === false) {
      setStatus({ text: `✘ ${result.error || 'Could not save the link.'}`, cls: 'err' });
    } else {
      setStatus({ text: successText, cls: 'ok' });
    }
  }

  function applySuggestion() {
    const patch = {};
    if (suggestion?.article) patch.kumo_article_id = suggestion.article.Id;
    if (suggestion?.medusa) {
      patch.medusa_product_id = suggestion.medusa.productId;
      patch.medusa_variant_id = suggestion.medusa.variantId || null;
    }
    patch.match_source = suggestion?.kind || 'manual';
    save(patch, '✔ Suggested match linked.');
  }

  const hasAnyLink = !!(link && (link.kumo_article_id != null || link.medusa_product_id));

  return (
    <div style={{ marginBottom: 14, paddingBottom: 12, borderBottom: '1px solid rgba(0,0,0,0.12)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
        <strong style={{ fontSize: 13 }}>Links</strong>
        <span style={{ fontSize: 12, color: '#666' }}>
          Odoo <code>product.template</code> #{odooRow.id}
          {odooRow.barcode ? <> · barcode <code>{odooRow.barcode}</code></> : null}
          {odooRow.default_code ? <> · ref <code>{odooRow.default_code}</code></> : null}
        </span>
        {link?.match_source && (
          <span style={{ fontSize: 11, color: '#666', border: '1px solid rgba(0,0,0,0.15)', borderRadius: 3, padding: '1px 5px' }}>
            matched by {suggestionLabel(link.match_source)}
          </span>
        )}
      </div>

      {suggestion && !hasAnyLink && (
        <div className="status-line" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span>
            Suggested ({suggestionLabel(suggestion.kind)}):{' '}
            {suggestion.article ? <>tcPOS <strong>{suggestion.article.Code} — {suggestion.article.Description}</strong></> : null}
            {suggestion.article && suggestion.medusa ? ' · ' : null}
            {suggestion.medusa ? <>Medusa <strong>{suggestion.medusa.label}</strong></> : null}
          </span>
          <button className="btn secondary" onClick={applySuggestion} disabled={busy}>Link suggested</button>
        </div>
      )}

      <div className="conn-grid" style={{ alignItems: 'flex-end' }}>
        <div style={{ flex: '1 1 300px' }}>
          <label>tcPOS Article</label>
          <select
            value={articleId}
            onChange={(e) => setArticleId(e.target.value)}
            disabled={busy || !articles || articles.length === 0}
          >
            <option value="">
              {articles === null ? 'Loading Articles…' : articles.length === 0 ? 'No Articles available' : '— not linked —'}
            </option>
            {(articles || []).map((a) => (
              <option key={a.Id} value={a.Id}>{a.Code} — {a.Description}</option>
            ))}
          </select>
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <button
            className="btn secondary"
            disabled={busy || articleId === (link?.kumo_article_id != null ? String(link.kumo_article_id) : '')}
            onClick={() => save(
              { kumo_article_id: articleId ? Number(articleId) : null, match_source: 'manual' },
              articleId ? '✔ tcPOS Article linked.' : '✔ tcPOS Article unlinked.',
            )}
          >
            Save tcPOS
          </button>
        </div>
      </div>

      <div className="conn-grid" style={{ alignItems: 'flex-end' }}>
        <div style={{ flex: '1 1 300px' }}>
          <label>Medusa product / variant</label>
          <select
            value={medusaKey}
            onChange={(e) => setMedusaKey(e.target.value)}
            disabled={busy || !medusaProducts || medusaProducts.length === 0}
          >
            <option value="">
              {medusaProducts === null ? 'Loading Medusa products…' : medusaProducts.length === 0 ? 'No Medusa products available' : '— not linked —'}
            </option>
            {medusaOptions.map((o) => (
              <option key={o.key} value={o.key}>{o.label}{o.sku ? ` (${o.sku})` : ''}</option>
            ))}
          </select>
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <button
            className="btn secondary"
            disabled={busy || medusaKey === (link?.medusa_product_id ? `${link.medusa_product_id}::${link.medusa_variant_id || ''}` : '')}
            onClick={() => {
              const [productId, variantId] = medusaKey ? medusaKey.split('::') : ['', ''];
              save(
                {
                  medusa_product_id: productId || null,
                  medusa_variant_id: variantId || null,
                  match_source: 'manual',
                },
                productId ? '✔ Medusa product linked.' : '✔ Medusa product unlinked.',
              );
            }}
          >
            Save Medusa
          </button>
        </div>
        {hasAnyLink && (
          <div style={{ flex: '0 0 auto' }}>
            <button className="btn secondary" disabled={busy} onClick={onUnlinkAll}>Unlink both</button>
          </div>
        )}
      </div>

      {(articlesStatus?.text || medusaStatus?.text) && (
        <div className="status-line" style={{ fontSize: 12 }}>
          {articlesStatus?.text ? <div className={articlesStatus.cls}>{articlesStatus.text}</div> : null}
          {medusaStatus?.text ? <div className={medusaStatus.cls}>{medusaStatus.text}</div> : null}
        </div>
      )}
      {status.text && <div className={`status-line ${status.cls}`}>{status.text}</div>}
    </div>
  );
}
