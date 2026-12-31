// === src/components/active-trip/BillingSummary.tsx ===
import { formatCurrency } from "@/lib/utils";
import { collectionDue, type Collection } from "@/lib/collection";
import type { RiderOrder } from "@/types";

export function BillingSummary({ order }: { order: Collection & Pick<RiderOrder, "subtotal" | "discountAmount" | "deliveryFee" | "total"> }) {
  const due = collectionDue(order);
  return (
    <div className="border-y border-dashed border-border py-3 my-3">
      <div className="flex justify-between text-[12px] text-muted-foreground mb-1.5">
        <span>Subtotal</span>
        <span>{formatCurrency(order.subtotal,{decimals:true})}</span>
      </div>
      {!!order.discountAmount && (
        <div className="flex justify-between text-[12px] text-muted-foreground mb-1.5">
          <span>Discount</span>
          <span>-{formatCurrency(order.discountAmount,{decimals:true})}</span>
        </div>
      )}
      <div className="flex justify-between text-[12px] text-muted-foreground mb-1.5">
        <span>Delivery Fee</span>
        <span>{formatCurrency(order.deliveryFee,{decimals:true})}</span>
      </div>
      <div className="flex justify-between text-[14.5px] font-extrabold mt-2">
        <span>Bill total</span>
        <span>{formatCurrency(order.total,{decimals:true})}</span>
      </div>
      <div className="flex justify-between font-bold mt-2">
        <span>{due===null ? "Check with outlet" : due===0 ? "No collection" : "Total to collect"}</span>
        <span>{due===null ? "On hold" : formatCurrency(due,{decimals:true})}</span>
      </div>
    </div>
  );
}
