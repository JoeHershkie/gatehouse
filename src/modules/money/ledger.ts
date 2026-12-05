import type { FastifyRequest } from "fastify";
import { ledEventsSql, orgAccess, requireOwnerOrLead, type OrgAccess } from "../../shared/access.ts";
import { many, one } from "../../shared/db.ts";
import { parsePage, toPage, type Page } from "../../shared/pagination.ts";
import { caller, pathParams, type AppContext } from "../../shared/route.ts";
import { serializeLedgerEntry, type LedgerRow, type LedgerSummary } from "../../shared/serialize.ts";
import { ledgerSummary, type LedgerTotals } from "./rules.ts";

type LedgerPage = Page<ReturnType<typeof serializeLedgerEntry>> & { summary: LedgerSummary };

/** GET /api/orgs/:orgId/ledger, for an owner (every entry of the org) or a lead (entries of orders whose
 * event they lead now). The page is oldest first; the summary covers the caller's whole scope and is one
 * aggregate over the same entries, so it costs the same on every page. Fees and tax are what the
 * ever-paid orders charged minus what refunds paid back: a ticket's fee only by an event cancel, its tax
 * by any refund (ADR 0253). */
export async function ledgerHandler(req: FastifyRequest, _reply: unknown, ctx: AppContext): Promise<LedgerPage> {
  const user = caller(req);
  const { orgId = "" } = pathParams(req);
  const access = await orgAccess(ctx.db, orgId, user.id);
  requireOwnerOrLead(access);
  const scope = `ledger:${orgId}`;
  const page = parsePage(req.query, scope);

  const rowParams: unknown[] = [orgId, page.afterSeq, page.limit + 1];
  const rowScope = orderScopeSql(access, rowParams, "l.order_id");
  const totalParams: unknown[] = [orgId];
  const [rows, totals] = await Promise.all([
    many<LedgerRow & { seq: number }>(
      ctx.db,
      `SELECT l.id, l.seq, l.org_id, l.order_id, l.type, l.amount_cents, l.created_at FROM ledger_entries l
        WHERE l.org_id = $1 AND l.seq > $2 ${rowScope} ORDER BY l.seq LIMIT $3`,
      rowParams,
    ),
    one<LedgerTotals>(
      ctx.db,
      `WITH entries AS (
         SELECT coalesce(sum(l.amount_cents) FILTER (WHERE l.type = 'payment'), 0)::bigint AS gross,
                coalesce(sum(l.amount_cents) FILTER (WHERE l.type = 'refund'), 0)::bigint AS refunded
           FROM ledger_entries l WHERE l.org_id = $1 ${orderScopeSql(access, totalParams, "l.order_id")}
       ), charged AS (
         SELECT coalesce(sum(o.fees_cents), 0)::bigint AS fees, coalesce(sum(o.tax_cents), 0)::bigint AS tax
           FROM orders o WHERE o.org_id = $1 AND o.paid_at IS NOT NULL ${orderScopeSql(access, totalParams, "o.id")}
       ), paid_back AS (
         SELECT coalesce(sum(t.fee_cents) FILTER (WHERE r.reason = 'event_cancelled'), 0)::bigint AS fees,
                coalesce(sum(t.tax_cents), 0)::bigint AS tax
           FROM refunds r JOIN refund_tickets rt ON rt.refund_id = r.id JOIN tickets t ON t.id = rt.ticket_id
          WHERE r.org_id = $1 ${orderScopeSql(access, totalParams, "r.order_id")}
       )
       SELECT entries.gross, entries.refunded, charged.fees - paid_back.fees AS fees, charged.tax - paid_back.tax AS tax
         FROM entries, charged, paid_back`,
      totalParams,
    ),
  ]);
  return { ...toPage(rows, page, scope, serializeLedgerEntry), summary: ledgerSummary(totals ?? { gross: 0, refunded: 0, fees: 0, tax: 0 }) };
}

/** Extra conditions on rows tied to an order (`orderId` names the column) for the caller's scope: none
 * for an owner, whose ledger is the whole org (the hot path keeps its index plans); for a lead, rows of
 * orders of events they lead now. */
function orderScopeSql(access: OrgAccess, params: unknown[], orderId: string): string {
  if (access.isOwner) return "";
  return `AND EXISTS (SELECT 1 FROM orders so JOIN events e ON e.id = so.event_id
                       WHERE so.id = ${orderId} AND ${ledEventsSql(access, "e.team_id", params)})`;
}
