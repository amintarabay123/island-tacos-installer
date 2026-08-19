import { db, ordersTable } from "@workspace/db";
import { eq, isNull, lt, gt, and, ne, isNotNull } from "drizzle-orm";
import { sendOrderReminderWhatsApp } from "./whatsapp";
import { logger } from "./logger";

const POLL_INTERVAL_MS   = 10 * 60 * 1000; // 10 minutes
const STALE_THRESHOLD_MS = 60 * 60 * 1000; // 60 minutes — must be ready this long before reminding
const MAX_AGE_MS         = 4 * 60 * 60 * 1000;  // 4 hours — don't remind if order is older than this

async function checkAndSendReminders(): Promise<void> {
  if (process.env.META_WHATSAPP_ENABLED !== "true") return;

  const minAge = new Date(Date.now() - STALE_THRESHOLD_MS); // ready > 60 min ago
  const maxAge = new Date(Date.now() - MAX_AGE_MS);         // ready < 4 h ago

  try {
    const staleOrders = await db
      .select()
      .from(ordersTable)
      .where(
        and(
          eq(ordersTable.status, "ready"),
          eq(ordersTable.paymentStatus, "pending"),
          isNotNull(ordersTable.customerPhone),
          ne(ordersTable.customerPhone, ""),
          isNull(ordersTable.waReminderSentAt),
          lt(ordersTable.updatedAt, minAge),  // ready for at least 60 min
          // Keep the upper bound tied to creation time. `updatedAt` can change
          // during sync and make a day-old order look recent again.
          gt(ordersTable.createdAt, maxAge),
        )
      );

    let sent = 0;
    for (const order of staleOrders) {
      // Claim the order before calling Meta. Production is autoscaled, so more
      // than one API instance can run this job at the same time. Without this
      // conditional update, two instances can both select the same null row
      // and both send a reminder before either stamps it as sent.
      const claimTime = new Date();
      const [claimed] = await db
        .update(ordersTable)
        // Explicitly preserve updatedAt: it is the existing proxy for when the
        // order became ready. A claim must not restart the 60-minute clock.
        .set({ waReminderSentAt: claimTime, updatedAt: order.updatedAt })
        .where(
          and(
            eq(ordersTable.id, order.id),
            eq(ordersTable.status, "ready"),
            eq(ordersTable.paymentStatus, "pending"),
            isNull(ordersTable.waReminderSentAt),
            // Do not overwrite a concurrent order update with the timestamp
            // captured by the earlier SELECT.
            eq(ordersTable.updatedAt, order.updatedAt),
          )
        )
        .returning({ id: ordersTable.id });
      if (!claimed) continue;

      logger.info({ orderId: order.id, code: order.confirmationCode }, "[reminders] sending pickup reminder");

      const msgId = await sendOrderReminderWhatsApp(order).catch((err) => {
        logger.error({ err: err?.message, orderId: order.id }, "[reminders] WhatsApp send failed");
        return false as const;
      });

      if (msgId) {
        // Only stamp after Meta accepted the send — failed sends remain un-stamped for retry.
        // Store the wamid + "sent" status; the status webhook upgrades this to
        // "delivered" or "failed"/"failed_not_whatsapp" when Meta reports back.
        await db
          .update(ordersTable)
          .set({
            waReminderMsgId: typeof msgId === "string" ? msgId : null,
            waReminderStatus: "sent",
          })
          .where(eq(ordersTable.id, order.id));
        sent++;
      } else {
        // Release the claim so a genuine transient Meta failure can retry.
        const [released] = await db
          .update(ordersTable)
          .set({
            waReminderSentAt: null,
            waReminderMsgId: null,
            waReminderStatus: null,
            // Preserve eligibility so a transient failure retries on the next
            // poll rather than waiting another 60 minutes.
            updatedAt: order.updatedAt,
          })
          .where(
            and(
              eq(ordersTable.id, order.id),
              eq(ordersTable.waReminderSentAt, claimTime),
              // If another operation changed the order while Meta was being
              // called, do not roll its newer timestamp back.
              eq(ordersTable.updatedAt, order.updatedAt),
            )
          )
          .returning({ id: ordersTable.id });
        logger.warn(
          { orderId: order.id, code: order.confirmationCode, claimReleased: !!released },
          released
            ? "[reminders] send failed — will retry next poll"
            : "[reminders] send failed after order changed — reminder claim retained",
        );
      }
    }

    if (sent > 0) {
      logger.info({ sent, checked: staleOrders.length }, "[reminders] pickup reminders sent");
    }
  } catch (err) {
    logger.error({ err }, "[reminders] check failed");
  }
}

export function startOrderReminderJob(): void {
  // A local/mini-PC API mirrors online orders from the cloud. The cloud is the
  // sole owner of WhatsApp reminders; running this job locally creates a second
  // sender, while cloud sync can clear its local sent flag and allow repeats.
  if (process.env.SYNC_TARGET_URL) {
    logger.info("[reminders] pickup reminder job disabled in local sync mode (cloud-owned)");
    return;
  }

  // Claims are intentionally at-most-once across process crashes: if Meta
  // accepts a message and the process dies before finalizing the row, retrying
  // could harass the customer with a duplicate. A missing reminder in that
  // rare crash window is safer than sending the same reminder repeatedly.

  // Run once shortly after startup, then every 10 minutes
  setTimeout(() => {
    checkAndSendReminders();
    setInterval(checkAndSendReminders, POLL_INTERVAL_MS);
  }, 60_000); // wait 1 min after boot before first check

  logger.info("[reminders] pickup reminder job started (60min threshold, 10min poll)");
}
