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
          // during sync and make an old order look recent again.
          gt(ordersTable.createdAt, maxAge),
        )
      );

    let sent = 0;
    for (const order of staleOrders) {
      // Claim before sending so concurrent autoscale instances cannot both
      // select and message the same order.
      const claimTime = new Date();
      const [claimed] = await db
        .update(ordersTable)
        .set({ waReminderSentAt: claimTime, updatedAt: order.updatedAt })
        .where(
          and(
            eq(ordersTable.id, order.id),
            eq(ordersTable.status, "ready"),
            eq(ordersTable.paymentStatus, "pending"),
            isNull(ordersTable.waReminderSentAt),
            eq(ordersTable.updatedAt, order.updatedAt),
          )
        )
        .returning({ id: ordersTable.id });
      if (!claimed) continue;

      logger.info({ orderId: order.id, code: order.confirmationCode }, "[reminders] sending pickup reminder");

      const ok = await sendOrderReminderWhatsApp(order).catch((err) => {
        logger.error({ err: err?.message, orderId: order.id }, "[reminders] WhatsApp send failed");
        return false;
      });

      if (ok) {
        // Touch updatedAt only after Meta accepts the send.
        await db
          .update(ordersTable)
          .set({ waReminderSentAt: claimTime })
          .where(eq(ordersTable.id, order.id));
        sent++;
      } else {
        // Release the claim so a genuine transient Meta failure can retry.
        const [released] = await db
          .update(ordersTable)
          .set({ waReminderSentAt: null, updatedAt: order.updatedAt })
          .where(
            and(
              eq(ordersTable.id, order.id),
              eq(ordersTable.waReminderSentAt, claimTime),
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
  if (process.env.SYNC_TARGET_URL) {
    logger.info("[reminders] pickup reminder job disabled in local sync mode (cloud-owned)");
    return;
  }

  // At-most-once is intentional across process crashes. Retrying an ambiguous
  // send can duplicate the customer's reminder.

  // Run once shortly after startup, then every 10 minutes
  setTimeout(() => {
    checkAndSendReminders();
    setInterval(checkAndSendReminders, POLL_INTERVAL_MS);
  }, 60_000); // wait 1 min after boot before first check

  logger.info("[reminders] pickup reminder job started (60min threshold, 10min poll)");
}
