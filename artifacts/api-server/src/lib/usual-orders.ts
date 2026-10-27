import { createHash } from "node:crypto";
import type { MenuItem, Modifier, OrderItem } from "@workspace/db";

type Selection = NonNullable<OrderItem["modifierSelections"]>[number];
export interface UsualHistoryLine {
  orderId: number;
  createdAt: Date;
  menuItemId: number | null;
  menuItemName: string;
  quantity: number;
  notes: string | null;
  modifierSelections: Selection[] | null;
}
export interface LearnedUsual {
  key: string;
  menuItemId: number;
  name: string;
  quantity: number;
  notes: string;
  modifierSelections: Selection[];
  orderCount: number;
  lastOrderedAt: string;
}

/** One vote per distinct order; exact configuration, never historical prices. */
export function learnUsuals(lines: UsualHistoryLine[], now = Date.now()): LearnedUsual[] {
  const groups = new Map<string, { usual: LearnedUsual; orders: Map<number, number> }>();
  for (const line of lines) {
    if (!line.menuItemId || !Number.isInteger(line.quantity) || line.quantity < 1) continue;
    const selections = line.modifierSelections ?? [];
    if (!Array.isArray(selections) || selections.some(s =>
      !s || typeof s.modifierId !== "string" || typeof s.optionId !== "string" || typeof s.name !== "string"
    )) continue; // Legacy malformed data must not become a plain-item suggestion.
    const notes = line.notes?.trim() ?? "";
    const signature = JSON.stringify([
      line.menuItemId, line.quantity, notes,
      selections.map(s => [s.modifierId, s.optionId, s.name]).sort((a, b) =>
        JSON.stringify(a).localeCompare(JSON.stringify(b))),
    ]);
    const key = createHash("sha256").update(signature).digest("hex");
    const time = line.createdAt.getTime();
    if (!Number.isFinite(time)) continue;
    let group = groups.get(key);
    if (!group) {
      group = {
        usual: {
          key, menuItemId: line.menuItemId, name: line.menuItemName, quantity: line.quantity,
          notes, modifierSelections: selections.map(s => ({ ...s })),
          orderCount: 0, lastOrderedAt: line.createdAt.toISOString(),
        },
        orders: new Map(),
      };
      groups.set(key, group);
    }
    group.orders.set(line.orderId, time);
    if (time > Date.parse(group.usual.lastOrderedAt)) group.usual.lastOrderedAt = line.createdAt.toISOString();
  }
  return [...groups.values()]
    .filter(g => g.orders.size >= 2)
    .map(g => ({
      usual: { ...g.usual, orderCount: g.orders.size },
      score: [...g.orders.values()].reduce((sum, time) =>
        sum + Math.pow(0.5, Math.max(0, now - time) / (90 * 86400000)), 0),
    }))
    .sort((a, b) => b.score - a.score ||
      Date.parse(b.usual.lastOrderedAt) - Date.parse(a.usual.lastOrderedAt) ||
      a.usual.key.localeCompare(b.usual.key))
    .slice(0, 3).map(g => g.usual);
}

/** Fail closed if reproducing an exclusion or addition is no longer possible. */
export function resolveUsual(usual: LearnedUsual, item: MenuItem | undefined, modifiers: Modifier[]) {
  const unavailable = (reason: string) => ({
    ...usual, menuItem: null, unavailableReason: reason,
  });
  if (!item || item.hiddenOnline || item.openPrice)
    return unavailable("This item is no longer on the online menu.");
  if (!item.available) return unavailable("This item is currently sold out.");
  if (item.name !== usual.name)
    return unavailable("This menu item has changed. Please review it in the menu.");
  if (!Number.isFinite(Number(item.price)) || Number(item.price) < 0)
    return unavailable("This item's current price is unavailable.");
  const attached = item.loyverseModifierIds ?? [];
  const groups = modifiers.filter(m => attached.includes(m.loyverseId));
  if (groups.length !== new Set(attached).size)
    return unavailable("The modifier choices have changed. Please review this item in the menu.");
  const current: Selection[] = [];
  for (const selected of usual.modifierSelections) {
    const group = groups.find(m => m.loyverseId === selected.modifierId);
    const option = group?.options.find(o => o.id === selected.optionId);
    if (!group || !option || option.name !== selected.name)
      return unavailable(`"${selected.name}" has changed or is no longer offered. No substitutions were made.`);
    if (group.unavailableOptionIds.includes(option.id))
      return unavailable(`"${selected.name}" is currently unavailable. No substitutions were made.`);
    if (!Number.isFinite(Number(option.price)))
      return unavailable(`The price for "${selected.name}" is unavailable.`);
    current.push({ modifierId: group.loyverseId, optionId: option.id, name: option.name, price: Number(option.price) });
  }
  for (const group of groups) {
    const selected = current.filter(s => s.modifierId === group.loyverseId);
    const min = Math.max(group.required ? 1 : 0, group.minSelections);
    if (selected.length < min || (group.maxSelections != null && selected.length > group.maxSelections))
      return unavailable(`The selection rules for "${group.name}" have changed. Please review this item in the menu.`);
    for (const option of group.options) {
      const count = selected.filter(s => s.optionId === option.id).length;
      if (count > (option.allowMultiple ? (option.maxQuantity ?? 1) : 1))
        return unavailable(`The quantity allowed for "${option.name}" has changed. Please review this item in the menu.`);
    }
  }
  return {
    ...usual, modifierSelections: current,
    menuItem: { ...item, price: Number(item.price) },
    unavailableReason: null,
  };
}
