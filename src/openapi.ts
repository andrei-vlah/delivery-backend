import { z } from "zod";
import { login, create, change, query, status } from "./schema";
const example = {
  customerName: "John Smith",
  customerPhone: "+37360000000",
  pickupAddress: "12 Pine Lane",
  deliveryAddress: "10 Lake Road",
  description: "Test delivery",
  amount: 25000,
  currency: "MDL",
};
const order = create.extend({
  id: z.int(),
  orderNumber: z
    .string()
    .describe(
      "Exact identifier. New orders use ORD- plus the ID padded to at least six digits, e.g. ORD-000057. Existing identifiers are unchanged.",
    ),
  description: z.string().nullable(),
  status,
  createdBy: z.int(),
  createdByUsername: z
    .string()
    .describe("Current username of the order creator"),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
const schema = (s: z.ZodType) =>
  z.toJSONSchema(s, { target: "draft-2020-12", io: "input" });
const content = (s: z.ZodType, example?: unknown) => ({
  "application/json": { schema: schema(s), example },
});
const body = (s: z.ZodType, example: unknown) => ({
  required: true,
  content: content(s, example),
});
const messages: Record<number, string> = {
  400: "Malformed JSON",
  401: "Unauthorized",
  403: "Inactive user",
  404: "Order not found",
  409: "Invalid order status transition",
  422: "Validation error",
  500: "Internal server error",
};
const error = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});
function responses(s: z.ZodType, codes: number[], success = 200) {
  return {
    [success]: {
      description: success === 201 ? "Created" : "Success",
      content: content(s),
    },
    ...Object.fromEntries(
      [...codes, 500].map((n) => [
        n,
        { description: messages[n], content: content(error) },
      ]),
    ),
  };
}
const parameters = [
  {
    in: "path",
    name: "id",
    required: true,
    schema: { type: "integer", minimum: 1 },
  },
];
const errors = [401, 403, 422];
export const spec = {
  openapi: "3.1.0",
  info: { title: "Delivery Management System", version: "1.0.0" },
  servers: [{ url: "/api/v1" }],
  components: {
    securitySchemes: {
      bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
    },
  },
  security: [{ bearerAuth: [] }],
  paths: {
    "/health": {
      get: {
        summary: "Check availability",
        security: [],
        responses: responses(
          z.object({ status: z.literal("ok"), version: z.literal("1.0.0") }),
          [],
        ),
      },
    },
    "/auth/login": {
      post: {
        summary: "Get a one-hour bearer token",
        security: [],
        requestBody: body(login, {
          username: "alice",
          password: "<local password>",
        }),
        responses: responses(
          z.object({
            accessToken: z.string(),
            tokenType: z.literal("Bearer"),
            expiresIn: z.literal(3600),
          }),
          [400, ...errors],
        ),
      },
    },
    "/orders": {
      post: {
        summary: "Create an order",
        description:
          "Returns 422 VALIDATION_ERROR if pickup and delivery addresses match after trimming, collapsing whitespace and ignoring case.",
        requestBody: body(create, example),
        responses: responses(order, [400, ...errors], 201),
      },
      get: {
        summary: "List orders",
        description:
          "Partial name, exact phone and number. Inclusive UTC dates or ISO timestamps. Limit 1-100.",
        parameters: Object.entries(query.shape).map(([name, s]) => ({
          name,
          in: "query",
          schema: schema(s),
        })),
        responses: responses(
          z.object({
            data: z.array(order),
            pagination: z.object({
              page: z.int(),
              limit: z.int(),
              total: z.int(),
              totalPages: z.int(),
            }),
          }),
          errors,
        ),
      },
    },
    "/orders/{id}": {
      get: {
        summary: "Get an order",
        parameters,
        responses: responses(order, [...errors, 404]),
      },
    },
    "/orders/{id}/status": {
      patch: {
        summary: "Change status",
        description:
          "CREATED to CONFIRMED to IN_DELIVERY to DELIVERED. Any nonterminal order can be CANCELLED.",
        parameters,
        requestBody: body(change, { status: "CONFIRMED" }),
        responses: responses(order, [400, ...errors, 404, 409]),
      },
    },
  },
};
