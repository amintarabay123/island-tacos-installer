import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

// Execute the production serializer and drawer expressions in isolation:
// no database, server, React hooks, or copied implementation is needed.
function source(artifact: string, file: string): string {
  return readFileSync(resolve(process.cwd(), "../artifacts", artifact, "src", file), "utf8");
}

function evaluate(code: string, context: Record<string, unknown>): any {
  return runInNewContext(stripTypeScriptTypes(code), context);
}

const baseOrder = {
  subtotal: "20.00", tax: "0.00", deliveryFee: "0.00", total: "17.50",
  discountAmount: "2.50", amountTendered: "20.00",
  items: [{ menuItemPrice: "10.00", quantity: 2, subtotal: "20.00" }],
};

for (const [api, web] of [
  ["api-server", "island-tacos"],
  ["cedar-api", "cedar-cafe"],
]) {
  describe(`${web} recent history money`, () => {
    const admin = source(api, "routes/admin.ts");
    const route = admin.slice(admin.indexOf('router.get("/admin/recent-orders"'), admin.indexOf("// Admin —"));
    const serializer = route.slice(route.indexOf("return {"), route.indexOf("\n    })"));
    const serialize = (order: Record<string, unknown>) =>
      evaluate(`(function () { ${serializer} })()`, { order, items: order.items });

    const page = source(web, "pages/admin.tsx");
    const helper = page.slice(page.indexOf("function historyMoney("), page.indexOf("function toBVIDateStr("));
    const drawer = page.slice(page.indexOf("{historyOrder && (() => {"));
    const calculations = drawer.slice(drawer.indexOf("const o = historyOrder;"), drawer.indexOf("const dt ="));
    const totals = drawer.slice(drawer.indexOf("{/* Totals */}"), drawer.indexOf("{/* Payment */}"));
    const expressions = Object.fromEntries(
      ["Subtotal", "Discount", "Total", "Tendered", "Change"].map(label => {
        const match = totals.match(new RegExp(`<span>${label}</span><span>[^{}]*\\{([^{}]+)\\}`));
        if (!match) throw new Error(`Missing ${label} formatting expression in ${web}`);
        return [label, match[1]];
      }),
    );
    const discountCondition = totals.match(/\{(discount[^{}]+) && \(/)![1];
    const tenderCondition = totals.match(/\{(tendered[^{}]+) && \(/)![1];
    const drawerValues = (order: Record<string, unknown>) => evaluate(`
      ${helper}
      (function () {
        ${calculations}
        return {
          discount, tendered, total, subtotal, moneyError,
          showDiscount: ${discountCondition},
          showTendered: ${tenderCondition},
          formatted: moneyError ? null : {
            total: ${expressions.Total},
            subtotal: ${expressions.Subtotal},
            discount: discount != null ? ${expressions.Discount} : null,
            tendered: tendered != null ? ${expressions.Tendered} : null,
            change: tendered != null ? ${expressions.Change} : null,
          },
        };
      })()
    `, { historyOrder: order });

    it("serializes numeric strings, including discount and tender, to numbers", () => {
      const order = serialize(baseOrder);
      expect(order).toMatchObject({
        subtotal: 20, tax: 0, deliveryFee: 0, total: 17.5,
        discountAmount: 2.5, amountTendered: 20,
        items: [{ menuItemPrice: 10, quantity: 2, subtotal: 20 }],
      });
    });

    it.each(["0.00", 0, null])("preserves zero/null tender (%s) and normalizes absent discount", value => {
      const order = serialize({ ...baseOrder, discountAmount: value, amountTendered: value });
      expect(order.discountAmount).toBe(0); // non-null DB field; same default as formatOrder
      expect(order.amountTendered).toBe(value == null ? null : 0);
    });

    it.each([
      ["discount only", "2.50", null, true, false],
      ["tender only", "0.00", "20.00", false, true],
      ["both", "2.50", "20.00", true, true],
      ["neither", null, null, false, false],
      ["zero strings", "0.00", "0.00", false, false],
      ["zero numbers", 0, 0, false, false],
    ])("formats old-server %s responses without throwing", (_name, discount, tender, showDiscount, showTendered) => {
      const result = drawerValues({ ...baseOrder, discountAmount: discount, amountTendered: tender });
      expect(result.moneyError).toBe(false);
      expect(result.showDiscount).toBe(showDiscount);
      expect(result.showTendered).toBe(showTendered);
      expect(result.discount).toBe(discount == null ? null : Number(discount));
      expect(result.tendered).toBe(tender == null ? null : Number(tender));
      expect(result.formatted.total).toBe("17.50");
      expect(result.formatted.subtotal).toBe("20.00");
      if (showDiscount) expect(result.formatted.discount).toBe("2.50");
      if (showTendered) {
        expect(result.formatted.tendered).toBe("20.00");
        expect(result.formatted.change).toBe("2.50");
      }
    });

    it("also formats the current API's normalized numeric response", () => {
      expect(drawerValues(serialize(baseOrder)).formatted).toEqual({
        total: "17.50", subtotal: "20.00", discount: "2.50", tendered: "20.00", change: "2.50",
      });
    });

    it.each(["discountAmount", "amountTendered", "total"])("surfaces malformed %s instead of silently using zero", field => {
      for (const value of ["bad", "2.50oops", "", " ", Infinity, {}, false]) {
        const result = drawerValues({ ...baseOrder, [field]: value });
        expect(result.moneyError).toBe(true);
        expect(result.formatted).toBeNull();
      }
      expect(totals).toContain('role="alert"');
      expect(totals).toContain("Unable to display totals: this order contains an invalid money amount.");
    });
  });
}