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
  .refine((v) => Number.isFinite(Date.parse(v)));
export function boundary(value: string, end = false) {
  return new Date(
    value.length === 10
      ? value + (end ? "T23:59:59.999Z" : "T00:00:00.000Z")
      : value,
  ).toISOString();
}
export const query = z
  .strictObject({
    orderNumber: required.optional(),
    customerName: required.optional(),
    customerPhone: phone.optional(),
    status: status.optional(),
    dateFrom: date.optional(),
    dateTo: date.optional(),
    page: positive.default("1"),
    limit: positive.refine((v) => Number(v) <= 100).default("10"),
    sortBy: z
      .enum(
        Object.keys(columns) as [
          keyof typeof columns,
          ...(keyof typeof columns)[],
        ],
      )
      .default("createdAt"),
    sortOrder: z.enum(["asc", "desc"]).default("desc"),
  })
  .refine(
    (q) =>
      Number.isSafeInteger((Number(q.page) - 1) * Number(q.limit)) &&
      (!q.dateFrom ||
        !Number.isFinite(Date.parse(q.dateFrom)) ||
        !q.dateTo ||
        !Number.isFinite(Date.parse(q.dateTo)) ||
        boundary(q.dateFrom) <= boundary(q.dateTo, true)),
  );
