import Link from "next/link";
import { notFound } from "next/navigation";
import { receiveShipmentAction } from "@/app/actions";
import { ActionForm } from "@/components/ActionForm";
import { formatDate } from "@/components/ui";
import { todayISO } from "@/lib/domain";
import { requirePage } from "@/lib/session";
import { getShipment, shipmentTitle } from "@/lib/shipments";

// Check in a shipment that has arrived: confirm how many units came and enter
// the lot number and expiry from each pack. Saving adds it all to stock.
export default async function ReceiveShipmentPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requirePage("stock.receive");
  const { id } = await params;
  const shipment = await getShipment(ctx, id);
  if (!shipment) notFound();
  const today = todayISO();
  const open = shipment.status === "ordered" || shipment.status === "delayed";

  return (
    <>
      <p><Link href="/shipments">← Back to shipments</Link></p>
      <h1>Check in shipment</h1>
      <p className="subtitle">{shipmentTitle(shipment)} · expected {formatDate(shipment.expected_date)}</p>

      {!open ? (
        <div className="card">
          <p className="notice">
            {shipment.status === "arrived"
              ? "This shipment was already checked in, so its stock is already added."
              : "This shipment was cancelled."}
          </p>
        </div>
      ) : (
        <div className="card">
          <p>
            Check each item against the delivery. Change the units if fewer came than were ordered (enter 0 if an item
            didn&apos;t come), and copy the batch (lot) number and expiry date from the pack. When you save, everything
            is added to stock in one go and the shipment is marked arrived.
          </p>
          <ActionForm action={receiveShipmentAction}>
            <input type="hidden" name="id" value={shipment.id} />
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th className="num">Ordered</th>
                    <th className="num">Units received</th>
                    <th>Batch (lot) number</th>
                    <th>Expiry date</th>
                  </tr>
                </thead>
                <tbody>
                  {shipment.items.map((item, n) => (
                    <tr key={item.id}>
                      <td>
                        <input type="hidden" name="itemId" value={item.id} />
                        {item.product_label}
                      </td>
                      <td className="num">{item.quantity}</td>
                      <td className="num">
                        <input
                          name={`quantity_${item.id}`}
                          type="number"
                          min={0}
                          step={1}
                          required
                          defaultValue={item.quantity}
                          aria-label={`Units received of ${item.product_label}`}
                        />
                      </td>
                      <td>
                        <input name={`lot_${item.id}`} autoFocus={n === 0} aria-label={`Lot number for ${item.product_label}`} />
                      </td>
                      <td>
                        <input name={`expiry_${item.id}`} type="date" min={today} aria-label={`Expiry date for ${item.product_label}`} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="fields">
              <label>Received on<input name="receivedDate" type="date" defaultValue={today} max={today} /></label>
            </div>
            <div className="actions">
              <button type="submit">Add to stock</button>
              <Link className="button secondary" href="/shipments">Not now</Link>
            </div>
          </ActionForm>
        </div>
      )}
    </>
  );
}
