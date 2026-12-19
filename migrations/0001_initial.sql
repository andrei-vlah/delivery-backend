CREATE TABLE users (
 id INTEGER PRIMARY KEY,
 username TEXT NOT NULL UNIQUE CHECK(length(trim(username))>0),
 password_hash TEXT NOT NULL,
 full_name TEXT NOT NULL,
 is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
 created_at TEXT NOT NULL DEFAULT (strftime('%FT%H:%M:%fZ','now')),
 updated_at TEXT NOT NULL DEFAULT (strftime('%FT%H:%M:%fZ','now'))
) STRICT;

CREATE TABLE orders (
 id INTEGER PRIMARY KEY,
 order_number TEXT NOT NULL UNIQUE DEFAULT ('ORD-' || upper(hex(randomblob(16)))),
 customer_name TEXT NOT NULL CHECK(length(trim(customer_name))>0),
 customer_phone TEXT NOT NULL CHECK(length(customer_phone) BETWEEN 9 AND 16),
 pickup_address TEXT NOT NULL CHECK(length(trim(pickup_address))>0),
 delivery_address TEXT NOT NULL CHECK(length(trim(delivery_address))>0),
 description TEXT,
 amount INTEGER NOT NULL CHECK(amount BETWEEN 0 AND 9007199254740991),
 currency TEXT NOT NULL CHECK(currency IN ('MDL','EUR','USD')),
 status TEXT NOT NULL DEFAULT 'CREATED' CHECK(status IN ('CREATED','CONFIRMED','IN_DELIVERY','DELIVERED','CANCELLED')),
 created_by INTEGER NOT NULL REFERENCES users(id),
 created_at TEXT NOT NULL DEFAULT (strftime('%FT%H:%M:%fZ','now')),
 updated_at TEXT NOT NULL DEFAULT (strftime('%FT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX orders_date ON orders(created_at,id);
CREATE INDEX orders_status ON orders(status,created_at,id);
CREATE INDEX orders_phone ON orders(customer_phone);
CREATE INDEX orders_creator ON orders(created_by);
