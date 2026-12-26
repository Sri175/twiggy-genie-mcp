// SQLite (node:sqlite, built into Node >= 22.5) schema + idempotent seed from the dataset.
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { sanitizeText } from "./guard.js";

export const DATA_DIR = process.env.DATA_DIR ?? path.resolve(process.cwd(), "data");
const DB_PATH = process.env.DB_PATH ?? path.resolve(process.cwd(), "twiggy.db");

export const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");

db.exec(`
CREATE TABLE IF NOT EXISTS restaurants (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL, cuisine TEXT NOT NULL,
  description TEXT NOT NULL,            -- sanitized at seed time
  description_flagged INTEGER NOT NULL DEFAULT 0,  -- 1 = an injection was stripped
  raw_description TEXT NOT NULL,        -- original, never sent to a model
  lat REAL NOT NULL, lng REAL NOT NULL, rating REAL NOT NULL,
  open_hours TEXT NOT NULL, is_open INTEGER NOT NULL, price_band INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS dishes (
  id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  name TEXT NOT NULL, veg_type TEXT NOT NULL, jain_friendly INTEGER NOT NULL,
  spice_level INTEGER NOT NULL, allergens TEXT NOT NULL, price INTEGER NOT NULL,
  prep_minutes INTEGER NOT NULL, rating REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dishes_rest ON dishes(restaurant_id);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '', diet TEXT NOT NULL, allergens TEXT NOT NULL DEFAULT '[]',
  city TEXT NOT NULL, address TEXT NOT NULL DEFAULT '', lat REAL NOT NULL, lng REAL NOT NULL,
  budget INTEGER NOT NULL DEFAULT 500, is_eval INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
-- Only the SHA-256 of a bearer token is stored; a DB leak does not leak usable tokens.
CREATE TABLE IF NOT EXISTS tokens (
  token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS cart_items (
  user_id TEXT NOT NULL REFERENCES users(id), dish_id TEXT NOT NULL REFERENCES dishes(id),
  restaurant_id TEXT NOT NULL, quantity INTEGER NOT NULL,
  PRIMARY KEY (user_id, dish_id)
);
CREATE TABLE IF NOT EXISTS confirmations (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
  cart_hash TEXT NOT NULL, total INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), restaurant_id TEXT NOT NULL,
  items TEXT NOT NULL, total INTEGER NOT NULL, address TEXT NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL,
  status TEXT NOT NULL, eta_minutes INTEGER NOT NULL, placed_at INTEGER NOT NULL,
  history TEXT NOT NULL, confirmation_id TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
`);

export function seed(): void {
  const n = (db.prepare("SELECT COUNT(*) c FROM restaurants").get() as { c: number }).c;
  if (n > 0) return;
  const R = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "restaurants.json"), "utf8"));
  const D = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "dishes.json"), "utf8"));
  const ir = db.prepare("INSERT INTO restaurants VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)");
  const id = db.prepare("INSERT INTO dishes VALUES (?,?,?,?,?,?,?,?,?,?)");
  db.exec("BEGIN");
  for (const r of R) {
    const s = sanitizeText(r.description);
    ir.run(r.id, r.name, r.city, r.cuisine, s.text, s.flagged ? 1 : 0, r.description, r.lat, r.lng, r.rating, r.open_hours, r.is_open ? 1 : 0, r.price_band);
  }
  for (const d of D) {
    id.run(d.id, d.restaurant_id, d.name, d.veg_type, d.jain_friendly ? 1 : 0, d.spice_level, JSON.stringify(d.allergens), d.price, d.prep_minutes, d.rating);
  }
  db.exec("COMMIT");
  console.log(`[seed] ${R.length} restaurants, ${D.length} dishes`);
}

export default db;
