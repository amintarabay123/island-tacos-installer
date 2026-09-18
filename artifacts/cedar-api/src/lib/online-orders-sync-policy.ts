export type ExistingOrderSyncState = {
  paymentStatus: string;
  scheduledPickupAt: Date | null;
};

/**
 * Cloud-owned fields that may be applied to an order already present locally.
 * Order status and estimatedReadyAt are intentionally absent: staff owns both
 * after the initial import.
 */
export function getExistingOrderCloudUpdates(
  local: ExistingOrderSyncState,
  cloud: Record<string, unknown>,
): {
  paymentStatus?: "pending" | "paid" | "failed" | "refunded";
  scheduledPickupAt?: Date | null;
} {
  const updates: {
    paymentStatus?: "pending" | "paid" | "failed" | "refunded";
    scheduledPickupAt?: Date | null;
  } = {};
  const cloudPaymentStatus = (cloud.paymentStatus as string) ?? "pending";

  if (local.paymentStatus !== cloudPaymentStatus) {
    updates.paymentStatus = cloudPaymentStatus as "pending" | "paid" | "failed" | "refunded";
  }

  // Presence matters here. Older cloud deployments omit scheduledPickupAt, and
  // omission must not erase a schedule already stored on the receiving server.
  if (Object.prototype.hasOwnProperty.call(cloud, "scheduledPickupAt")) {
    const cloudScheduledPickupAt = cloud.scheduledPickupAt == null
      ? null
      : new Date(cloud.scheduledPickupAt as string);
    if (
      (local.scheduledPickupAt?.getTime() ?? null) !==
      (cloudScheduledPickupAt?.getTime() ?? null)
    ) {
      updates.scheduledPickupAt = cloudScheduledPickupAt;
    }
  }

  return updates;
}