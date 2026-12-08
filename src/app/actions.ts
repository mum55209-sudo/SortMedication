"use server";

// Everything a form can ask the server to do. Each action checks who is
// logged in, does the work, and either sends the browser to the next page or
// returns an error message for the form to show.

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  addBranch,
  addStaff,
  changeOwnPassword,
  createPharmacyAccount,
  createPharmacyWithGoogle,
  renameBranch,
  resetStaffPassword,
  setSessionBranch,
  updatePharmacy,
  updateStaff,
  verifyLogin,
} from "@/lib/accounts";
import { parseCsv } from "@/lib/csv";
import { explainDatabaseError } from "@/lib/db";
import { loadSampleData } from "@/lib/sample-data";
import { can, type MovementType } from "@/lib/domain";
import { toActionError, UserError, type ActionResult } from "@/lib/errors";
import { cookies, headers } from "next/headers";
import { createCheckout, createEmbeddedCheckout, createPortal, stripeConfigured } from "@/lib/billing";
import { endSession, GOOGLE_SIGNUP_COOKIE, requireContext, sessionToken, startSession } from "@/lib/session";
import {
  createProduct,
  importProducts,
  parseProductInput,
  receiveStock,
  saveSupplier,
  setProductArchived,
  fillPrescription,
  transferPrescription,
  stockOut,
  updateProduct,
} from "@/lib/stock";
import { parsePatientInput, savePatient, setPatientRemoved } from "@/lib/patients";
import { cancelPrescription, createPrescription, parsePrescriptionInput } from "@/lib/prescriptions";
import type { FillResult, TransferResult } from "@/lib/stock";
import { createShipment, receiveShipment, updateShipmentStatus, type ShipmentStatus } from "@/lib/shipments";

function text(fd: FormData, name: string): string {
  const value = fd.get(name);
  return typeof value === "string" ? value : "";
}

function fields(fd: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of fd.entries()) if (typeof value === "string") out[key] = value;
  return out;
}

function wholeNumber(value: string): number {
  return value.trim() === "" ? NaN : Number(value);
}

function requireOwner(role: string) {
  if (role !== "owner") throw new UserError("Only the pharmacy owner can change this.");
}

// ---------- Sign up, log in, log out ----------

export async function signupAction(fd: FormData): Promise<ActionResult> {
  try {
    if (text(fd, "agree") !== "yes") throw new UserError("Please tick the box to confirm you understand patient details must be kept private.");
    const { userId } = await createPharmacyAccount({
      pharmacyName: text(fd, "pharmacyName"),
      ownerName: text(fd, "ownerName"),
      email: text(fd, "email"),
      password: text(fd, "password"),
    });
    await startSession(userId);
  } catch (err) {
    const dbProblem = explainDatabaseError(err);
    if (dbProblem) {
      console.error("Sign-up couldn't reach the database", err);
      return { error: `Sign-up isn't working right now. ${dbProblem}` };
    }
    return toActionError(err);
  }
  redirect("/inventory?welcome=1");
}

// The last step of "Sign up with Google".
export async function googleSignupAction(fd: FormData): Promise<ActionResult> {
  try {
    if (text(fd, "agree") !== "yes") throw new UserError("Please tick the box to confirm you understand patient details must be kept private.");
    const jar = await cookies();
    const token = jar.get(GOOGLE_SIGNUP_COOKIE)?.value;
    if (!token) throw new UserError("Your Google sign-up timed out. Please press \"Sign up with Google\" again.");
    const { userId } = await createPharmacyWithGoogle(token, {
      pharmacyName: text(fd, "pharmacyName"),
      ownerName: text(fd, "ownerName"),
    });
    jar.delete(GOOGLE_SIGNUP_COOKIE);
    await startSession(userId);
  } catch (err) {
    return toActionError(err);
  }
  redirect("/inventory?welcome=1");
}

export async function loginAction(fd: FormData): Promise<ActionResult> {
  try {
    const user = await verifyLogin(text(fd, "email"), text(fd, "password"));
    await startSession(user.id);
  } catch (err) {
    const dbProblem = explainDatabaseError(err);
    if (dbProblem) {
      console.error("Sign-in couldn't reach the database", err);
      return { error: `Sign-in isn't working right now. ${dbProblem}` };
    }
    return toActionError(err);
  }
  redirect("/inventory");
}

// Fills an empty pharmacy with made-up data (see lib/sample-data.ts).
export async function loadSampleDataAction(): Promise<ActionResult> {
  const ctx = await requireContext();
  try {
    await loadSampleData(ctx);
  } catch (err) {
    return toActionError(err);
  }
  revalidatePath("/", "layout");
  redirect("/dashboard");
}

export async function logoutAction() {
  await endSession();
  redirect("/login");
}

export async function switchBranchAction(fd: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  const token = await sessionToken();
  try {
    await setSessionBranch(token!, ctx, text(fd, "branchId"));
  } catch (err) {
    return toActionError(err);
  }
  revalidatePath("/", "layout");
  redirect("/dashboard");
}

// ---------- Products ----------

export async function createProductAction(fd: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  let id: string;
  try {
    id = await createProduct(ctx, parseProductInput(fields(fd)));
  } catch (err) {
    return toActionError(err);
  }
  redirect(text(fd, "next") === "receive" ? `/receive?product=${id}` : `/products/${id}`);
}

export async function updateProductAction(fd: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  const id = text(fd, "id");
  try {
    await updateProduct(ctx, id, parseProductInput(fields(fd)));
  } catch (err) {
    return toActionError(err);
  }
  redirect(`/products/${id}`);
}

export async function archiveProductAction(fd: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  const id = text(fd, "id");
  try {
    await setProductArchived(ctx, id, text(fd, "archived") === "true");
  } catch (err) {
    return toActionError(err);
  }
  revalidatePath(`/products/${id}`);
}

// ---------- Stock ----------

export async function receiveAction(fd: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  const productId = text(fd, "productId");
  try {
    const amount = wholeNumber(text(fd, "quantity"));
    const packSize = Number(text(fd, "packSize")) || 1;
    const units = text(fd, "unit") === "packs" ? amount * packSize : amount;
    await receiveStock(ctx, {
      productId,
      lotNumber: text(fd, "lotNumber"),
      expiryDate: text(fd, "expiryDate"),
      receivedDate: text(fd, "receivedDate"),
      quantity: units,
      supplierId: text(fd, "supplierId") || null,
      invoice: text(fd, "invoice"),
      note: text(fd, "note"),
    });
  } catch (err) {
    return toActionError(err);
  }
  redirect(`/products/${productId}?done=received`);
}

export async function stockOutAction(fd: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  const productId = text(fd, "productId");
  try {
    const type = text(fd, "type") as MovementType;
    const amount = wholeNumber(text(fd, "quantity"));
    const packSize = Number(text(fd, "packSize")) || 1;
    if (text(fd, "deaSchedule") === "II" && (type === "adjusted" || type === "expired_destroyed") && text(fd, "confirmCii") !== "yes") {
      throw new UserError("This is a Schedule II product. Tick the box to confirm the change has been checked by a pharmacist.");
    }
    await stockOut(ctx, {
      productId,
      batchId: text(fd, "batchId"),
      type,
      quantity: text(fd, "unit") === "packs" ? amount * packSize : amount,
      reference: text(fd, "reference"),
      note: text(fd, "note"),
      targetBranchId: text(fd, "targetBranchId") || undefined,
      patientId: text(fd, "patientId") || null,
      prescriptionId: text(fd, "prescriptionId") || null,
    });
  } catch (err) {
    return toActionError(err);
  }
  const patientId = text(fd, "patientId");
  redirect(patientId ? `/patients/${patientId}?done=dispensed` : `/products/${productId}?done=updated`);
}

export async function importAction(fd: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  try {
    const file = fd.get("file");
    if (!(file instanceof File) || file.size === 0) throw new UserError("Please choose a CSV file.");
    if (file.size > 5_000_000) throw new UserError("That file is too big (over 5 MB).");
    const result = await importProducts(ctx, parseCsv(await file.text()));
    if (result.errors.length) {
      const shown = result.errors.slice(0, 10).join(" · ");
      const more = result.errors.length > 10 ? ` (and ${result.errors.length - 10} more)` : "";
      return { error: `Nothing was imported. Please fix these rows and try again: ${shown}${more}` };
    }
    revalidatePath("/inventory");
    return { message: `Imported ${result.created} new products and ${result.stocked} batches of opening stock.` };
  } catch (err) {
    return toActionError(err);
  }
}

// ---------- Settings ----------

export async function updatePharmacyAction(fd: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  try {
    requireOwner(ctx.user.role);
    await updatePharmacy(ctx, {
      name: text(fd, "name"),
      license_number: text(fd, "license_number"),
      address: text(fd, "address"),
      phone: text(fd, "phone"),
      expiry_warning_days: Number(text(fd, "expiry_warning_days")),
    });
  } catch (err) {
    return toActionError(err);
  }
  revalidatePath("/", "layout");
  return { message: "Saved." };
}

export async function addBranchAction(fd: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  try {
    requireOwner(ctx.user.role);
    await addBranch(ctx, text(fd, "name"), text(fd, "address"));
  } catch (err) {
    return toActionError(err);
  }
  revalidatePath("/", "layout");
  return { message: "Branch added." };
}

export async function renameBranchAction(fd: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  try {
    requireOwner(ctx.user.role);
    await renameBranch(ctx, text(fd, "id"), text(fd, "name"), text(fd, "address"));
  } catch (err) {
    return toActionError(err);
  }
  revalidatePath("/", "layout");
  return { message: "Saved." };
}

export async function addStaffAction(fd: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  try {
    requireOwner(ctx.user.role);
    await addStaff(ctx, { name: text(fd, "name"), email: text(fd, "email"), role: text(fd, "role"), password: text(fd, "password") });
  } catch (err) {
    return toActionError(err);
  }
  revalidatePath("/settings/staff");
  return { message: "Staff login created. Give them their email and temporary password." };
}

export async function updateStaffAction(fd: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  try {
    requireOwner(ctx.user.role);
    await updateStaff(ctx, text(fd, "id"), { role: text(fd, "role"), active: text(fd, "active") === "yes" });
    const password = text(fd, "password");
    if (password) await resetStaffPassword(ctx, text(fd, "id"), password);
  } catch (err) {
    return toActionError(err);
  }
  revalidatePath("/settings/staff");
  return { message: "Saved." };
}

export async function saveSupplierAction(fd: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  try {
    await saveSupplier(ctx, text(fd, "id") || null, fields(fd));
  } catch (err) {
    return toActionError(err);
  }
  revalidatePath("/settings/suppliers");
  return { message: "Supplier saved." };
}

// ---------- Patients ----------

export async function savePatientAction(fd: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  const existing = text(fd, "id") || null;
  let id: string;
  try {
    id = await savePatient(ctx, existing, parsePatientInput(fields(fd)));
  } catch (err) {
    return toActionError(err);
  }
  revalidatePath("/patients");
  if (existing) return { message: "Patient details saved." };
  redirect(`/patients/${id}`);
}

export async function removePatientAction(fd: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  const id = text(fd, "id");
  const removed = text(fd, "removed") === "true";
  try {
    await setPatientRemoved(ctx, id, removed);
  } catch (err) {
    return toActionError(err);
  }
  revalidatePath("/patients");
  revalidatePath(`/patients/${id}`);
  revalidatePath("/prescriptions");
}

// ---------- Prescriptions ----------

function filledMessage(r: FillResult): string {
  const from = r.batches.map((b) => `${b.quantity} from batch ${b.lot}`).join(", ");
  return `Rx ${r.rxNumber} filled: ${r.quantity} units taken out of stock (${from}). ${r.leftInStock} left in stock.`;
}

function revalidateStock(patientId: string) {
  revalidatePath(`/patients/${patientId}`);
  revalidatePath("/prescriptions");
  revalidatePath("/inventory");
  revalidatePath("/dashboard");
  revalidatePath("/products", "layout");
}

// Adds a prescription. With "Fill it now" ticked, it is also filled straight
// away, which takes the medication out of stock.
export async function createPrescriptionAction(fd: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  const patientId = text(fd, "patientId");
  let id: string;
  try {
    id = await createPrescription(ctx, parsePrescriptionInput(fields(fd)));
  } catch (err) {
    return toActionError(err);
  }
  revalidateStock(patientId);
  if (text(fd, "fillNow") !== "yes") return { message: "Prescription added. Press Fill when you hand it to the patient." };
  try {
    return { message: `Prescription added. ${filledMessage(await fillPrescription(ctx, id))}` };
  } catch (err) {
    return { warning: `Prescription added, but not filled yet. ${toActionError(err).error}` };
  }
}

// "Fill" on a prescription: takes the prescribed quantity out of stock,
// soonest-expiring batches first.
export async function fillPrescriptionAction(fd: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  let result: FillResult;
  try {
    result = await fillPrescription(ctx, text(fd, "id"));
  } catch (err) {
    return toActionError(err);
  }
  revalidateStock(text(fd, "patientId"));
  return { message: filledMessage(result) };
}

// The patient moved to another pharmacy: stop the prescription here and,
// if ticked, put its last (not picked up) fill back in stock.
export async function transferPrescriptionAction(fd: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  let result: TransferResult;
  try {
    result = await transferPrescription(ctx, text(fd, "id"), {
      toPharmacy: text(fd, "toPharmacy"),
      putBackLastFill: text(fd, "putBack") === "yes",
    });
  } catch (err) {
    return toActionError(err);
  }
  revalidateStock(text(fd, "patientId"));
  return {
    message: `Rx ${result.rxNumber} transferred out.${result.putBack ? ` ${result.putBack} units put back in stock.` : ""}`,
  };
}

export async function cancelPrescriptionAction(fd: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  try {
    await cancelPrescription(ctx, text(fd, "id"), text(fd, "reason"));
  } catch (err) {
    return toActionError(err);
  }
  revalidatePath("/prescriptions");
  revalidatePath("/patients", "layout");
}

// ---------- Shipments ----------

export async function createShipmentAction(fd: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  try {
    const productIds = fd.getAll("itemProduct").map(String);
    const quantities = fd.getAll("itemQuantity").map(String);
    await createShipment(ctx, {
      supplierId: text(fd, "supplierId") || null,
      reference: text(fd, "reference"),
      expectedDate: text(fd, "expectedDate"),
      note: text(fd, "note"),
      items: productIds.map((productId, i) => ({ productId, quantity: wholeNumber(quantities[i] ?? "") })).filter((i) => i.productId),
    });
  } catch (err) {
    return toActionError(err);
  }
  revalidatePath("/shipments");
  revalidatePath("/dashboard");
  return { message: "Shipment added. You'll be warned here and on the dashboard if it's late." };
}

export async function updateShipmentAction(fd: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  try {
    await updateShipmentStatus(ctx, text(fd, "id"), {
      status: (text(fd, "status") || text(fd, "do")) as ShipmentStatus,
      expectedDate: text(fd, "expectedDate"),
      delayReason: text(fd, "delayReason"),
    });
  } catch (err) {
    return toActionError(err);
  }
  revalidatePath("/shipments");
  revalidatePath("/dashboard");
}

// "It has arrived": marks the shipment arrived and adds what came to stock.
export async function receiveShipmentAction(fd: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  const shipmentId = text(fd, "id");
  try {
    await receiveShipment(ctx, shipmentId, {
      receivedDate: text(fd, "receivedDate"),
      items: fd.getAll("itemId").map(String).map((itemId) => ({
        itemId,
        quantity: wholeNumber(text(fd, `quantity_${itemId}`)),
        lotNumber: text(fd, `lot_${itemId}`),
        expiryDate: text(fd, `expiry_${itemId}`),
      })),
    });
  } catch (err) {
    return toActionError(err);
  }
  revalidatePath("/shipments");
  revalidatePath("/dashboard");
  revalidatePath("/inventory");
  redirect("/shipments");
}

export async function changePasswordAction(fd: FormData): Promise<ActionResult> {
  const ctx = await requireContext();
  try {
    if (text(fd, "next") !== text(fd, "confirm")) throw new UserError("The two new passwords don't match.");
    await changeOwnPassword(ctx, text(fd, "current"), text(fd, "next"));
  } catch (err) {
    return toActionError(err);
  }
  revalidatePath("/settings/account");
  return { message: "Password saved." };
}

// Where Stripe should send the owner back to: APP_URL, or this site's address.
async function siteUrl(): Promise<string> {
  if (process.env.APP_URL) return process.env.APP_URL;
  const h = await headers();
  return `${h.get("x-forwarded-proto") ?? "https"}://${h.get("x-forwarded-host") ?? h.get("host")}`;
}

export async function startSubscriptionAction(): Promise<ActionResult> {
  const ctx = await requireContext();
  if (!can(ctx.user.role, "settings.edit")) return { error: "Only the pharmacy owner can manage the subscription." };
  if (!stripeConfigured()) {
    return { error: "Online payment isn't switched on yet. Please contact us to start your $80/month subscription." };
  }
  let url: string;
  try {
    url = await createCheckout(ctx.pharmacy, ctx.user.email, await siteUrl());
  } catch (err) {
    return toActionError(err);
  }
  redirect(url);
}

// For the embedded card form: returns the client secret of a new checkout.
export async function embeddedCheckoutAction(): Promise<{ clientSecret?: string; error?: string }> {
  const ctx = await requireContext();
  if (!can(ctx.user.role, "settings.edit")) return { error: "Only the pharmacy owner can manage the subscription." };
  if (!stripeConfigured()) return { error: "Online payment isn't switched on yet." };
  try {
    return { clientSecret: await createEmbeddedCheckout(ctx.pharmacy, ctx.user.email, await siteUrl()) };
  } catch (err) {
    return toActionError(err);
  }
}

export async function manageSubscriptionAction(): Promise<ActionResult> {
  const ctx = await requireContext();
  if (!can(ctx.user.role, "settings.edit")) return { error: "Only the pharmacy owner can manage the subscription." };
  if (!stripeConfigured() || !ctx.pharmacy.stripe_customer_id) return { error: "There's no card subscription to manage yet." };
  let url: string;
  try {
    url = await createPortal(ctx.pharmacy.stripe_customer_id, await siteUrl());
  } catch (err) {
    return toActionError(err);
  }
  redirect(url);
}
