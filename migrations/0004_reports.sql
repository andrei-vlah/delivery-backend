CREATE TABLE reports (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 requested_by INTEGER NOT NULL REFERENCES users(id),
 date_from TEXT,
 date_to TEXT,
 order_status TEXT CHECK(order_status IN ('CREATED','CONFIRMED','IN_DELIVERY','DELIVERED','CANCELLED')),
 courier_id INTEGER REFERENCES users(id),
 status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','PROCESSING','COMPLETED','FAILED')),
 created_at TEXT NOT NULL DEFAULT (strftime('%FT%H:%M:%fZ','now')),
 started_at TEXT,
 completed_at TEXT,
 expires_at TEXT GENERATED ALWAYS AS (strftime('%FT%H:%M:%fZ',completed_at,'+7 days')) STORED,
 error_code TEXT,
 record_count INTEGER CHECK(record_count >= 0),
 attempt_count INTEGER NOT NULL DEFAULT 0 CHECK(attempt_count >= 0),
 next_attempt_at TEXT NOT NULL DEFAULT (strftime('%FT%H:%M:%fZ','now')),
 lease_until TEXT,
 processing_token TEXT,
 CHECK(date_from <= date_to),
 CHECK((status = 'PROCESSING') = (lease_until IS NOT NULL)),
 CHECK((status = 'PROCESSING') = (processing_token IS NOT NULL)),
 CHECK(status != 'PROCESSING' OR (started_at IS NOT NULL AND attempt_count > 0)),
 CHECK((status IN ('COMPLETED','FAILED')) = (completed_at IS NOT NULL)),
 CHECK(completed_at IS NULL OR expires_at IS NOT NULL),
 CHECK((status = 'COMPLETED') = (record_count IS NOT NULL)),
 CHECK((status = 'FAILED') = (error_code IS NOT NULL))
) STRICT;

CREATE INDEX reports_pending ON reports(status,next_attempt_at,created_at);
CREATE INDEX reports_recovery ON reports(status,lease_until);
CREATE INDEX reports_expiration ON reports(expires_at);
CREATE INDEX reports_owner ON reports(requested_by,created_at);

CREATE TABLE report_files (
 report_id INTEGER PRIMARY KEY REFERENCES reports(id) ON DELETE CASCADE,
 content BLOB NOT NULL CHECK(length(content) BETWEEN 1 AND 524288),
 size_bytes INTEGER GENERATED ALWAYS AS (length(content)) STORED
) STRICT;
