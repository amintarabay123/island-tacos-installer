---
name: Online menu visibility ownership
description: How hiddenOnline moves from the restaurant mini PC to the cloud storefront without risking unrelated menu data.
---

# Online menu visibility ownership

The restaurant mini PC is authoritative for `hiddenOnline` changes made in the admin menu. Each change must be pushed local→cloud through a narrowly scoped machine-to-machine operation that updates only that visibility field.

**Why:** Saving the toggle only in the local database leaves the public cloud storefront unchanged. Sending the entire local menu is unsafe because the local snapshot may be older and could overwrite unrelated cloud-side menu changes.

**How to apply:** For Island Tacos menu visibility changes, preserve staff access to hidden items and exclude them from anonymous menu responses and anonymous ordering. Keep Cedar parity separate because Cedar has its own deployment path and an existing live-site task.