import { Shipment } from "@/models/Shipment";
import { FREIGHT_META, SHIPMENT_STATUSES, type FreightType, type ShipmentStatus } from "@/lib/freight";
import { round2 } from "@/lib/profit";
import { cleanVariants, sumVariants, cleanLinks } from "@/models/Product";

const OBJECT_ID = /^[0-9a-f]{24}$/i;

export type ShipmentItemInput = {
  productId?: string | null;
  name?: unknown;
  imageUrl?: unknown;
  images?: unknown;
  link1688?: unknown;
  links1688?: unknown;
  trackingNumber?: unknown;
  qty?: unknown;
  variants?: unknown;
  costPrice?: unknown;
  sellingPrice?: unknown;
  brand?: unknown;
  category?: unknown;
  minStock?: unknown;
  description?: unknown;
  note?: unknown;
  received?: unknown;
  receivedAt?: unknown;
  stockBefore?: unknown;
  costBefore?: unknown;
  costAfter?: unknown;
};

const numberOrNull = (v: unknown) =>
  v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v);

// Per-type sequential numbering: AIR-0001 / SEA-0001, independent counters.
export async function nextShipmentNumber(freightType: FreightType) {
  const count = await Shipment.countDocuments({ freightType });
  return `${FREIGHT_META[freightType].prefix}-${String(count + 1).padStart(4, "0")}`;
}

// Like nextShipmentNumber, but guaranteed free — used when transferring a
// shipment between freights, where gaps from earlier deletes/transfers could
// otherwise collide with the unique number index.
export async function nextFreeShipmentNumber(freightType: FreightType) {
  const prefix = FREIGHT_META[freightType].prefix;
  let n = (await Shipment.countDocuments({ freightType })) + 1;
  // Walk forward past any already-used number (handles gaps).
  // eslint-disable-next-line no-await-in-loop
  while (await Shipment.exists({ number: `${prefix}-${String(n).padStart(4, "0")}` })) {
    n += 1;
  }
  return `${prefix}-${String(n).padStart(4, "0")}`;
}

export function shapeShipmentPayload(body: Record<string, unknown>) {
  const rawItems = Array.isArray(body.items) ? (body.items as ShipmentItemInput[]) : [];
  const items = rawItems
    .map((i) => {
      const pid = String(i.productId ?? "");
      const variants = cleanVariants(i.variants);
      const links1688 = cleanLinks(i.links1688, i.link1688);
      // Clean the photo list: trim, drop blanks, de-duplicate. Fall back to the
      // legacy single imageUrl so older payloads keep working.
      const rawImages = Array.isArray(i.images)
        ? i.images.map((x) => String(x ?? "").trim()).filter(Boolean)
        : [];
      const single = String(i.imageUrl ?? "").trim();
      const images = [...new Set(rawImages.length ? rawImages : single ? [single] : [])];
      // With variants, the line qty is their sum; otherwise the typed qty.
      const qty =
        variants.length > 0
          ? Math.max(1, sumVariants(variants))
          : Math.max(1, Math.floor(Number(i.qty) || 1));
      const costPrice = Math.max(0, Number(i.costPrice) || 0);
      const sellingPrice = Math.max(0, Number(i.sellingPrice) || 0);
      const received = i.received === true;
      return {
        productId: OBJECT_ID.test(pid) ? pid : null,
        name: String(i.name ?? "").trim(),
        imageUrl: images[0] ?? "",
        images,
        link1688: links1688[0] ?? "",
        links1688,
        trackingNumber: String(i.trackingNumber ?? "").trim(),
        qty,
        variants,
        costPrice,
        sellingPrice,
        brand: String(i.brand ?? "").trim(),
        category: String(i.category ?? "").trim(),
        minStock: Math.max(0, Math.floor(Number(i.minStock) || 5)),
        description: String(i.description ?? "").trim(),
        note: String(i.note ?? "").trim(),
        // Received lines pass through unchanged — the UI locks them, and stock
        // for them has already been moved.
        received,
        receivedAt: received && i.receivedAt ? new Date(String(i.receivedAt)) : null,
        stockBefore: received ? numberOrNull(i.stockBefore) : null,
        costBefore: received ? numberOrNull(i.costBefore) : null,
        costAfter: received ? numberOrNull(i.costAfter) : null,
      };
    })
    .filter((i) => i.name);

  const totalQty = items.reduce((s, i) => s + i.qty, 0);
  const totalCost = round2(items.reduce((s, i) => s + i.costPrice * i.qty, 0));
  const expectedSalesValue = round2(
    items.reduce((s, i) => s + i.sellingPrice * i.qty, 0)
  );

  const status = SHIPMENT_STATUSES.includes(body.status as ShipmentStatus)
    ? (body.status as ShipmentStatus)
    : "preparing";

  return {
    items,
    totalQty,
    totalCost,
    expectedSalesValue,
    // Left out when the form did not send it, so it is never wiped by accident.
    ...(body.transportCost === undefined
      ? {}
      : { transportCost: round2(Math.max(0, Number(body.transportCost) || 0)) }),
    status,
    name: String(body.name ?? "").trim(),
    cargo: String(body.cargo ?? "").trim(),
    trackingNumber: String(body.trackingNumber ?? "").trim(),
    shippingDate: String(body.shippingDate ?? "").trim(),
    expectedArrival: String(body.expectedArrival ?? "").trim(),
    notes: String(body.notes ?? ""),
  };
}
