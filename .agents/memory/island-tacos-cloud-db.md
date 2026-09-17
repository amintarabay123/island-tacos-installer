---
name: Island Tacos production menu diagnosis
description: Do not confuse an empty development database with the live storefront database.
---

## Rule

Never assume the live Island Tacos cloud database is empty or schema-only. Check the production database and anonymous live API separately from development and the mini PC.

**Why:** The older “cloud is always empty” assumption was disproved by production checks on 2026-09-17. A blank storefront during that investigation was a database endpoint failure, not missing menu data. Treating it as an empty database could prompt an unsafe menu replacement.

**How to apply:** Inspect live API status codes and production logs before considering data restoration. Distinguish a failed menu request from a successful empty response; never seed or replace the production menu merely because the storefront looks empty.
