// Shared helper for ShopOrderDeliveryDepositTab.jsx / ShopOrderAndDeliveryTab.jsx
// — both need the exact same thing: call WOND's `getShops` and find the one
// entry that corresponds to the Shop currently open in this app. Reused
// rather than duplicated across the two tabs (same "reuse across tabs that
// need the same underlying data" principle already applied to
// DrawerCountToleranceGrid, per this project's memory notes).
//
// Matched by `code` first — WOND's `getShops` response documents its own
// `code` field as "TCPOS Code associated to the store", i.e. the exact same
// business code as Kumo's `Shops.Code` (both ultimately read the same
// `Shops` SQL table per WOND's own doc: "the origin of the data returned by
// this method is the SHOPS table of the TCPOS central database"). Falls back
// to matching WOND's `id` against the Kumo Shop's own internal `Id` if no
// code match is found (same table, so the internal ids should line up too,
// but `code` is the more meaningful/stable match and is tried first) — this
// fallback is flagged as inferred, not independently confirmed, since no
// example in the protocol doc shows both ids side by side for the same shop.
export async function fetchWondShop(wondCall, { shopCode, shopId }) {
  if (typeof wondCall !== 'function') {
    return { configured: false, ok: false, shop: null, error: null };
  }
  const result = await wondCall('getShops', {});
  if (!result.ok) {
    // Distinguish "WOND isn't configured at all" (no baseUrl set — the
    // backend 400s with a specific message) from a genuine network/host
    // error, so the two tabs can word these differently.
    const notConfigured = result.status === 400 && /baseUrl/i.test(result.data?.error || result.error || '');
    return { configured: !notConfigured, ok: false, shop: null, error: result.data?.error || result.error || result.statusText || 'Unknown error' };
  }

  const envelope = result.data?.getShops;
  if (!envelope || envelope.result !== 'OK') {
    return { configured: true, ok: false, shop: null, error: envelope?.message || 'WOND did not return an "OK" getShops response — check wond-calls.log.' };
  }

  const shopList = Array.isArray(envelope.shopList) ? envelope.shopList : [];
  const byCode = shopCode != null ? shopList.find((s) => String(s.code) === String(shopCode)) : null;
  const byId = byCode ? null : (shopId != null ? shopList.find((s) => Number(s.id) === Number(shopId)) : null);
  const shop = byCode || byId || null;

  return { configured: true, ok: true, shop, error: null };
}
