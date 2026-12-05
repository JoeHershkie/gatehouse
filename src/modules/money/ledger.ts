import type { FastifyRequest } from "fastify";
import { ledEventsSql, orgAccess, requireOwnerOrLead, type OrgAccess } from "../../shared/access.ts";
import { many, one } from "../../shared/db.ts";
import { parsePage, toPage, type Page } from "../../shared/pagination.ts";
import { caller, pathParams, type AppContext } from "../../shared/route.ts";
import { serializeLedgerEntry, type LedgerRow } from "../../shared/serialize.ts";
import { ledgerSummary, type LedgerSummary } from "./rules.ts";

type LedgerPage = Page<ReturnType<typeof serializeLedgerEntry>> & { summary: LedgerSummary };

/** GET /api/orgs/:orgId/ledger, for an owner (every entry of the org) or a lead (entries of orders whose
 * event they lead now). The page is oldest first; the summary covers the caller's whole scope and is one
 * aggregate over the same entries, so it costs the same on every page. */
export async function ledgerHandler(req: FastifyRequest, _reply: unknown, ctx: AppContext): Promise<LedgerPage> {
  const user = caller(req);
  const { orgId = "" } = pathParams(req);
  const access = await orgAccess(ctx.db, orgId, user.id);
  requireOwnerOrLead(access);
  const scope = `ledger:${orgId}`;
  const page = parsePage(req.query, scope);

  const rowParams: unknown[] = [orgId, page.afterSeq, page.limit + 1];
  const rowScope = ledgerScopeSql(access, rowParams);
  const totalParams: unknown[] = [orgId];
  const totalScope = ledgerScopeSql(access, totalParams);
  const [rows, totals] = await Promise.all([
    many<LedgerRow & { seq: number }>(
      ctx.db,
      `SELECT l.id, l.seq, l.org_id, l.order_id, l.type, l.amount_cents, l.created_at FROM ledger_entries l
        WHERE l.org_id = $1 AND l.seq > $2 ${rowScope} ORDER BY l.seq LIMIT $3`,
      rowParams,
    ),
    one<{ gross: number; refunded: number }>(
      ctx.db,
      `SELECT coalesce(sum(l.amount_cents) FILTER (WHERE l.type = 'payment'), 0)::bigint AS gross,
              coalesce(sum(l.amount_cents) FILTER (WHERE l.type = 'refund'), 0)::bigint AS refunded
         FROM ledger_entries l WHERE l.org_id = $1 ${totalScope}`,
      totalParams,
    ),
  ]);
  return { ...toPage(rows, page, scope, serializeLedgerEntry), summary: ledgerSummary(totals?.gross ?? 0, totals?.refunded ?? 0) };
}

/** Extra conditions on `ledger_entries l` for the caller's scope: none for an owner, whose ledger is the
 * whole org (the hot path keeps its index-only plan); for a lead, entries of orders of events they lead. */
function ledgerScopeSql(access: OrgAccess, params: unknown[]): string {
  if (access.isOwner) return "";
  return `AND EXISTS (SELECT 1 FROM orders o JOIN events e ON e.id = o.event_id
                       WHERE o.id = l.order_id AND ${ledEventsSql(access, "e.team_id", params)})`;
}
