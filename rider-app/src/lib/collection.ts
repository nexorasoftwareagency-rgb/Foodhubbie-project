import type { RiderOrder } from "@/types";

export type Collection = Pick<RiderOrder, "total" | "totalDue" | "loyaltyTender" | "paymentEntries" | "paymentStatus" | "paymentCollected" | "paidAt">;

// null means staff must reconcile the order. Zero means no collection.
export function collectionDue(order: Collection): number | null {
  if (order.paymentStatus === "Paid") return 0;
  if (order.paymentCollected || order.paidAt || !["","pending","unpaid"].includes((order.paymentStatus || "").toLowerCase())) return null;
  if (Object.values(order.paymentEntries || {}).some(e=>Number(e.amount)!==0)) return null;
  const total = Math.round(order.total * 100);
  const reward = order.loyaltyTender?.amountPaise ?? Math.round((order.loyaltyTender?.amount ?? 0)*100);
  const due = order.totalDue == null ? total - reward : Math.round(order.totalDue * 100);
  if (order.total == null || ![total,reward,due].every(n=>Number.isSafeInteger(n) && n>=0) || due+reward!==total) return null;
  return due/100;
}
