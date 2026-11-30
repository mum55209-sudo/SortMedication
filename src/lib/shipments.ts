// Shipments: orders on their way from a supplier.
//
// A shipment is "ordered" until someone marks it delayed, arrived or
// cancelled. The app warns about a shipment when it is marked delayed, when
// its expected date has passed and it still hasn't arrived, and for a week
// after it arrives.
//
// Marking a shipment arrived (receiveShipment) adds its items to stock in the
// same step: for each item the person enters how many units came, plus the
// lot number and expiry from the pack, and the app records a "Received" stock
// movement. A shipment can only be received once, so stock is never counted
// twice, even if two people click at the same moment.

import { newId, query, transaction } from "./db";
import type { Ctx } from "./accounts";
import { logActivity } from "./accounts";
import { daysBetween, isISODate, todayISO } from "./domain";
import { UserError } from "./errors";
import { productLabel, receiveStock, requireCan } from "./stock";

export const SHIPMENT_STATUS = {
  ordered: "On its way",
  delayed: "Delayed",
  arrived: "Arrived",
  cancelled: "Cancelled",
} as const;
export type ShipmentStatus = keyof typeof SHIPMENT_STATUS;

// How long an "arrived" shipment keeps showing on the dashboard.
export const ARRIVED_NOTICE_DAYS = 7;

export interface ShipmentItem {
  id: string;
  product_id: string;
  product_label: string;
  quantity: number;
  // Filled in when the shipment arrives: units that actually came, and the
  // batch they went into. Null for items of shipments marked arrived before
  // this was added (those were recorded by hand with Receive stock).
  received_quantity: number | null;
  lot_number: string | null;
  expiry_date: string | null;
}

export interface Shipment {
  id: string;
  supplier_id: string | null;
  supplier_name: string | null;
  reference: string;
  expected_date: string;
  status: ShipmentStatus;
  delay_reason: string;
  arrived_at: Date | null;
  note: string;
  created_at: Date;
  items: ShipmentItem[];
}

export type ShipmentAlert = "late" | "delayed" | "arrived" | null;

// Which warning, if any, a shipment should show today.
export function shipmentAlert(
  s: Pick<Shipment, "status" | "expected_date" | "arrived_at">,
  todayIso: string,
  now: Date = new Date(),
): ShipmentAlert {
  if (s.status === "delayed") return "delayed";
  if (s.status === "ordered" && s.expected_date < todayIso) return "late";
  if (s.status === "arrived" && s.arrived_at && now.getTime() - new Date(s.arrived_at).getTime() < ARRIVED_NOTICE_DAYS * 86_400_000) {
    return "arrived";
  }
  return null;
}

export function alertText(s: Shipment, alert: ShipmentAlert, todayIso: string): string {
  const what = shipmentTitle(s);
  if (alert === "delayed") return `${what} is delayed${s.delay_reason ? `: ${s.delay_reason}` : ""}. Now expected ${s.expected_date}.`;
  if (alert === "late") {
    const days = daysBetween(s.expected_date, todayIso);
    return `${what} was due ${days === 1 ? "yesterday" : `${days} days ago`} and hasn't arrived.`;
  }
  if (alert === "arrived") {
    return addedToStock(s)
      ? `${what} has arrived and was added to stock.`
      : `${what} has arrived. Record each item with Receive stock.`;
  }
  return "";
}

// True when the shipment's items went into stock automatically on arrival.
export function addedToStock(s: Pick<Shipment, "status" | "items">): boolean {
  return s.status === "arrived" && s.items.length > 0 && s.items.every((i) => i.received_quantity !== null);
}

export function shipmentTitle(s: Pick<Shipment, "supplier_name" | "reference">): string {
  const from = s.supplier_name ? `Shipment from ${s.supplier_name}` : "Shipment";
  return s.reference ? `${from} (${s.reference})` : from;
}

export async function listShipments(ctx: Ctx, { open = false } = {}): Promise<Shipment[]> {
  const rows = await query<Omit<Shipment, "items">>(
    `SELECT s.id, s.supplier_id, sup.name AS supplier_name, s.reference, s.expected_date, s.status,
            s.delay_reason, s.arrived_at, s.note, s.created_at
       FROM shipments s LEFT JOIN suppliers sup ON sup.id = s.supplier_id
      WHERE s.pharmacy_id = $1 AND s.branch_id = $2
        ${open ? `AND (s.status IN ('ordered', 'delayed') OR (s.status = 'arrived' AND s.arrived_at > now() - INTERVAL '${ARRIVED_NOTICE_DAYS} days'))` : ""}
      ORDER BY CASE s.status WHEN 'delayed' THEN 0 WHEN 'ordered' THEN 1 WHEN 'arrived' THEN 2 ELSE 3 END,
               s.expected_date, s.created_at`,
    [ctx.pharmacy.id, ctx.branch.id],
  );
  if (rows.length === 0) return [];
  const items = await query<Omit<ShipmentItem, "product_label"> & { shipment_id: string; name: string; strength: string; form: string }>(
    `SELECT i.id, i.shipment_id, i.product_id, i.quantity, i.received_quantity, b.lot_number,
            to_char(b.expiry_date, 'YYYY-MM-DD') AS expiry_date, p.name, p.strength, p.form
       FROM shipment_items i
       JOIN products p ON p.id = i.product_id
       LEFT JOIN batches b ON b.id = i.batch_id
      WHERE i.pharmacy_id = $1 AND i.shipment_id = ANY($2)
      ORDER BY p.name, i.id`,
    [ctx.pharmacy.id, rows.map((r) => r.id)],
  );
  return rows.map((r) => ({
    ...r,
    items: items
      .filter((i) => i.shipment_id === r.id)
      .map((i) => ({
        id: i.id,
        product_id: i.product_id,
        quantity: i.quantity,
        product_label: productLabel(i),
        received_quantity: i.received_quantity,
        lot_number: i.lot_number,
        expiry_date: i.expiry_date,
      })),
  }));
}

// Shipments that need a warning today, most urgent first.
export async function shipmentAlerts(ctx: Ctx) {
  const today = todayISO();
  return (await listShipments(ctx, { open: true }))
    .map((s) => ({ shipment: s, alert: shipmentAlert(s, today) }))
    .filter((a) => a.alert !== null)
    .map((a) => ({ ...a, text: alertText(a.shipment, a.alert, today) }));
}

export interface ShipmentInput {
  supplierId: string | null;
  reference: string;
  expectedDate: string;
  note: string;
  items: { productId: string; quantity: number }[];
}

export async function createShipment(ctx: Ctx, input: ShipmentInput): Promise<string> {
  requireCan(ctx, "stock.receive");
  if (!isISODate(input.expectedDate)) throw new UserError("Please enter the date the shipment is expected.");
  const items = input.items.filter((i) => i.productId);
  if (items.length === 0) throw new UserError("Add at least one product to the shipment.");
  for (const i of items) {
    if (!Number.isInteger(i.quantity) || i.quantity <= 0) throw new UserError("Each quantity must be a whole number above zero.");
  }
  const id = newId();
  await transaction(async (tx) => {
    if (input.supplierId) {
      const ok = await tx.query("SELECT 1 FROM suppliers WHERE id = $1 AND pharmacy_id = $2", [input.supplierId, ctx.pharmacy.id]);
      if (ok.length === 0) throw new UserError("That supplier wasn't found.");
    }
    const productIds = [...new Set(items.map((i) => i.productId))];
    const found = await tx.query(
      "SELECT id FROM products WHERE pharmacy_id = $1 AND branch_id = $2 AND id = ANY($3)",
      [ctx.pharmacy.id, ctx.branch.id, productIds],
    );
    if (found.length !== productIds.length) throw new UserError("One of the products wasn't found in this branch.");
    await tx.query(
      `INSERT INTO shipments (id, pharmacy_id, branch_id, supplier_id, reference, expected_date, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, ctx.pharmacy.id, ctx.branch.id, input.supplierId, input.reference.trim(), input.expectedDate, input.note.trim(), ctx.user.id],
    );
    for (const i of items) {
      await tx.query(
        "INSERT INTO shipment_items (id, pharmacy_id, shipment_id, product_id, quantity) VALUES ($1, $2, $3, $4, $5)",
        [newId(), ctx.pharmacy.id, id, i.productId, i.quantity],
      );
    }
    await logActivity(tx, ctx.pharmacy.id, ctx.user.id, "Shipment added", `${input.reference.trim() || "No reference"}, expected ${input.expectedDate}`);
  });
  return id;
}

export async function getShipment(ctx: Ctx, shipmentId: string): Promise<Shipment | null> {
  return (await listShipments(ctx)).find((s) => s.id === shipmentId) ?? null;
}

// Mark a shipment delayed or cancelled. (Arrived goes through receiveShipment,
// so the stock is added at the same time.)
export async function updateShipmentStatus(
  ctx: Ctx,
  shipmentId: string,
  change: { status: ShipmentStatus; expectedDate?: string; delayReason?: string },
) {
  requireCan(ctx, "stock.receive");
  if (!(change.status in SHIPMENT_STATUS)) throw new UserError("Unknown shipment status.");
  if (change.status === "arrived") throw new UserError("Use \"It has arrived\" to check the shipment in and add it to stock.");
  if (change.status === "delayed" && change.expectedDate && !isISODate(change.expectedDate)) {
    throw new UserError("The new expected date is not a valid date.");
  }
  await transaction(async (tx) => {
    const rows = await tx.query<{ reference: string; status: string }>(
      "SELECT reference, status FROM shipments WHERE id = $1 AND pharmacy_id = $2 AND branch_id = $3",
      [shipmentId, ctx.pharmacy.id, ctx.branch.id],
    );
    if (rows.length === 0) throw new UserError("That shipment wasn't found.");
    if (rows[0].status === "arrived") throw new UserError("This shipment has arrived and its items are in stock, so it can't be changed.");
    if (rows[0].status === "cancelled") throw new UserError("This shipment was cancelled, so it can't be changed.");
    await tx.query(
      `UPDATE shipments
          SET status = $1,
              expected_date = CASE WHEN $2::text <> '' THEN $2::date ELSE expected_date END,
              delay_reason = CASE WHEN $1 = 'delayed' THEN $3 ELSE delay_reason END,
              arrived_at = CASE WHEN $1 = 'arrived' THEN now() ELSE NULL END,
              updated_at = now()
        WHERE id = $4 AND pharmacy_id = $5`,
      [change.status, change.status === "delayed" ? change.expectedDate ?? "" : "", (change.delayReason ?? "").trim(), shipmentId, ctx.pharmacy.id],
    );
    await logActivity(
      tx,
      ctx.pharmacy.id,
      ctx.user.id,
      `Shipment ${SHIPMENT_STATUS[change.status].toLowerCase()}`,
      [rows[0].reference || "No reference", change.delayReason?.trim()].filter(Boolean).join(": "),
    );
  });
}

export interface ReceivedItem {
  itemId: string;
  quantity: number; // units that actually came; 0 if this item didn't come
  lotNumber: string;
  expiryDate: string;
}

// Marks a shipment arrived and adds every item that came to stock, all in one
// go: either everything is saved or nothing is. Running it a second time for
// the same shipment does nothing to the stock and says it was already done.
export async function receiveShipment(
  ctx: Ctx,
  shipmentId: string,
  input: { receivedDate?: string; items: ReceivedItem[] },
): Promise<{ unitsAdded: number }> {
  requireCan(ctx, "stock.receive");
  const received = input.receivedDate || todayISO();
  if (!isISODate(received)) throw new UserError("The received date is not a valid date.");
  if (received > todayISO()) throw new UserError("The received date can't be in the future.");

  return transaction(async (tx) => {
    // Claim the shipment first. Only one person can move it from "on its way"
    // to "arrived"; if someone else already did (or clicks at the same moment),
    // this finds nothing to update and stops before touching the stock.
    const claimed = await tx.query<{ reference: string; supplier_id: string | null }>(
      `UPDATE shipments SET status = 'arrived', arrived_at = now(), updated_at = now()
        WHERE id = $1 AND pharmacy_id = $2 AND branch_id = $3 AND status IN ('ordered', 'delayed')
        RETURNING reference, supplier_id`,
      [shipmentId, ctx.pharmacy.id, ctx.branch.id],
    );
    if (claimed.length === 0) {
      const now = await tx.query<{ status: string }>(
        "SELECT status FROM shipments WHERE id = $1 AND pharmacy_id = $2 AND branch_id = $3",
        [shipmentId, ctx.pharmacy.id, ctx.branch.id],
      );
      if (now.length === 0) throw new UserError("That shipment wasn't found.");
      if (now[0].status === "arrived") throw new UserError("This shipment was already marked arrived, so its stock was already added. Nothing was added again.");
      throw new UserError("This shipment was cancelled, so it can't be received.");
    }
    const shipment = claimed[0];

    const items = await tx.query<{ id: string; product_id: string; quantity: number; received_quantity: number | null; name: string }>(
      `SELECT i.id, i.product_id, i.quantity, i.received_quantity, p.name
         FROM shipment_items i JOIN products p ON p.id = i.product_id
        WHERE i.shipment_id = $1 AND i.pharmacy_id = $2
        ORDER BY p.name, i.id`,
      [shipmentId, ctx.pharmacy.id],
    );
    const byId = new Map(input.items.map((i) => [i.itemId, i]));
    let unitsAdded = 0;
    for (const item of items) {
      if (item.received_quantity !== null) continue; // already in stock
      const got = byId.get(item.id);
      if (!got) throw new UserError(`Please fill in what came for ${item.name}.`);
      if (!Number.isInteger(got.quantity) || got.quantity < 0) {
        throw new UserError(`Units received for ${item.name} must be a whole number (0 if none came).`);
      }
      let batchId: string | null = null;
      if (got.quantity > 0) {
        if (!got.lotNumber.trim()) throw new UserError(`Please enter the batch (lot) number for ${item.name}.`);
        if (!isISODate(got.expiryDate)) throw new UserError(`Please enter the expiry date for ${item.name}.`);
        batchId = await receiveStock(
          ctx,
          {
            productId: item.product_id,
            lotNumber: got.lotNumber,
            expiryDate: got.expiryDate,
            receivedDate: received,
            quantity: got.quantity,
            supplierId: shipment.supplier_id,
            invoice: shipment.reference,
            note: "From shipment",
            shipmentItemId: item.id,
          },
          tx,
        );
        unitsAdded += got.quantity;
      }
      await tx.query("UPDATE shipment_items SET received_quantity = $1, batch_id = $2 WHERE id = $3", [got.quantity, batchId, item.id]);
    }
    if (unitsAdded === 0) throw new UserError("No units were entered. If nothing came, cancel the shipment instead.");
    await logActivity(tx, ctx.pharmacy.id, ctx.user.id, "Shipment arrived", `${shipment.reference || "No reference"}: ${unitsAdded} units added to stock`);
    return { unitsAdded };
  });
}
