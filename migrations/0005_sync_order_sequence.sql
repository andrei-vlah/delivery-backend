-- Reconcile legacy edits before activating deletion. Never lower the reserved value.
UPDATE order_sequence SET last_id = max(last_id,
 (SELECT coalesce(max(id),0) FROM orders),
 (SELECT coalesce(max(CAST(substr(order_number,5) AS INTEGER)),0)
  FROM orders WHERE order_number = printf('ORD-%06d',CAST(substr(order_number,5) AS INTEGER))))
WHERE id=1;
