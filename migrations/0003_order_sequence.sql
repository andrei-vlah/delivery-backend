CREATE TABLE order_sequence (
 id INTEGER PRIMARY KEY CHECK(id = 1),
 last_id INTEGER NOT NULL CHECK(last_id BETWEEN 0 AND 9007199254740991)
) STRICT;

-- Reserve both existing IDs and numbers in the API's exact numbering format.
INSERT INTO order_sequence(id,last_id)
SELECT 1, max(0, coalesce(max(id),0), coalesce(max(
 CASE WHEN order_number = printf('ORD-%06d',CAST(substr(order_number,5) AS INTEGER))
 THEN CAST(substr(order_number,5) AS INTEGER) END
),0)) FROM orders;

CREATE TRIGGER order_sequence_no_rewind
BEFORE UPDATE ON order_sequence WHEN NEW.last_id < OLD.last_id
BEGIN
 SELECT raise(ABORT,'Order sequence cannot decrease');
END;

CREATE TRIGGER order_sequence_no_delete
BEFORE DELETE ON order_sequence
BEGIN
 SELECT raise(ABORT,'Order sequence cannot be deleted');
END;

CREATE TRIGGER order_sequence_no_replace
BEFORE INSERT ON order_sequence WHEN EXISTS(SELECT 1 FROM order_sequence)
BEGIN
 SELECT raise(ABORT,'Order sequence already initialized');
END;

-- Keep tracking legacy writers. Stage 4 can insert from last_id + 1 in one statement.
CREATE TRIGGER orders_track_sequence
AFTER INSERT ON orders
BEGIN
 UPDATE order_sequence SET last_id = max(last_id, NEW.id,
  CASE WHEN NEW.order_number = printf('ORD-%06d',CAST(substr(NEW.order_number,5) AS INTEGER))
   THEN CAST(substr(NEW.order_number,5) AS INTEGER) ELSE 0 END)
 WHERE id = 1;
END;
