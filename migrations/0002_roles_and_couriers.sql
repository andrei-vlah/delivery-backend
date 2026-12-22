ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'VIEWER'
 CHECK(role IN ('ADMIN','MANAGER','COURIER','VIEWER'));
ALTER TABLE users ADD COLUMN auth_version INTEGER NOT NULL DEFAULT 0
 CHECK(auth_version >= 0);
CREATE INDEX users_role_active ON users(role,is_active,id);

ALTER TABLE orders ADD COLUMN courier_id INTEGER REFERENCES users(id);
CREATE INDEX orders_courier ON orders(courier_id,created_at,id);
