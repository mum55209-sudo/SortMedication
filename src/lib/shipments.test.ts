// Tests for shipments and their warnings, run against a fresh in-memory database.
// Run with: npm test

import { describe, expect, it } from "vitest";
import { contextForUser, createPharmacyAccount, verifyLogin, type Ctx } from "./accounts";
import { one } from "./db";
import { createShipment, getShipment, receiveShipment, shipmentAlert, shipmentAlerts, updateShipmentStatus } from "./shipments";
import { createProduct, getBatches, listInventory, parseProductInput } from "./stock";

async function newPharmacy(email: string): Promise<Ctx> {
  await createPharmacyAccount({ pharmacyName: "Test Pharmacy", ownerName: "Owner", email, password: "password123" });
  return contextForUser(await verifyLogin(email, "password123"), null);
}

function day(offset: number) {
  return new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
}

describe("shipmentAlert", () => {
  const today = "2026-11-02";
  it("warns about delayed and overdue shipments", () => {
    expect(shipmentAlert({ status: "delayed", expected_date: "2026-11-10", arrived_at: null }, today)).toBe("delayed");
    expect(shipmentAlert({ status: "ordered", expected_date: "2026-11-01", arrived_at: null }, today)).toBe("late");
    expect(shipmentAlert({ status: "ordered", expected_date: "2026-11-02", arrived_at: null }, today)).toBeNull();
  });
  it("shows an arrived shipment for a week", () => {
    const now = new Date("2026-11-02T12:00:00Z");
    expect(shipmentAlert({ status: "arrived", expected_date: today, arrived_at: new Date("2026-10-30T12:00:00Z") }, today, now)).toBe("arrived");
    expect(shipmentAlert({ status: "arrived", expected_date: today, arrived_at: new Date("2026-10-20T12:00:00Z") }, today, now)).toBeNull();
    expect(shipmentAlert({ status: "cancelled", expected_date: "2026-10-01", arrived_at: null }, today)).toBeNull();
  });
});

describe("shipments", () => {
  it("tracks a shipment from ordered to delayed to arrived", async () => {
    const ctx = await newPharmacy("ship@example.com");
    const productId = await createProduct(ctx, parseProductInput({ name: "Amoxicillin", strength: "500 mg", form: "Capsule", pack_size: "21" }));

    await expect(createShipment(ctx, { supplierId: null, reference: "PO-1", expectedDate: day(3), note: "", items: [] })).rejects.toThrow(/at least one product/);

    const id = await createShipment(ctx, { supplierId: null, reference: "PO-1", expectedDate: day(-2), note: "", items: [{ productId, quantity: 100 }] });
    let alerts = await shipmentAlerts(ctx);
    expect(alerts.map((a) => a.alert)).toEqual(["late"]);
    expect(alerts[0].shipment.items[0]).toMatchObject({ product_id: productId, quantity: 100, product_label: "Amoxicillin 500 mg Capsule" });

    await updateShipmentStatus(ctx, id, { status: "delayed", expectedDate: day(5), delayReason: "Supplier out of stock" });
    alerts = await shipmentAlerts(ctx);
    expect(alerts[0].alert).toBe("delayed");
    expect(alerts[0].text).toContain("Supplier out of stock");

    const item = (await getShipment(ctx, id))!.items[0];
    await receiveShipment(ctx, id, { items: [{ itemId: item.id, quantity: 100, lotNumber: "L1", expiryDate: day(365) }] });
    alerts = await shipmentAlerts(ctx);
    expect(alerts[0].alert).toBe("arrived");
    expect(alerts[0].text).toContain("added to stock");

    // The database view shows the same warning.
    const row = await one<{ alert: string }>("SELECT alert FROM shipment_warnings WHERE shipment_id = $1", [id]);
    expect(row?.alert).toBe("arrived");
  });

  it("can't see another pharmacy's shipments", async () => {
    const a = await newPharmacy("ship-a@example.com");
    const b = await newPharmacy("ship-b@example.com");
    const productId = await createProduct(a, parseProductInput({ name: "Ibuprofen", pack_size: "1" }));
    const id = await createShipment(a, { supplierId: null, reference: "", expectedDate: day(-1), note: "", items: [{ productId, quantity: 5 }] });
    expect(await shipmentAlerts(b)).toEqual([]);
    await expect(updateShipmentStatus(b, id, { status: "delayed" })).rejects.toThrow(/wasn't found/);
    const itemId = (await getShipment(a, id))!.items[0].id;
    await expect(receiveShipment(b, id, { items: [{ itemId, quantity: 5, lotNumber: "X", expiryDate: day(100) }] })).rejects.toThrow(/wasn't found/);
    await expect(createShipment(b, { supplierId: null, reference: "", expectedDate: day(1), note: "", items: [{ productId, quantity: 5 }] })).rejects.toThrow(/wasn't found/);
  });
});

describe("receiving a shipment", () => {
  async function onHand(ctx: Ctx, productId: string) {
    return (await listInventory(ctx)).find((p) => p.id === productId)!.total;
  }

  it("adds what came to stock, into the right batches", async () => {
    const ctx = await newPharmacy("recv@example.com");
    const amox = await createProduct(ctx, parseProductInput({ name: "Amoxicillin", pack_size: "1" }));
    const ibu = await createProduct(ctx, parseProductInput({ name: "Ibuprofen", pack_size: "1" }));
    const met = await createProduct(ctx, parseProductInput({ name: "Metformin", pack_size: "1" }));
    const id = await createShipment(ctx, {
      supplierId: null, reference: "PO-7", expectedDate: day(0), note: "",
      items: [{ productId: amox, quantity: 100 }, { productId: ibu, quantity: 50 }, { productId: met, quantity: 30 }],
    });
    const items = Object.fromEntries((await getShipment(ctx, id))!.items.map((i) => [i.product_id, i.id]));

    // Missing lot number: nothing is saved, and the shipment stays open.
    await expect(receiveShipment(ctx, id, { items: [
      { itemId: items[amox], quantity: 100, lotNumber: "", expiryDate: day(300) },
      { itemId: items[ibu], quantity: 50, lotNumber: "I1", expiryDate: day(300) },
      { itemId: items[met], quantity: 0, lotNumber: "", expiryDate: "" },
    ] })).rejects.toThrow(/lot/);
    expect((await getShipment(ctx, id))!.status).toBe("ordered");
    expect(await onHand(ctx, ibu)).toBe(0);

    // Fewer Ibuprofen came than ordered, and no Metformin at all.
    const result = await receiveShipment(ctx, id, { items: [
      { itemId: items[amox], quantity: 100, lotNumber: "A1", expiryDate: day(300) },
      { itemId: items[ibu], quantity: 40, lotNumber: "I1", expiryDate: day(200) },
      { itemId: items[met], quantity: 0, lotNumber: "", expiryDate: "" },
    ] });
    expect(result.unitsAdded).toBe(140);
    expect(await onHand(ctx, amox)).toBe(100);
    expect(await onHand(ctx, ibu)).toBe(40);
    expect(await onHand(ctx, met)).toBe(0);
    const batches = await getBatches(ctx, ibu);
    expect(batches).toHaveLength(1);
    expect(batches[0]).toMatchObject({ lot_number: "I1", quantity: 40 });

    const s = (await getShipment(ctx, id))!;
    expect(s.status).toBe("arrived");
    expect(s.items.find((i) => i.product_id === ibu)).toMatchObject({ received_quantity: 40, lot_number: "I1" });
    expect(s.items.find((i) => i.product_id === met)).toMatchObject({ received_quantity: 0, lot_number: null });
  });

  it("never adds the same shipment to stock twice", async () => {
    const ctx = await newPharmacy("recv-twice@example.com");
    const amox = await createProduct(ctx, parseProductInput({ name: "Amoxicillin", pack_size: "1" }));
    const id = await createShipment(ctx, { supplierId: null, reference: "", expectedDate: day(0), note: "", items: [{ productId: amox, quantity: 60 }] });
    const itemId = (await getShipment(ctx, id))!.items[0].id;
    const items = [{ itemId, quantity: 60, lotNumber: "A1", expiryDate: day(300) }];

    await receiveShipment(ctx, id, { items });
    await expect(receiveShipment(ctx, id, { items })).rejects.toThrow(/already/);
    // Two clicks at once: only one can win.
    const id2 = await createShipment(ctx, { supplierId: null, reference: "", expectedDate: day(0), note: "", items: [{ productId: amox, quantity: 10 }] });
    const item2 = (await getShipment(ctx, id2))!.items[0].id;
    const both = await Promise.allSettled([1, 2].map(() => receiveShipment(ctx, id2, { items: [{ itemId: item2, quantity: 10, lotNumber: "A1", expiryDate: day(300) }] })));
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await onHand(ctx, amox)).toBe(70);

    // Once arrived, it can't be switched back or cancelled.
    await expect(updateShipmentStatus(ctx, id, { status: "cancelled" })).rejects.toThrow(/can't be changed/);
    await expect(updateShipmentStatus(ctx, id, { status: "arrived" })).rejects.toThrow(/It has arrived/);

    // The database itself refuses a second stock movement for the same item.
    const batchId = (await getBatches(ctx, amox))[0].id;
    await expect(one(
      `INSERT INTO movements (id, pharmacy_id, branch_id, product_id, batch_id, type, quantity, user_id, shipment_item_id)
       VALUES ('dup', $1, $2, $3, $4, 'received', 60, $5, $6)`,
      [ctx.pharmacy.id, ctx.branch.id, amox, batchId, ctx.user.id, itemId],
    )).rejects.toThrow();
  });

  it("won't receive a cancelled shipment or one with nothing in it", async () => {
    const ctx = await newPharmacy("recv-cancel@example.com");
    const amox = await createProduct(ctx, parseProductInput({ name: "Amoxicillin", pack_size: "1" }));
    const id = await createShipment(ctx, { supplierId: null, reference: "", expectedDate: day(0), note: "", items: [{ productId: amox, quantity: 5 }] });
    const itemId = (await getShipment(ctx, id))!.items[0].id;
    await expect(receiveShipment(ctx, id, { items: [{ itemId, quantity: 0, lotNumber: "", expiryDate: "" }] })).rejects.toThrow(/cancel the shipment/);
    await updateShipmentStatus(ctx, id, { status: "cancelled" });
    await expect(receiveShipment(ctx, id, { items: [{ itemId, quantity: 5, lotNumber: "A", expiryDate: day(10) }] })).rejects.toThrow(/cancelled/);
    expect(await onHand(ctx, amox)).toBe(0);
  });
});

describe("inventory_counts view", () => {
  it("adds up stock and flags products running low", async () => {
    const ctx = await newPharmacy("counts@example.com");
    const productId = await createProduct(ctx, parseProductInput({ name: "Metformin", pack_size: "1", reorder_level: "50" }));
    const row = await one<{ on_hand: number; running_low: boolean }>("SELECT on_hand, running_low FROM inventory_counts WHERE product_id = $1", [productId]);
    expect(row).toEqual({ on_hand: 0, running_low: true });
  });
});
