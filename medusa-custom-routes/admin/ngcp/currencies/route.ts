import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { Modules, normalizeCurrencyCode } from "@medusajs/framework/utils";
import { ICurrencyModuleService, CurrencyDTO } from "@medusajs/framework/types";

/**
 * ADMIN/NGCP/CURRENCIES
 *
 * Medusa's Currency Module (@medusajs/currency, v2) is a real Postgres-backed module — the
 * `currency` table (code as primary key, symbol, symbol_native, name, decimal_digits, rounding) is
 * seeded on boot from Medusa's built-in list via `upsert`, but nothing else ever writes to it after
 * that. Medusa ships `GET /admin/currencies` and `GET /admin/currencies/:code` (read-only) but no
 * route to create or edit a currency — even though the underlying `CurrencyModuleService` is a full
 * `MedusaService({ Currency })` with generated `createCurrencies`/`updateCurrencies` methods. Those
 * two just aren't declared on the published `ICurrencyModuleService` interface (confirmed against
 * the installed `@medusajs/currency` 2.17.0 source — `currency-module-service.js` only overrides
 * retrieve/list/listAndCount for code normalization, everything else comes straight from the
 * `MedusaService` mixin), hence the local `WritableCurrencyModuleService` cast below.
 *
 * Once created here, the currency behaves exactly like a built-in one: it shows up in
 * `GET /admin/currencies`, in the Settings → Store → Currencies "Add" list in the dashboard, and can
 * be enabled for the store and used for pricing like any other currency — this is NOT a hack around
 * a hardcoded list (that was true in an older Medusa version; v2's Currency Module is DB-backed).
 *
 * POST body:
 *   - code            required, e.g. "chf" (case-insensitive, normalized to lowercase)
 *   - name             required, e.g. "Swiss Franc"
 *   - symbol           required, e.g. "CHF"
 *   - symbol_native    optional, defaults to `symbol`
 *   - decimal_digits   optional, defaults to 2
 *   - rounding         optional, defaults to 0
 *
 * Idempotent by code: if the currency already exists, its fields are updated instead of erroring on
 * a duplicate primary key (same pattern as the other ngcp/* routes in this folder).
 *
 * GET query params (all optional):
 *   - q             free-text match against code/name (same `q` filter listCurrencies supports)
 *   - code          comma-separated list of codes to filter by, e.g. "usd,eur,chf"
 *   - limit/offset  pagination (default limit 100)
 */

type CurrencyWriteInput = {
  code: string;
  name: string;
  symbol: string;
  symbol_native: string;
  decimal_digits?: number;
  rounding?: number;
};

type WritableCurrencyModuleService = ICurrencyModuleService & {
  createCurrencies(data: CurrencyWriteInput): Promise<CurrencyDTO>;
  updateCurrencies(
    data: Partial<CurrencyWriteInput> & { code: string }
  ): Promise<CurrencyDTO>;
};

type CreateCurrencyBody = {
  code?: string;
  name?: string;
  symbol?: string;
  symbol_native?: string;
  decimal_digits?: number;
  rounding?: number;
};

export async function POST(
  req: MedusaRequest<CreateCurrencyBody>,
  res: MedusaResponse
) {
  const body = (req.body ?? {}) as CreateCurrencyBody;
  const { name, symbol, symbol_native, decimal_digits, rounding } = body;

  if (!body.code || !name || !symbol) {
    return res.status(400).json({
      message: "code, name, and symbol are required",
    });
  }

  const code = normalizeCurrencyCode(body.code);

  const currencyModuleService = req.scope.resolve(
    Modules.CURRENCY
  ) as unknown as WritableCurrencyModuleService;

  const existing = await currencyModuleService.listCurrencies({ code: [code] });

  if (existing.length) {
    const updated = await currencyModuleService.updateCurrencies({
      code,
      name,
      symbol,
      symbol_native: symbol_native ?? symbol,
      ...(decimal_digits !== undefined ? { decimal_digits } : {}),
      ...(rounding !== undefined ? { rounding } : {}),
    });

    return res.status(200).json({ currency: updated, created: false });
  }

  const created = await currencyModuleService.createCurrencies({
    code,
    name,
    symbol,
    symbol_native: symbol_native ?? symbol,
    decimal_digits: decimal_digits ?? 2,
    rounding: rounding ?? 0,
  });

  return res.status(201).json({ currency: created, created: true });
}

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const currencyModuleService: ICurrencyModuleService = req.scope.resolve(
    Modules.CURRENCY
  );

  const q = req.query.q as string | undefined;
  const codeParam = req.query.code as string | undefined;
  const limit = req.query.limit ? Number(req.query.limit) : 100;
  const offset = req.query.offset ? Number(req.query.offset) : 0;

  const filters: Record<string, unknown> = {};
  if (q) filters.q = q;
  if (codeParam) {
    filters.code = codeParam
      .split(",")
      .map((c) => normalizeCurrencyCode(c.trim()))
      .filter(Boolean);
  }

  const [currencies, count] = await currencyModuleService.listAndCountCurrencies(
    filters,
    {
      take: limit,
      skip: offset,
    }
  );

  res.status(200).json({ currencies, count, limit, offset });
}
