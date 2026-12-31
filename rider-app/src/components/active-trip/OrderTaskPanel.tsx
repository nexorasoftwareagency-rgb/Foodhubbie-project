import { collectionDue } from "@/lib/collection";
import { useState } from "react";
import { useLocation as useWouterLocation } from "wouter";
import { useAuth } from "@/hooks/useAuth";
import { useRiderContext } from "@/contexts/RiderContext";
import { useLocationContext } from "@/contexts/LocationContext";
import { useGeolocation } from "@/hooks/useGeolocation";
import { useProximity } from "@/hooks/useProximity";
import { TaskCard } from "@/components/active-trip/TaskCard";
import { VerificationModal } from "@/components/modals/VerificationModal";
import { OTPSheet } from "@/components/modals/OTPSheet";
import { PaymentSheet } from "@/components/modals/PaymentSheet";
import { SuccessOverlay } from "@/components/modals/SuccessOverlay";
import {
  markReachedOutlet,
  confirmPickup,
  markReachedDrop,
  verifyOtp as verifyOtpService,
  resendOtp as resendOtpService,
  getOrderOTP,
  completeDelivery,
  ProximityError,
} from "@/services/orderService";
import { logRiderError } from "@/services/auditService";
import { enqueueOfflineAction } from "@/components/shared/OfflineQueue";
import { toast } from "@/hooks/use-toast";
import type { ActiveOrder } from "@/hooks/useActiveOrder";

export function OrderTaskPanel({ order }: { order: ActiveOrder }) {
  const due = collectionDue(order);
  const { user } = useAuth();
  const { rider } = useRiderContext();
  const { location } = useLocationContext();
  const { requestPosition } = useGeolocation();
  const { distanceKm, proximityOk, gated } = useProximity(order);
  const [, navigate] = useWouterLocation();

  const [sliderLoading, setSliderLoading] = useState(false);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [verifyLoading, setVerifyLoading] = useState(false);
  const [otpOpen, setOtpOpen] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [payLoading, setPayLoading] = useState(false);
  const [successOpen, setSuccessOpen] = useState(false);
  const [verifiedBy, setVerifiedBy] = useState<"OTP" | "ADMIN_FALLBACK">("OTP");

  const step = order.step;

  const target = gated
    ? { label: order.outletName, address: `${order.outletName} outlet`, lat: order.outletLat, lng: order.outletLng, phone: undefined }
    : {
        label: order.customerName || "Customer",
        address: order.address,
        lat: order.lat,
        lng: order.lng,
        phone: order.customerPhone || order.phone,
      };

  async function resolvePosition(): Promise<{ lat: number; lng: number; accuracy?: number }> {
    if (location) return location;
    try {
      return await requestPosition();
    } catch {
      throw new Error("Could not read your location. Enable GPS and try again.");
    }
  }

  async function handleSlideComplete() {
    if (sliderLoading) return;
    setSliderLoading(true);
    try {
      if (!navigator.onLine) {
        if (step === 0) {
          enqueueOfflineAction("REACHED_OUTLET", {
            outlet: order.outlet,
            orderId: order.id,
            outletLat: order.outletLat,
            outletLng: order.outletLng,
          });
          toast.warning("You're offline", { description: "This will sync automatically once you're back online." });
        } else if (step === 1) {
          setVerifyOpen(true);
        } else if (step === 2) {
          enqueueOfflineAction("UPDATE_STATUS", {
            subtype: "reachedDrop",
            outlet: order.outlet,
            orderId: order.id,
            customerPhone: order.customerPhone || order.phone,
          });
          toast.warning("You're offline", { description: "This will sync automatically once you're back online." });
        }
        return;
      }

      if (step === 0) {
        const pos = await resolvePosition();
        await markReachedOutlet({
          outlet: order.outlet,
          orderId: order.id,
          riderLat: pos.lat,
          riderLng: pos.lng,
          accuracy: pos.accuracy,
          outletLat: order.outletLat,
          outletLng: order.outletLng,
        });
        toast.success("Arrived at outlet");
      } else if (step === 1) {
        setVerifyOpen(true);
      } else if (step === 2) {
        await markReachedDrop({
          outlet: order.outlet,
          orderId: order.id,
          customerPhone: order.customerPhone || order.phone,
        });
        toast.success("Reached drop location", { description: "Customer notified via WhatsApp." });
        setOtpOpen(true);
      }
    } catch (err) {
      if (err instanceof ProximityError) {
        toast.error("Too far away", { description: err.message });
      } else {
        toast.error((err as Error)?.message || "Action failed. Please try again.");
        if (user?.uid) logRiderError(user.uid, `ActiveTripView.step${step}`, err);
      }
      throw err; // let SlideToAction reset the slider for retry
    } finally {
      setSliderLoading(false);
    }
  }

  async function handleConfirmPickup() {
    setVerifyLoading(true);
    try {
      if (!navigator.onLine) {
        enqueueOfflineAction("UPDATE_STATUS", {
          subtype: "confirmPickup",
          outlet: order.outlet,
          orderId: order.id,
          outletLat: order.outletLat,
          outletLng: order.outletLng,
          riderPhone: rider?.phone || "",
          customerPhone: order.customerPhone || order.phone,
          riderUid: user?.uid,
        });
        toast.warning("You're offline", { description: "Pickup will be confirmed automatically once you're back online." });
        setVerifyOpen(false);
        return;
      }
      const pos = await resolvePosition();
      await confirmPickup({
        outlet: order.outlet,
        orderId: order.id,
        riderLat: pos.lat,
        riderLng: pos.lng,
        accuracy: pos.accuracy,
        outletLat: order.outletLat,
        outletLng: order.outletLng,
        riderPhone: rider?.phone || "",
        customerPhone: order.customerPhone || order.phone,
        riderUid: user?.uid,
      });
      toast.success("Order picked up!", { description: "Navigate to the customer now." });
      setVerifyOpen(false);
    } catch (err) {
      if (err instanceof ProximityError) {
        toast.error("Too far from outlet", { description: err.message });
      } else {
        toast.error((err as Error)?.message || "Could not confirm pickup.");
        if (user?.uid) logRiderError(user.uid, "ActiveTripView.confirmPickup", err);
      }
    } finally {
      setVerifyLoading(false);
    }
  }

  async function handleVerifyOtp(code: string) {
    try {
      // OTP is stripped from UI-bound orders — fetch it from Firebase for
      // server-side comparison only. Rider never sees the raw OTP value.
      const actualOtp = await getOrderOTP({ outlet: order.outlet, orderId: order.id });
      const result = await verifyOtpService({
        outlet: order.outlet,
        orderId: order.id,
        enteredOtp: code,
        actualOtp: actualOtp ?? "",
        backupCode: order.backupCode,
      });
      if (result.success) {
        setVerifiedBy(result.verifiedBy);
        setOtpOpen(false);
        // Already paid online → skip the payment sheet entirely so the rider
        // can't flip the recorded method to CASH (Admin settlement reads it).
        if (due === 0) {
          await finishPayment(order.paymentMethod ?? "UPI", result.verifiedBy);
        } else {
          setPayOpen(true);
        }
      }
      return result;
    } catch (err) {
      toast.error("OTP verification failed. Please try again.");
      if (user?.uid) logRiderError(user.uid, "ActiveTripView.verifyOtp", err);
      return { success: false };
    }
  }

  async function handleResendOtp() {
    await resendOtpService({ outlet: order.outlet, orderId: order.id });
  }

async function handleEmergencyOverride() {
    if (!order.backupCode) {
      toast.error("No backup code configured for this outlet.");
      return;
    }
    try {
      const actualOtp = await getOrderOTP({ outlet: order.outlet, orderId: order.id });
      const result = await verifyOtpService({
        outlet: order.outlet,
        orderId: order.id,
        enteredOtp: order.backupCode,
        actualOtp: actualOtp ?? "",
        backupCode: order.backupCode,
      });
      if (result.success) {
        setVerifiedBy("ADMIN_FALLBACK");
        setOtpOpen(false);
        if (due === 0) {
          void finishPayment(order.paymentMethod ?? "UPI", "ADMIN_FALLBACK");
        } else {
          setPayOpen(true);
        }
        toast.warning("Emergency override used", { description: "This is logged for audit." });
      }
    } catch (err) {
      toast.error("Emergency override failed");
      if (user?.uid) logRiderError(user.uid, "ActiveTripView.emergencyOverride", err);
    }
  }

  async function finishPayment(method: "CASH" | "UPI" | "CARD", via?: "OTP" | "ADMIN_FALLBACK") {
    if (!user?.uid) return;
    setPayLoading(true);
    try {
      await completeDelivery({
        outlet: order.outlet,
        orderId: order.id,
        riderId: user.uid,
        deliveryFee: order.deliveryFee,
        paymentMethod: method,
        expectedDue: due,
        verifiedBy: via ?? verifiedBy,
      });
      setPayOpen(false);
      setSuccessOpen(true);
    } catch (err) {
      toast.error("Could not complete delivery. Please try again.");
      if (user?.uid) logRiderError(user.uid, "ActiveTripView.completeDelivery", err);
    } finally {
      setPayLoading(false);
    }
  }

  const handleConfirmPayment = (method: "CASH" | "UPI") => finishPayment(method);

  const sliderLabel = step === 0 ? "SLIDE TO REACH OUTLET" : step === 1 ? "SLIDE TO PICK UP" : "SLIDE TO REACH CUSTOMER";

  return (
    <>
      <TaskCard
        order={order}
        step={step}
        targetLabel={target.label}
        targetAddress={target.address}
        distanceKm={distanceKm}
        proximityOk={proximityOk}
        sliderLabel={sliderLabel}
        sliderLocked={step >= 3}
        sliderLoading={sliderLoading}
        onSlideComplete={handleSlideComplete}
        onReopenOtp={() => setOtpOpen(true)}
        contactPhone={target.phone}
        destLat={target.lat}
        destLng={target.lng}
      />

      <VerificationModal open={verifyOpen} onOpenChange={setVerifyOpen} items={order.items} onConfirm={handleConfirmPickup} loading={verifyLoading} />
      <OTPSheet
        open={otpOpen}
        onOpenChange={setOtpOpen}
        outlet={order.outlet}
        orderId={order.id}
        onVerify={handleVerifyOtp}
        onResend={handleResendOtp}
        onLater={() => setOtpOpen(false)}
        onEmergencyOverride={handleEmergencyOverride}
        isAdmin={rider?.isAdmin}
      />
      <PaymentSheet open={payOpen} onOpenChange={setPayOpen} total={due} onConfirm={handleConfirmPayment} loading={payLoading} />
      <SuccessOverlay
        open={successOpen}
        orderId={order.id}
        earnedAmount={order.deliveryFee}
        onClose={() => {
          setSuccessOpen(false);
          navigate("/dashboard");
        }}
      />
    </>
  );
}
