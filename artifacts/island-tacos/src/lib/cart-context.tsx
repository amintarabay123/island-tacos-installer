import { createContext, useContext, useState, useEffect, ReactNode } from "react";
import type { MenuItem } from "@workspace/api-client-react";

export interface ModifierSelection {
  modifierId: string;
  optionId: string;
  name: string;
  price: number;
}

/** Stable identity of a cart line: item id + sorted modifier ids (duplicates kept as counts) + normalized notes. */
export function cartLineKey(menuItemId: number, modifierSelections?: ModifierSelection[], notes?: string): string {
  const counts: Record<string, number> = {};
  for (const m of modifierSelections ?? []) {
    const k = `${m.modifierId}:${m.optionId}`;
    counts[k] = (counts[k] ?? 0) + 1;
  }
  const mods = Object.keys(counts).sort().map(k => `${k}x${counts[k]}`);
  const n = (notes ?? "").trim().replace(/\s+/g, " ");
  return JSON.stringify([menuItemId, mods, n]);
}

export function getCartLineKey(i: CartItem): string {
  return cartLineKey(i.menuItem.id, i.modifierSelections, i.notes);
}

export interface CartItem {
  menuItem: MenuItem;
  quantity: number;
  notes?: string;
  modifierSelections?: ModifierSelection[];
}

interface CartContextType {
  items: CartItem[];
  addItem: (item: MenuItem, quantity: number, notes?: string, modifierSelections?: ModifierSelection[]) => void;
  /** Without lineKey, removes every line for the item (legacy behavior). */
  removeItem: (menuItemId: number, lineKey?: string) => void;
  /** Without lineKey, updates every line for the item (legacy behavior). */
  updateQuantity: (menuItemId: number, quantity: number, lineKey?: string) => void;
  clearCart: () => void;
  subtotal: number;
  tax: number;
  deliveryFee: number;
  total: number;
}

const CartContext = createContext<CartContextType | undefined>(undefined);

export function CartProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<CartItem[]>(() => {
    try {
      const stored = localStorage.getItem("island_tacos_cart");
      return stored ? JSON.parse(stored) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    localStorage.setItem("island_tacos_cart", JSON.stringify(items));
  }, [items]);

  const addItem = (menuItem: MenuItem, quantity: number, notes?: string, modifierSelections?: ModifierSelection[]) => {
    setItems((prev) => {
      const key = cartLineKey(menuItem.id, modifierSelections, notes);
      if (prev.some(i => getCartLineKey(i) === key)) {
        return prev.map(i => (getCartLineKey(i) === key
          ? { ...i, menuItem, modifierSelections, quantity: i.quantity + quantity }
          : i));
      }
      return [...prev, { menuItem, quantity, notes, modifierSelections }];
    });
  };

  const matches = (i: CartItem, menuItemId: number, lineKey?: string) =>
    i.menuItem.id === menuItemId && (lineKey === undefined || getCartLineKey(i) === lineKey);

  const removeItem = (menuItemId: number, lineKey?: string) => {
    setItems((prev) => prev.filter((i) => !matches(i, menuItemId, lineKey)));
  };

  const updateQuantity = (menuItemId: number, quantity: number, lineKey?: string) => {
    if (quantity <= 0) {
      removeItem(menuItemId, lineKey);
      return;
    }
    setItems((prev) =>
      prev.map((i) =>
        matches(i, menuItemId, lineKey) ? { ...i, quantity } : i
      )
    );
  };

  const clearCart = () => setItems([]);

  const subtotal = items.reduce((sum, item) => {
    const modExtra = (item.modifierSelections ?? []).reduce((s, m) => s + m.price, 0);
    return sum + (item.menuItem.price + modExtra) * item.quantity;
  }, 0);
  const tax = 0;
  const deliveryFee = 0;
  const total = subtotal + tax + deliveryFee;

  return (
    <CartContext.Provider
      value={{
        items,
        addItem,
        removeItem,
        updateQuantity,
        clearCart,
        subtotal,
        tax,
        deliveryFee,
        total,
      }}
    >
      {children}
    </CartContext.Provider>
  );
}

export function useCart() {
  const context = useContext(CartContext);
  if (context === undefined) {
    throw new Error("useCart must be used within a CartProvider");
  }
  return context;
}
