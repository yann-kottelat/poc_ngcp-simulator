import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { Modules } from "@medusajs/framework/utils";
import { IRegionModuleService } from "@medusajs/framework/types";

/**
 * GET /admin/ngcp/country-reference
 *
 * There is no built-in Medusa route for "every country Medusa knows about" — the shipped
 * `GET /admin/regions` only ever exposes countries nested under a Region's own `countries[]`
 * (medusa_region_creation.md), which only shows countries that have actually been *assigned* to a
 * Region. Medusa does maintain a full, seeded ISO 3166-1 list independent of that assignment (the
 * Region Module's `Country` model — see `@medusajs/region`'s `country` model, whose primary key is
 * the country's own `iso_2`), it's just not reachable over HTTP by default: the Region Module
 * Service's `listCountries()` (`IRegionModuleService`, see
 * https://docs.medusajs.com/resources/references/region/listCountries) is a server-side-only call.
 * This route is a thin wrapper exposing exactly that, for anything outside Medusa (e.g. NGCP
 * Structure Simulator's own Countries — reference list page, `#/manage/countries`) that wants
 * Medusa's full country catalog rather than only the countries some Region already claims.
 *
 * Query params (all optional):
 *   - q             free-text match against name/display_name/iso_2/iso_3 (same `q` filter
 *                    `listCountries` itself supports)
 *   - iso_2         comma-separated list — return only these countries (e.g. "us,de,ch")
 *   - with_region   "true" to also embed which Region (if any) each country is currently assigned
 *                    to, as `region: { id, name } | null` — one extra relation fetch, off by
 *                    default since most callers (like the reference-list use above) just want the
 *                    static catalog, not today's assignment state.
 *   - limit/offset  pagination (default limit 300 — comfortably covers the ~249-entry ISO 3166-1
 *                    list in one page; Medusa's Country model doesn't grow beyond that)
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const regionModuleService: IRegionModuleService = req.scope.resolve(
    Modules.REGION
  );

  const q = req.query.q as string | undefined;
  const iso2Param = req.query.iso_2 as string | undefined;
  const withRegion = req.query.with_region === "true";
  const limit = req.query.limit ? Number(req.query.limit) : 300;
  const offset = req.query.offset ? Number(req.query.offset) : 0;

  const filters: Record<string, unknown> = {};
  if (q) filters.q = q;
  if (iso2Param) filters.iso_2 = iso2Param.split(",").map((c) => c.trim().toLowerCase()).filter(Boolean);

  const [countries, count] = await regionModuleService.listAndCountCountries(
    filters,
    {
      take: limit,
      skip: offset,
      relations: withRegion ? ["region"] : undefined,
    }
  );

  const data = withRegion
    ? countries.map((c: any) => ({
        id: c.id,
        iso_2: c.iso_2,
        iso_3: c.iso_3,
        num_code: c.num_code,
        name: c.name,
        display_name: c.display_name,
        region: c.region ? { id: c.region.id, name: c.region.name } : null,
      }))
    : countries;

  res.status(200).json({ countries: data, count, limit, offset });
}
