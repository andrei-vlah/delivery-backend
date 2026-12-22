import { z } from "zod";
const required = z.string().trim().min(1);
const phone = required.regex(/^\+[1-9]\d{7,14}$/);
export const status = z.enum([
  "CREATED",
  "CONFIRMED",
  "IN_DELIVERY",
  "DELIVERED",
  "CANCELLED",
]);
export const login = z.strictObject({
  username: required,
  password: z.string().min(1).max(72),
});
export const create = z.strictObject({
  customerName: required,
  customerPhone: phone,
  pickupAddress: required,
  deliveryAddress: required,
  description: z.string().optional(),
  amount: z.int().nonnegative(),
  currency: z.enum(["MDL", "EUR", "USD"]),
});
export const assignment = z.strictObject({
  courierId: z.int().positive().nullable(),
});
export const change = z.strictObject({ status });
export const columns = {
  id: "id",
  createdAt: "created_at",
  updatedAt: "updated_at",
  orderNumber: "order_number",
  customerName: "customer_name",
  customerPhone: "customer_phone",
  amount: "amount",
  currency: "currency",
  status: "status",
  createdBy: "created_by",
};
export const positive = z
  .string()
  .regex(/^[1-9]\d*$/)
  .refine((v) => Number.isSafeInteger(Number(v)));
const date = z
  .union([z.iso.date(), z.iso.datetime({ offset: true })])
  .refine((v) => Number.isFinite(Date.parse(v)) && boundary(v).length === 24)
  .describe(
    "Inclusive UTC day or ISO timestamp with timezone. UTC year must be 0000 through 9999. dateFrom must not exceed dateTo.",
  );
export function boundary(value: string, end = false) {
  return new Date(
    value.length === 10
      ? value + (end ? "T23:59:59.999Z" : "T00:00:00.000Z")
      : value,
  ).toISOString();
}
export const paging = {
  page: positive.default("1"),
  limit: positive.regex(/^(?:[1-9]\d?|100)$/).default("10"),
  sortOrder: z.enum(["asc", "desc"]).default("desc"),
};
export function validOffset(q: { page: string; limit: string }) {
  return Number.isSafeInteger((Number(q.page) - 1) * Number(q.limit));
}
const filters = {
  status: status.optional(),
  dateFrom: date.optional(),
  dateTo: date.optional(),
};
function validRange(q: { dateFrom?: string; dateTo?: string }) {
  return (
    !q.dateFrom ||
    !Number.isFinite(Date.parse(q.dateFrom)) ||
    !q.dateTo ||
    !Number.isFinite(Date.parse(q.dateTo)) ||
    boundary(q.dateFrom) <= boundary(q.dateTo, true)
  );
}
export const reportInput = z
  .strictObject({ ...filters, courierId: z.int().positive().optional() })
  .refine(validRange);
export function orderFilters(
  q: {
    status?: string | null;
    courierId?: string | number | null;
    dateFrom?: string | null;
    dateTo?: string | null;
  },
  add: (sql: string, value: string) => void,
) {
  if (q.courierId) add("courier_id=?", String(q.courierId));
  if (q.status) add("status=?", q.status);
  if (q.dateFrom) add("created_at>=?", boundary(q.dateFrom));
  if (q.dateTo) add("created_at<=?", boundary(q.dateTo, true));
}
export const query = z
  .strictObject({
    courierId: positive.optional(),
    orderNumber: required.optional(),
    customerName: required.optional(),
    customerPhone: phone.optional(),
    ...filters,
    ...paging,
    sortBy: z
      .enum(
        Object.keys(columns) as [
          keyof typeof columns,
          ...(keyof typeof columns)[],
        ],
      )
      .default("createdAt"),
  })
  .refine(validRange)
  .refine(validOffset);
