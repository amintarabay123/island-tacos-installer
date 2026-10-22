---
name: Z-out payment categories
description: User wants Online payments as a separate Z-out category.
---

Keep an “Online payments” category alongside Cash, Card, and ATH Mobile in Island Tacos Z-out reports and the regular Admin Reports screen and exports.

**Why:** The user explicitly requested this separation for reconciliation and clarified that they expected it in both the Z-out and regular Reports, not just the shift-close printout.

**How to apply:** Keep online collections distinct from in-store tenders without double-counting them in totals.

Order origin is not payment collection location. Online-origin orders paid at the counter belong under Card or ATH Mobile, not Online payments. Use recorded gateway approval evidence; a created gateway session alone is insufficient. Do not infer historical collection when evidence is missing.

**Why:** The user compared two PlaceToPay approval emails totaling $32 against a report showing $529 online. Source-based bucketing cannot reconcile gateway collections.

**How to apply:** Preserve underlying payment records and overall sales totals when correcting category presentation. Match cross-database evidence by confirmation code, not cloud numeric IDs.
