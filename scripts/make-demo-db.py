"""Builds demo-shop.db, the same demo data the browser preview uses."""
import json
import random
import sqlite3
import sys
from datetime import datetime, timedelta

path = sys.argv[1]
random.seed(42)
db = sqlite3.connect(path)
db.executescript("""
DROP VIEW IF EXISTS revenue_by_country;
DROP TABLE IF EXISTS order_items; DROP TABLE IF EXISTS orders;
DROP TABLE IF EXISTS products; DROP TABLE IF EXISTS customers;
CREATE TABLE customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  country TEXT,
  plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro', 'team')),
  avatar BLOB,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  sku TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  price_cents INTEGER NOT NULL,
  stock INTEGER NOT NULL DEFAULT 0,
  attributes TEXT,
  description TEXT
);
CREATE TABLE orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending',
  total_cents INTEGER NOT NULL,
  placed_at TEXT NOT NULL
);
CREATE TABLE order_items (
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL,
  PRIMARY KEY (order_id, product_id)
);
CREATE INDEX idx_orders_customer ON orders(customer_id);
CREATE VIEW revenue_by_country AS
  SELECT c.country, COUNT(o.id) AS orders, SUM(o.total_cents) / 100.0 AS revenue
  FROM customers c JOIN orders o ON o.customer_id = c.id
  GROUP BY c.country ORDER BY revenue DESC;
""")
first = ["Ada", "Linus", "Grace", "Ken", "Margaret", "Dennis", "Barbara", "Edsger"]
last = ["Lovelace", "Torvalds", "Hopper", "Thompson", "Hamilton", "Ritchie", "Liskov", "Dijkstra"]
base = datetime(2025, 1, 1)
for i in range(240):
    f, l = random.choice(first), random.choice(last)
    db.execute(
        "INSERT INTO customers (name, email, country, plan, avatar, created_at) VALUES (?,?,?,?,?,?)",
        (f"{f} {l}", f"{f}.{l}.{i}@example.com".lower(), random.choice(["DE", "US", "GB", "FR", None]),
         random.choice(["free", "pro", "team"]), bytes(random.randrange(256) for _ in range(600)) if i % 3 == 0 else None,
         (base + timedelta(seconds=random.randrange(30_000_000))).strftime("%Y-%m-%d %H:%M:%S")))
for i in range(1, 61):
    db.execute("INSERT INTO products VALUES (?,?,?,?,?,?,?)", (
        i, f"SKU-{1000 + i}", f"{random.choice(['Graphite', 'Porcelain', 'Violet'])} {random.choice(['Mug', 'Lamp', 'Hoodie'])}",
        random.randrange(500, 15000), random.randrange(400),
        json.dumps({"colour": random.choice(["black", "white"]), "size": random.choice("SML")}) if i % 2 else None,
        ("A long product description. " * 40) if i % 5 == 0 else None))
for i in range(1, 1201):
    db.execute("INSERT INTO orders (customer_id, status, total_cents, placed_at) VALUES (?,?,?,?)", (
        random.randrange(1, 241), random.choice(["pending", "paid", "shipped", "delivered"]), random.randrange(800, 40000),
        (base + timedelta(seconds=random.randrange(30_000_000))).strftime("%Y-%m-%d %H:%M:%S")))
    for p in random.sample(range(1, 61), random.randrange(1, 4)):
        db.execute("INSERT INTO order_items VALUES (?,?,?)", (i, p, random.randrange(1, 5)))
db.commit()
print(path)
