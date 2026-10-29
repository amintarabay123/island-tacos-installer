# WhatsApp closing reports

## Activation

1. Wait for `island_tacos_shift_close` to be approved in the Island Tacos WhatsApp business account.
2. Publish the API/frontend update to the cloud, then update the shop mini PC.
3. On the **local** admin, open Settings → WhatsApp closing reports.
4. Check the recipient and choose the exact approved language: English is `en`; English (US) is `en_US`.
5. Confirm template approval, enable sending, and save.

Sending is disabled by default. Enabling also releases reports saved while paused.
Pending reports use the latest saved recipient/language. Already accepted reports are never automatically resent.

## Operation and boundaries

The updated POS sends the exact report lines built by its existing Z-out formatter with the closing request.
Those same captured lines are used by Print Z-Report after closing. No new financial calculations are introduced.
The report is staged on the mini PC before the sales-database close. The worker checks that the shift is closed before sending.
Old clients that do not include the snapshot can still close, but the response warns that no WhatsApp report was queued.

The durable SQLite queue is `local-install/shift-whatsapp.sqlite` (including any WAL/SHM sidecars).
It is separate from the sales database and excluded from Git/deployment files. Do not delete it during updates or backups.
The local feature requires Windows and the existing `SYNC_TARGET_URL`/`SYNC_SECRET` connection.
Node's built-in SQLite support is required (Node 22.5+; the existing monitor uses it).

The cloud relay authenticates the existing sync connection and uses the cloud's existing WhatsApp credentials.
PDF bytes are uploaded directly to Meta as document media; no public report URL or local incoming port is required.
There is no change to receipt printer configuration, payment processing, or order sync.

## Delivery status

- **Paused:** sending disabled; snapshots remain saved.
- **Staged/queued/retry:** waiting for closure, sending, or a safe retry.
- **Accepted:** Meta accepted the message, not proof of delivery or reading.
- **Failed:** definite rejection or exhausted safe retries; check approval, language and recipient.
- **Review:** uncertain send outcome or stale snapshot. Check WhatsApp and the report before explicitly retrying.

Offline preflight checks retry automatically. A connection interruption during the actual send can happen after
Meta accepts the message, so it is not retried blindly. Admin Settings offers a manual retry with a duplicate warning.
A process restart during sending also moves the job to review. Reprinting or repeating a successful close does not resend.

End-to-end delivery must be checked after approval and deployment using one actual closing; development checks
must not send messages or close real shifts.
