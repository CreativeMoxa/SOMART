// Air & Sea freight share one workflow, distinguished by freightType.
// Client-safe (no DB imports).
import { round2 } from "@/lib/profit";

// Purchase cost  = what the goods cost at the supplier (cost price × qty, summed).
// Transport cost = typed in by hand for the whole freight, then shared equally
//                  over every piece: $100 over 100 pieces adds $1 to each one.
export function freightCosts(freight: {
  items: { qty: number; costPrice: number }[];
  transportCost?: number | null;
}) {
  const totalQty = freight.items.reduce((s, i) => s + (Number(i.qty) || 0), 0);
  const purchaseCost = round2(
    freight.items.reduce((s, i) => s + (Number(i.costPrice) || 0) * (Number(i.qty) || 0), 0)
  );
  const transportCost = round2(Math.max(0, Number(freight.transportCost) || 0));
  return {
    totalQty,
    purchaseCost,
    transportCost,
    transportPerItem: totalQty > 0 ? transportCost / totalQty : 0,
    totalCost: round2(purchaseCost + transportCost),
  };
}

// What one piece really cost: its cost price plus its share of the transport.
export function finalItemCost(costPrice: number, transportPerItem: number) {
  return round2((Number(costPrice) || 0) + transportPerItem);
}

export const FREIGHT_TYPES = ["air", "sea"] as const;
export type FreightType = (typeof FREIGHT_TYPES)[number];

export const FREIGHT_META: Record<
  FreightType,
  { label: string; singular: string; prefix: string; path: string }
> = {
  air: { label: "Air Freight", singular: "Air Freight Shipment", prefix: "AIR", path: "air-freight" },
  sea: { label: "Sea Freight", singular: "Sea Freight Shipment", prefix: "SEA", path: "sea-freight" },
};

export const SHIPMENT_STATUSES = [
  "preparing",
  "shipped",
  "in-transit",
  "arrived",
  "received",
] as const;
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

export const SHIPMENT_STATUS_LABELS: Record<ShipmentStatus, string> = {
  preparing: "Preparing",
  shipped: "Shipped",
  "in-transit": "In Transit",
  arrived: "Arrived",
  received: "Received",
};

export const SHIPMENT_STATUS_COLORS: Record<ShipmentStatus, string> = {
  preparing: "bg-surface text-muted",
  shipped: "bg-sky-500/15 text-sky-500",
  "in-transit": "bg-amber-500/15 text-amber-500",
  arrived: "bg-violet-500/15 text-violet-500",
  received: "bg-emerald-500/15 text-emerald-500",
};
