/**
 * The client's software: a small back office for a fictional jewelry shop.
 * Its data lives only in this browser and is never deleted by the agreement:
 * a read-only module still shows and exports everything.
 */
import { loadJSON, saveJSON } from "./store";

export interface Item {
  sku: string;
  name: string;
  metal: string;
  category: "Rings" | "Earrings" | "Necklaces" | "Bracelets";
  stock: number;
  price: number; // USD
}

export interface Sale {
  date: string; // YYYY-MM-DD
  sku: string;
  qty: number;
  total: number;
}

export interface ErpData {
  items: Item[];
  sales: Sale[];
}

const SEED: ErpData = {
  items: [
    { sku: "AJ-1021", name: "Solitaire ring", metal: "18k gold", category: "Rings", stock: 4, price: 1240 },
    { sku: "AJ-1088", name: "Pearl drop earrings", metal: "Sterling silver", category: "Earrings", stock: 11, price: 186 },
    { sku: "AJ-2040", name: "Emerald pendant", metal: "18k gold", category: "Necklaces", stock: 2, price: 2310 },
    { sku: "AJ-2113", name: "Rope chain, 45 cm", metal: "Rose gold", category: "Necklaces", stock: 7, price: 540 },
    { sku: "AJ-3007", name: "Hammered cuff", metal: "Sterling silver", category: "Bracelets", stock: 9, price: 148 },
    { sku: "AJ-1102", name: "Aquamarine studs", metal: "White gold", category: "Earrings", stock: 5, price: 425 },
  ],
  sales: [
    { date: "2026-12-02", sku: "AJ-1088", qty: 3, total: 558 },
    { date: "2026-12-04", sku: "AJ-1021", qty: 1, total: 1240 },
    { date: "2026-12-06", sku: "AJ-3007", qty: 2, total: 296 },
    { date: "2026-12-09", sku: "AJ-2113", qty: 2, total: 1080 },
    { date: "2026-12-11", sku: "AJ-1102", qty: 2, total: 850 },
    { date: "2026-12-13", sku: "AJ-2040", qty: 1, total: 2310 },
    { date: "2026-12-15", sku: "AJ-1088", qty: 4, total: 744 },
    { date: "2026-12-16", sku: "AJ-3007", qty: 3, total: 444 },
  ],
};

const KEY = "erp";

export function loadErp(): ErpData {
  return loadJSON<ErpData>(KEY, structuredClone(SEED));
}

export function saveErp(d: ErpData): void {
  saveJSON(KEY, d);
}

export function resetErp(): ErpData {
  const d = structuredClone(SEED);
  saveErp(d);
  return d;
}

export function nextSku(d: ErpData): string {
  const n = Math.max(...d.items.map((i) => Number(i.sku.slice(3)) || 0), 1000) + 7;
  return `AJ-${n}`;
}

export interface Summary {
  revenue: number;
  orders: number;
  units: number;
  avg: number;
  byCategory: { category: string; total: number }[];
  top: { name: string; units: number; total: number }[];
}

export function summarize(d: ErpData): Summary {
  const bySku = new Map(d.items.map((i) => [i.sku, i]));
  const revenue = d.sales.reduce((s, x) => s + x.total, 0);
  const units = d.sales.reduce((s, x) => s + x.qty, 0);
  const cats = new Map<string, number>();
  const tops = new Map<string, { name: string; units: number; total: number }>();
  for (const s of d.sales) {
    const it = bySku.get(s.sku);
    const c = it?.category ?? "Other";
    cats.set(c, (cats.get(c) ?? 0) + s.total);
    const t = tops.get(s.sku) ?? { name: it?.name ?? s.sku, units: 0, total: 0 };
    t.units += s.qty;
    t.total += s.total;
    tops.set(s.sku, t);
  }
  return {
    revenue,
    orders: d.sales.length,
    units,
    avg: d.sales.length ? revenue / d.sales.length : 0,
    byCategory: [...cats].map(([category, total]) => ({ category, total })).sort((a, b) => b.total - a.total),
    top: [...tops.values()].sort((a, b) => b.total - a.total).slice(0, 3),
  };
}

function csv(rows: (string | number)[][]): string {
  return rows.map((r) => r.map((v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v)).join(",")).join("\n");
}

export function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function inventoryCsv(d: ErpData): string {
  return csv([["sku", "item", "metal", "category", "stock", "price_usd"], ...d.items.map((i) => [i.sku, i.name, i.metal, i.category, i.stock, i.price])]);
}

export function salesCsv(d: ErpData): string {
  return csv([["date", "sku", "qty", "total_usd"], ...d.sales.map((s) => [s.date, s.sku, s.qty, s.total])]);
}

export const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
