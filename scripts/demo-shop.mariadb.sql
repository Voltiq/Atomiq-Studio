-- The demo shop for MariaDB, to try Atomiq Studio against a server.
-- Load it into an empty database:  mariadb -u <user> -p <database> < scripts/demo-shop.mariadb.sql
-- Uses MariaDB's sequence engine (seq_1_to_N); deterministic, so every load looks the same.

DROP VIEW IF EXISTS revenue_by_country;
DROP TABLE IF EXISTS order_items, orders, products, customers;

CREATE TABLE customers (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  email VARCHAR(190) NOT NULL UNIQUE,
  country CHAR(2) NULL,
  plan ENUM('free', 'pro', 'team') NOT NULL DEFAULT 'free',
  avatar BLOB NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB COMMENT='People who bought something';

CREATE TABLE products (
  id INT UNSIGNED NOT NULL PRIMARY KEY,
  sku VARCHAR(20) NOT NULL UNIQUE,
  title VARCHAR(120) NOT NULL,
  price_cents INT UNSIGNED NOT NULL,
  stock INT NOT NULL DEFAULT 0,
  attributes JSON NULL,
  released DATE NULL
) ENGINE=InnoDB;

CREATE TABLE orders (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  customer_id INT UNSIGNED NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  total_cents INT UNSIGNED NOT NULL,
  placed_at DATETIME NOT NULL,
  KEY idx_orders_customer (customer_id),
  CONSTRAINT fk_orders_customer FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE order_items (
  order_id INT UNSIGNED NOT NULL,
  product_id INT UNSIGNED NOT NULL,
  quantity SMALLINT UNSIGNED NOT NULL,
  PRIMARY KEY (order_id, product_id),
  CONSTRAINT fk_items_order FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE CASCADE,
  CONSTRAINT fk_items_product FOREIGN KEY (product_id) REFERENCES products (id)
) ENGINE=InnoDB;

INSERT INTO customers (name, email, country, plan, avatar, created_at)
SELECT
  CONCAT(ELT(1 + seq % 8, 'Ada', 'Linus', 'Grace', 'Ken', 'Margaret', 'Dennis', 'Barbara', 'Edsger'), ' ',
         ELT(1 + (seq * 7) % 8, 'Lovelace', 'Torvalds', 'Hopper', 'Thompson', 'Hamilton', 'Ritchie', 'Liskov', 'Dijkstra')),
  CONCAT('customer', seq, '@example.com'),
  ELT(1 + (seq * 3) % 5, 'DE', 'US', 'GB', 'FR', NULL),
  ELT(1 + (seq * 5) % 3, 'free', 'pro', 'team'),
  IF(seq % 3 = 0, UNHEX(SHA2(CONCAT('avatar', seq), 512)), NULL),
  '2025-01-01' + INTERVAL (seq * 104729) % 31536000 SECOND
FROM seq_1_to_240;

INSERT INTO products (id, sku, title, price_cents, stock, attributes, released)
SELECT
  seq,
  CONCAT('SKU-', 1000 + seq),
  CONCAT(ELT(1 + seq % 3, 'Graphite', 'Porcelain', 'Violet'), ' ', ELT(1 + (seq * 5) % 3, 'Mug', 'Lamp', 'Hoodie')),
  500 + (seq * 2477) % 14500,
  (seq * 37) % 400,
  IF(seq % 2 = 1, JSON_OBJECT('colour', ELT(1 + seq % 2, 'black', 'white'), 'size', ELT(1 + seq % 3, 'S', 'M', 'L')), NULL),
  '2024-01-01' + INTERVAL (seq * 13) DAY
FROM seq_1_to_60;

INSERT INTO orders (customer_id, status, total_cents, placed_at)
SELECT
  1 + (seq * 7919) % 240,
  ELT(1 + (seq * 3) % 4, 'pending', 'paid', 'shipped', 'delivered'),
  800 + (seq * 6151) % 39200,
  '2025-04-01' + INTERVAL (seq * 15485863) % 22000000 SECOND
FROM seq_1_to_1200;

INSERT INTO order_items (order_id, product_id, quantity)
SELECT o.seq, 1 + (o.seq * 17 + i.seq * 23) % 60, 1 + (o.seq + i.seq) % 4
FROM seq_1_to_1200 o JOIN seq_1_to_3 i ON i.seq <= 1 + o.seq % 3;

CREATE VIEW revenue_by_country AS
  SELECT c.country, COUNT(o.id) AS orders, SUM(o.total_cents) / 100 AS revenue
  FROM customers c JOIN orders o ON o.customer_id = c.id
  GROUP BY c.country ORDER BY revenue DESC;
