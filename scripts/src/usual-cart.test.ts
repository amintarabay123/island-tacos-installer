import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";

const source = readFileSync(resolve(process.cwd(), "../artifacts/island-tacos/src/lib/cart-context.tsx"), "utf8");
const helpers = source.slice(source.indexOf("export function cartLineKey"), source.indexOf("export interface CartItem"));
const actions = source.slice(source.indexOf("  const addItem ="), source.indexOf("  const clearCart ="));
function cart(initial: any[] = []) {
  let state = initial;
  const api = runInNewContext(stripTypeScriptTypes(
    `${helpers.replace(/export /g, "")}\n${actions}\n({addItem,removeItem,updateQuantity,getCartLineKey})`,
  ), { setItems: (fn: (prev: any[]) => any[]) => { state = fn(state); } });
  return { ...api, items: () => state };
}
const cheese = { modifierId: "m", optionId: "cheese", name: "Extra cheese", price: 1 };
const onion = { modifierId: "m", optionId: "no-onion", name: "No onions", price: 0 };
const item = { id: 1, name: "Burrito", price: 10 };

describe("Usual order cart fidelity", () => {
  it("keeps different instructions and modifier quantities on distinct lines", () => {
    const c = cart();
    c.addItem(item, 1, "No sour cream", [cheese, onion]);
    c.addItem(item, 2, "Extra sour cream", [cheese, onion]);
    c.addItem(item, 1, "No sour cream", [cheese, cheese, onion]);
    expect(c.items()).toHaveLength(3);
  });
  it("merges exact configurations and refreshes current prices", () => {
    const c = cart();
    c.addItem(item, 1, "No sour cream", [cheese, onion]);
    c.addItem({ ...item, price: 12 }, 2, "No sour cream", [onion, { ...cheese, price: 2 }]);
    expect(c.items()).toHaveLength(1);
    expect(c.items()[0].quantity).toBe(3);
    expect(c.items()[0].menuItem.price).toBe(12);
    expect(c.items()[0].modifierSelections.find((m: any) => m.optionId === "cheese").price).toBe(2);
  });
  it("updates and removes only the selected configuration", () => {
    const c = cart();
    c.addItem(item, 1, "No sour cream", [onion]);
    c.addItem(item, 2, "Extra sour cream", [onion]);
    const first = c.getCartLineKey(c.items()[0]);
    c.updateQuantity(1, 4, first);
    expect(c.items().map((i: any) => i.quantity)).toEqual([4, 2]);
    c.removeItem(1, first);
    expect(c.items()).toHaveLength(1);
    expect(c.items()[0].notes).toBe("Extra sour cream");
  });
  it("zero quantity removes only the target line", () => {
    const c = cart();
    c.addItem(item, 1, "", [onion]);
    c.addItem(item, 1, "", [cheese]);
    c.updateQuantity(1, 0, c.getCartLineKey(c.items()[0]));
    expect(c.items()).toHaveLength(1);
    expect(c.items()[0].modifierSelections[0].optionId).toBe("cheese");
  });
});
