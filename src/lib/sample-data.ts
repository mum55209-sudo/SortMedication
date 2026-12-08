// "Load sample data": fills a new, empty pharmacy with made-up medications,
// stock, a supplier, patients and prescriptions, so someone trying the app
// (or grading it) can see every page with something on it. All names are
// invented; none of it is a real patient.

import type { Ctx } from "./accounts";
import { logActivity } from "./accounts";
import { one, query } from "./db";
import { todayISO } from "./domain";
import { UserError } from "./errors";
import { createPrescription } from "./prescriptions";
import { savePatient } from "./patients";
import { fillPrescription, importProducts, requireCan, saveSupplier } from "./stock";

const inDays = (days: number) => todayISO(new Date(Date.now() + days * 86_400_000));

const SUPPLIER = "Sample Wholesale Co.";

function products(): Record<string, string>[] {
  const row = (r: Record<string, string>) => ({ supplier: SUPPLIER, category: "rx", pack_size: "1", ...r });
  return [
    row({ name: "Amoxicillin", strength: "500 mg", form: "capsule", ndc: "0093-3109-01", reorder_level: "100", reorder_qty: "500", cost_price: "0.08", sell_price: "0.30", location: "A1", lot_number: "AMX2401", expiry_date: inDays(400), quantity: "600" }),
    row({ name: "Lisinopril", strength: "10 mg", form: "tablet", ndc: "68180-0514-01", reorder_level: "200", reorder_qty: "1000", cost_price: "0.03", sell_price: "0.15", location: "B2", lot_number: "LIS2398", expiry_date: inDays(500), quantity: "150" }),
    row({ name: "Metformin", strength: "500 mg", form: "tablet", ndc: "0378-0234-01", reorder_level: "200", reorder_qty: "1000", cost_price: "0.02", sell_price: "0.12", location: "B4", lot_number: "MET5521", expiry_date: inDays(20), quantity: "300" }),
    row({ name: "Atorvastatin", strength: "20 mg", form: "tablet", ndc: "0093-5057-01", reorder_level: "150", reorder_qty: "500", cost_price: "0.05", sell_price: "0.25", location: "A3", lot_number: "ATV8812", expiry_date: inDays(365), quantity: "450" }),
    row({ name: "Amlodipine", strength: "5 mg", form: "tablet", ndc: "0093-7167-01", reorder_level: "100", reorder_qty: "500", cost_price: "0.03", sell_price: "0.14", location: "A2", lot_number: "AML0007", expiry_date: inDays(-10), quantity: "40" }),
    row({ name: "Omeprazole", strength: "20 mg", form: "capsule", ndc: "62175-0136-37", reorder_level: "100", reorder_qty: "300", cost_price: "0.06", sell_price: "0.28", location: "C1", lot_number: "OME3310", expiry_date: inDays(300), quantity: "250" }),
    row({ name: "Hydrocodone/APAP", strength: "5/325 mg", form: "tablet", ndc: "0406-0123-01", dea_schedule: "II", storage: "locked", reorder_level: "50", reorder_qty: "100", cost_price: "0.20", sell_price: "0.90", location: "Safe", lot_number: "HCA7781", expiry_date: inDays(450), quantity: "120" }),
    row({ name: "Insulin glargine", strength: "100 units/mL", form: "pen", ndc: "0088-2219-05", storage: "fridge", reorder_level: "10", reorder_qty: "20", cost_price: "45.00", sell_price: "95.00", location: "Fridge 1", lot_number: "INS0453", expiry_date: inDays(150), quantity: "6" }),
    row({ name: "Ibuprofen", strength: "200 mg", form: "tablet", ndc: "0904-5853-60", category: "otc", reorder_level: "50", reorder_qty: "200", cost_price: "0.02", sell_price: "0.10", location: "OTC shelf", lot_number: "IBU6602", expiry_date: inDays(700), quantity: "300" }),
  ];
}

export async function hasProducts(ctx: Ctx): Promise<boolean> {
  return Boolean(await one("SELECT 1 FROM products WHERE pharmacy_id = $1 LIMIT 1", [ctx.pharmacy.id]));
}

export async function loadSampleData(ctx: Ctx): Promise<void> {
  requireCan(ctx, "products.edit");
  requireCan(ctx, "stock.receive");
  if (await hasProducts(ctx)) throw new UserError("Sample data can only be added to an empty pharmacy, so it doesn't mix with your real stock.");

  const haveSupplier = await one("SELECT 1 FROM suppliers WHERE pharmacy_id = $1 AND lower(name) = lower($2)", [ctx.pharmacy.id, SUPPLIER]);
  if (!haveSupplier) {
    await saveSupplier(ctx, null, { name: SUPPLIER, contact_name: "Sam Rivera", phone: "555-0100", email: "orders@example.com", account_number: "SAMPLE-001" });
  }
  const result = await importProducts(ctx, products());
  if (result.errors.length) throw new Error(`Sample data didn't import: ${result.errors.join("; ")}`);

  const ids = await query<{ id: string; name: string }>("SELECT id, name FROM products WHERE pharmacy_id = $1", [ctx.pharmacy.id]);
  const idOf = (name: string) => ids.find((p) => p.name === name)!.id;

  const blank = { address: "", insurance_provider: "", insurance_member_id: "", notes: "Sample patient (made up)" };
  const jane = await savePatient(ctx, null, { ...blank, first_name: "Jane", last_name: "Sample", date_of_birth: "1980-04-12", phone: "555-0111", allergies: "Penicillin" });
  const omar = await savePatient(ctx, null, { ...blank, first_name: "Omar", last_name: "Example", date_of_birth: "1955-09-30", phone: "555-0122", allergies: "" });

  const rx = (patientId: string, product: string, rxNumber: string, quantity: number, refills: number, directions: string) =>
    createPrescription(ctx, {
      patientId,
      productId: idOf(product),
      rxNumber,
      prescriberName: "Dr. Alex Demo",
      prescriberPhone: "555-0199",
      directions,
      quantity,
      refillsAllowed: refills,
      dateWritten: inDays(-3),
    });
  const first = await rx(jane, "Lisinopril", "RX-1001", 30, 5, "Take 1 tablet by mouth once daily");
  await rx(omar, "Metformin", "RX-1002", 60, 3, "Take 1 tablet by mouth twice daily with meals");
  await rx(omar, "Atorvastatin", "RX-1003", 30, 2, "Take 1 tablet by mouth at bedtime");
  // One filled, so the dashboard, movements and reports have activity.
  await fillPrescription(ctx, first);

  await logActivity({ query }, ctx.pharmacy.id, ctx.user.id, "Sample data loaded", "Made-up medications, stock, patients and prescriptions");
}
