---
name: WhatsApp closing report
description: Exact printed Z-out requirement and safe notification boundaries.
---

The user wants the same Z-out that prints at POS shift closing sent as a WhatsApp PDF, not a separate sales summary.

**Why:** The user explicitly corrected the proposed expanded summary and asked for the existing closing report.

**How to apply:** Reuse the printed report snapshot. Messaging must not block closing or printing. Keep approval and activation separate from building the feature.

Unknown WhatsApp send outcomes must require review instead of blind automatic retries.

**Why:** A timeout or process crash can occur after Meta accepts a message; retrying automatically can duplicate confidential closing reports.

**How to apply:** Retry known pre-send failures, but disclose that Meta acceptance does not prove delivery.
