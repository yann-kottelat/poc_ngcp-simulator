import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import {
  createRegionsWorkflow,
  updateRegionsWorkflow,
  createTaxRegionsWorkflow,
  createTaxRatesWorkflow,
} from "@medusajs/core-flows";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";

/**
 * Custom NGCP fan-out route.
 *
 * NGCP's "Manage Country" use case (ngcp_usecase_manage_country_1.md) needs to create, in one
 * request, the full Medusa-side half of a country: a commercial Region, its country-level
 * TaxRegion (+ default rate), any additional standalone TaxRates on that country node, and any
 * province-level child TaxRegions (e.g. US states, Spain's Basque territories) — mirroring the
 * Kumo-side Currency -> Region -> Vat(s) -> RegionTaxes fan-out this app also performs.
 *
 * Region and TaxRegion are NOT linked by a foreign key in Medusa (see medusa_region_creation.md
 * §8 / medusa_taxregion_creation.md §1) — they only have to agree on country_code. This route
 * creates both and returns both ids so the caller (the NGCP ledger in this app's own backend) can
 * store the correlation itself, since Medusa has nowhere to keep it.
 *
 * Per medusa_region_creation.md §8 / medusa_taxregion_creation.md §2 note: when a Region's carts
 * are always finalized against tcPOS (Racing Unleashed's ride-booking flow), tcPOS's own
 * Vats/RegionTaxes are the authoritative tax source and creating a matching Medusa TaxRegion would
 * just be a second, driftable copy — so this route only creates the TaxRegion side when
 * `automatic_taxes: true` is actually passed. Pass `automatic_taxes: false` (and omit
 * default_tax_rate/additional_tax_rates/province_tax_regions) for a region whose orders always
 * touch tcPOS first.
 *
 * Idempotent by country: NGCP may call this route again for a country it already fanned out
 * (the wizard re-run, a retry after a partial failure, a second lounge added to an existing
 * country). Medusa itself does not enforce one-Region-per-country (medusa_region_creation.md §1) —
 * calling createRegionsWorkflow a second time for the same country would silently create a *second*
 * Region containing it, leaving two Regions racing for the same country at checkout. So every piece
 * here is check-then-create: an existing Region for this country, an existing country-level
 * TaxRegion for this country_code, existing TaxRates on that node (by code), and existing province
 * TaxRegions (by province_code) are each reused rather than duplicated — only what's actually
 * missing gets created. The response marks what was reused vs newly created so the caller can tell
 * the difference.
 */

type DefaultTaxRateInput = {
  rate?: number;
  code: string;
  name: string;
  is_combinable?: boolean;
};

type AdditionalTaxRateInput = {
  name: string;
  code: string;
  rate?: number;
  is_default?: boolean;
  is_combinable?: boolean;
};

type ProvinceTaxRegionInput = {
  province_code: string;
  default_tax_rate?: DefaultTaxRateInput;
};

type CreateNgcpCountryBody = {
  name: string;
  currency_code: string;
  countries: string[];
  automatic_taxes?: boolean;
  is_tax_inclusive?: boolean;
  payment_providers?: string[];
  metadata?: Record<string, unknown>;
  // Only used when automatic_taxes is true:
  provider_id?: string; // defaults to "tp_system", the built-in system tax provider
  default_tax_rate?: DefaultTaxRateInput;
  additional_tax_rates?: AdditionalTaxRateInput[];
  province_tax_regions?: ProvinceTaxRegionInput[];
};

export async function POST(
  req: MedusaRequest<CreateNgcpCountryBody>,
  res: MedusaResponse
) {
  const body = req.body as CreateNgcpCountryBody;

  if (!body?.name || !body?.currency_code || !body?.countries?.length) {
    return res.status(400).json({
      message: "name, currency_code and countries[] are required",
    });
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY);
  // NGCP always fans this route out one country at a time (RegionStep.jsx picks a single tcPOS
  // country per wizard run) — countries[0] is the natural key we check existence against.
  const countryCode = body.countries[0];

  let createdSomething = false;

  // 1. The commercial Region — reuse whichever Region already contains this country, if any,
  // instead of creating a second one for it (see the idempotency note above).
  const { data: existingRegionsForCountry } = await query.graph({
    entity: "region",
    fields: [
      "id",
      "name",
      "currency_code",
      "countries.iso_2",
      "automatic_taxes",
      "payment_providers.id",
    ],
    filters: { countries: { iso_2: countryCode } },
  });

  let region = existingRegionsForCountry[0] ?? null;
  const regionAlreadyExisted = !!region;
  let regionCurrencyUpdated = false;

  if (!region) {
    const { result: regions } = await createRegionsWorkflow(req.scope).run({
      input: {
        regions: [
          {
            name: body.name,
            currency_code: body.currency_code,
            countries: body.countries,
            automatic_taxes: body.automatic_taxes ?? false,
            is_tax_inclusive: body.is_tax_inclusive,
            payment_providers: body.payment_providers,
            metadata: body.metadata,
          },
        ],
      },
    });
    region = regions[0];
    createdSomething = true;
  } else if (region.currency_code !== body.currency_code) {
    // BUG FIX: this route is idempotent-by-country (see the module comment), so a second call for
    // a country that already has a Region used to just reuse it as-is — silently keeping whatever
    // currency_code it was first created with, even if the caller (NGCP's Regions manager) is now
    // sending a DIFFERENT currency_code because the admin picked a different Medusa currency in
    // that page's dropdown. From the caller's point of view the request looked like it was ignoring
    // the currently-selected currency, because the reused Region's currency never changed to match.
    // Medusa's own Region update endpoint (POST /admin/regions/{id}, see "Update" in
    // medusa_region_creation.md) accepts currency_code as an updatable field post-creation, so sync
    // it here instead of silently leaving the stale value in place.
    const { result: updatedRegions } = await updateRegionsWorkflow(req.scope).run({
      input: {
        selector: { id: region.id },
        update: { currency_code: body.currency_code },
      },
    });
    region = updatedRegions[0];
    regionCurrencyUpdated = true;
    createdSomething = true;
  }

  const responseBody: Record<string, unknown> = {
    region,
    region_already_existed: regionAlreadyExisted,
    // NEW: true when an existing Region was reused AND its currency_code did not match what was
    // requested, so it was updated to match (see the bug-fix note above) — the caller can surface
    // this so "I picked a new currency and it silently kept the old one" never happens again.
    region_currency_updated: regionCurrencyUpdated,
    tax_region: null,
    tax_region_already_existed: false,
    additional_tax_rates: [] as unknown[],
    province_tax_regions: [] as unknown[],
  };

  // 2. The country-level TaxRegion — only when this Region's checkout actually needs Medusa to
  // calculate tax itself (see the note above; the tcPOS-verified ride-booking flow sets
  // automatic_taxes: false and skips all of this).
  if (body.automatic_taxes) {
    const { data: existingTaxRegionsForCountry } = await query.graph({
      entity: "tax_region",
      fields: ["id", "country_code", "province_code", "parent_id", "provider_id"],
      filters: { country_code: countryCode },
    });
    // The country-level node is the one with no province_code — province children (step 4 below)
    // share the same country_code and would otherwise be mistaken for it.
    let taxRegion =
      existingTaxRegionsForCountry.find((r: any) => !r.province_code) ?? null;
    const taxRegionAlreadyExisted = !!taxRegion;
    responseBody.tax_region_already_existed = taxRegionAlreadyExisted;

    if (!taxRegion) {
      // AdminCreateTaxRegion's zod schema (validators.js) requires provider_id whenever parent_id
      // is absent — a non-province tax region always needs a tax-calculation provider.
      const { result: taxRegionResult } = await createTaxRegionsWorkflow(
        req.scope
      ).run({
        input: [
          {
            country_code: countryCode,
            provider_id: body.provider_id ?? "tp_system",
            default_tax_rate: body.default_tax_rate,
          },
        ],
      });
      taxRegion = taxRegionResult[0];
      createdSomething = true;
    }
    responseBody.tax_region = taxRegion;

    // 3. Additional standalone TaxRates on the same country node (e.g. a reduced rate alongside
    // the default) — createTaxRatesWorkflow takes a plain array, not { tax_rates: [...] }. Skip
    // any whose `code` already exists on this TaxRegion; only create what's actually new.
    if (body.additional_tax_rates?.length) {
      const { data: existingRates } = await query.graph({
        entity: "tax_rate",
        fields: ["id", "code", "name", "rate", "tax_region_id"],
        filters: { tax_region_id: taxRegion.id },
      });
      const existingCodes = new Set(existingRates.map((r: any) => r.code));
      const missingRates = body.additional_tax_rates.filter(
        (t) => !existingCodes.has(t.code)
      );

      let newRates: unknown[] = [];
      if (missingRates.length) {
        const { result } = await createTaxRatesWorkflow(req.scope).run({
          input: missingRates.map((t) => ({
            tax_region_id: taxRegion.id,
            name: t.name,
            code: t.code,
            rate: t.rate,
            is_default: t.is_default,
            is_combinable: t.is_combinable,
          })),
        });
        newRates = result;
        createdSomething = true;
      }
      responseBody.additional_tax_rates = [
        ...existingRates.filter((r: any) => existingCodes.has(r.code)),
        ...newRates,
      ];
    }

    // 4. Province-level child TaxRegions (US states, Spain's Basque territories, etc.) — each
    // needs parent_id set to the country TaxRegion's id; province nodes are exempt from the
    // provider_id requirement because parent_id is present. Skip any province_code that already
    // has a child TaxRegion under this country.
    if (body.province_tax_regions?.length) {
      const existingProvinceCodes = new Set(
        existingTaxRegionsForCountry
          .filter((r: any) => r.province_code)
          .map((r: any) => r.province_code)
      );
      const existingProvinceRegions = existingTaxRegionsForCountry.filter(
        (r: any) => r.province_code
      );
      const missingProvinces = body.province_tax_regions.filter(
        (p) => !existingProvinceCodes.has(p.province_code)
      );

      let newProvinceRegions: unknown[] = [];
      if (missingProvinces.length) {
        const { result } = await createTaxRegionsWorkflow(req.scope).run({
          input: missingProvinces.map((p) => ({
            country_code: countryCode,
            province_code: p.province_code,
            parent_id: taxRegion.id,
            default_tax_rate: p.default_tax_rate,
          })),
        });
        newProvinceRegions = result;
        createdSomething = true;
      }
      responseBody.province_tax_regions = [
        ...existingProvinceRegions,
        ...newProvinceRegions,
      ];
    }
  }

  responseBody.created_something = createdSomething;
  return res.status(createdSomething ? 201 : 200).json(responseBody);
}

/**
 * GET /admin/ngcp/countries?country_code=de
 *
 * Summarizes the current Medusa-side structure for one or more countries — used by the app's
 * Summary step to reconcile what actually exists in Medusa against the NGCP ledger, the same
 * way it re-reads Kumo's Regions/Locations/Shops rather than trusting only its own local state.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY);
  const countryCode = req.query.country_code as string | undefined;

  const { data: regions } = await query.graph({
    entity: "region",
    fields: ["id", "name", "currency_code", "countries.iso_2", "automatic_taxes", "payment_providers.id"],
    filters: countryCode ? { countries: { iso_2: countryCode } } : undefined,
  });

  const { data: taxRegions } = await query.graph({
    entity: "tax_region",
    fields: ["id", "country_code", "province_code", "parent_id", "provider_id", "tax_rates.id", "tax_rates.code", "tax_rates.rate", "tax_rates.is_default"],
    filters: countryCode ? { country_code: countryCode } : undefined,
  });

  res.status(200).json({ regions, tax_regions: taxRegions });
}
