import {
  createUser,
  editUser,
  resetPassword,
  userQuery,
  userStatus,
} from "./users";
import { role } from "./auth";
import { z } from "zod";
import {
  reportInput,
  assignment,
  login,
  create,
  change,
  query,
  status,
} from "./schema";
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
  courierId: z.int().positive().nullable(),
  courierUsername: z.string().nullable(),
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
  401: "Invalid credentials or missing, expired or outdated token",
  403: "Inactive account or insufficient permissions",
  404: "Resource not found or outside caller scope",
  409: "Report not completed, invalid assignment or order transition, duplicate username, last active admin or busy courier",
  422: "Validation error",
  500: "Internal server error",
};
const error = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});
function responses(s: z.ZodType | null, codes: number[], success = 200) {
  return {
    [success]: {
      description:
        success === 202 ? "Accepted" : success === 201 ? "Created" : "Success",
      ...(s ? { content: content(s) } : {}),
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
    schema: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
  },
];
const errors = [401, 403, 422];
const user = z.strictObject({
  id: z.int(),
  username: z.string(),
  fullName: z.string(),
  role,
  isActive: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
const courier = user.pick({ id: true, username: true, fullName: true });
const pagination = z.object({
  page: z.int(),
  limit: z.int(),
  total: z.int(),
  totalPages: z.int(),
});
function userPatch(
  summary: string,
  input: z.ZodType,
  example: unknown,
  conflict = true,
) {
  return {
    summary,
    parameters,
    requestBody: body(input, example),
    responses: responses(user, [
      400,
      ...errors,
      404,
      ...(conflict ? [409] : []),
    ]),
  };
}
export const spec = {
  openapi: "3.1.0",
  info: {
    description:
      "Use positive decimal IDs without leading zeros. Lists reject duplicate and unknown parameters. Page and offset must be safe integers. User mutations, user detail, reports, assignment and deletion reject query parameters. DELETE accepts no body.",
    title: "Delivery Management System",
    version: "1.0.0",
  },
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
        summary:
          "Get a one-hour bearer token (active account, password up to 72 UTF-8 bytes)",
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
            role,
          }),
          [400, ...errors],
        ),
      },
    },
    "/auth/me": {
      get: {
        summary: "Get the current active account and database role",
        responses: responses(
          user.extend({ isActive: z.literal(true) }),
          [401, 403],
        ),
      },
    },
    "/users": {
      get: {
        summary: "List users or available couriers",
        description:
          "ADMIN sees all accounts. MANAGER sees only active couriers with no nonterminal orders, including scoped totals. Only id, username and fullName are returned to managers. Conflicting role or status filters return 403. Partial username search, limit 1-100.",
        parameters: Object.entries(userQuery.shape).map(([name, s]) => ({
          name,
          in: "query",
          schema: schema(s),
        })),
        responses: responses(
          z.object({
            data: z.union([z.array(user), z.array(courier)]),
            pagination,
          }),
          errors,
        ),
      },
      post: {
        summary: "Create a user (ADMIN)",
        description:
          "Usernames are trimmed and case-sensitive. New accounts default to active.",
        requestBody: body(createUser, {
          username: "sam",
          fullName: "Sam Lee",
          role: "COURIER",
          password: "<new password>",
        }),
        responses: responses(user, [400, ...errors, 409], 201),
      },
    },
    "/users/{id}": {
      get: {
        summary: "Get a user (ADMIN)",
        parameters,
        responses: responses(user, [...errors, 404]),
      },
      patch: {
        ...userPatch("Edit a user (ADMIN)", editUser, {
          username: "sam2",
          role: "VIEWER",
        }),
        description:
          "Supply one or more fields. Role changes revoke tokens. The last active admin and couriers with nonterminal orders cannot change roles.",
      },
    },
    "/users/{id}/status": {
      patch: {
        ...userPatch("Activate or deactivate a user (ADMIN)", userStatus, {
          isActive: false,
        }),
        description:
          "Deactivation revokes tokens and is blocked for the last active admin and couriers with nonterminal orders.",
      },
    },
    "/users/{id}/password": {
      patch: userPatch(
        "Reset a password and revoke existing tokens (ADMIN)",
        resetPassword,
        { password: "<new password>" },
        false,
      ),
    },

    "/reports": {
      post: {
        summary: "Queue an orders CSV (ADMIN or MANAGER)",
        description:
          "Use {} for all orders. Inclusive UTC dates or ISO timestamps, exact order status and an existing account ID (including historical couriers). The scheduled worker reads data during processing. Limit 1,000 orders and 512 KiB.",
        requestBody: body(reportInput, {
          dateFrom: "2026-01-01",
          dateTo: "2026-01-31",
          status: "CONFIRMED",
          courierId: 6,
        }),
        responses: responses(
          z.object({ id: z.int(), status: z.literal("PENDING") }),
          [400, ...errors],
          202,
        ),
      },
    },
    "/reports/{id}": {
      get: {
        summary: "Read report status (ADMIN or requesting MANAGER)",
        parameters,
        description:
          "Completed and failed jobs expire after seven days. Error codes include REPORT_TOO_LARGE, PROCESSING_ERROR and LEASE_EXPIRED.",
        responses: responses(
          z.object({
            id: z.int(),
            requestedBy: z.int(),
            status: z.enum(["PENDING", "PROCESSING", "COMPLETED", "FAILED"]),
            createdAt: z.iso.datetime(),
            startedAt: z.iso.datetime().nullable(),
            completedAt: z.iso.datetime().nullable(),
            expiresAt: z.iso.datetime().nullable(),
            attemptCount: z.int(),
            recordCount: z.int().nullable(),
            errorCode: z.string().nullable(),
          }),
          [...errors, 404],
        ),
      },
    },
    "/reports/{id}/download": {
      get: {
        summary: "Download completed CSV (ADMIN or requesting MANAGER)",
        parameters,
        description:
          "409 for unfinished or failed jobs. Missing, expired and out-of-scope reports return 404.",
        responses: {
          ...responses(null, [...errors, 404, 409]),
          200: {
            description: "UTF-8 CSV attachment",
            content: {
              "text/csv": { schema: { type: "string", format: "binary" } },
            },
          },
        },
      },
    },
    "/orders": {
      post: {
        summary: "Create an order",
        description:
          "ADMIN and MANAGER only. Returns 422 VALIDATION_ERROR if pickup and delivery addresses match after trimming, collapsing whitespace and ignoring case.",
        requestBody: body(create, example),
        responses: responses(order, [400, ...errors], 201),
      },
      get: {
        summary: "List orders",
        description:
          "Couriers see only assigned orders, including pagination totals. Other roles see all orders. Exact courierId, partial name, exact phone and number. Inclusive UTC dates or ISO timestamps. Limit 1-100.",
        parameters: Object.entries(query.shape).map(([name, s]) => ({
          name,
          in: "query",
          schema: schema(s),
        })),
        responses: responses(
          z.object({
            data: z.array(order),
            pagination,
          }),
          errors,
        ),
      },
    },
    "/orders/{id}/assign": {
      patch: {
        summary: "Assign, reassign or unassign a courier",
        description:
          "ADMIN and MANAGER only. Use an active COURIER ID or null during CREATED or CONFIRMED. Only initial assignment is allowed for legacy unassigned IN_DELIVERY orders. Invalid state or courier returns 409.",
        parameters,
        requestBody: body(assignment, { courierId: 6 }),
        responses: responses(order, [400, ...errors, 404, 409]),
      },
    },
    "/orders/{id}": {
      delete: {
        summary: "Permanently delete an order in any status (ADMIN)",
        parameters,
        responses: responses(null, [...errors, 404], 204),
      },
      get: {
        summary: "Get an order",
        description:
          "All active roles. Couriers receive 404 for orders outside their assignments.",
        parameters,
        responses: responses(order, [...errors, 404]),
      },
    },
    "/orders/{id}/status": {
      patch: {
        summary: "Change status",
        description:
          "ADMIN can perform all valid transitions. MANAGER can confirm and cancel. COURIER can start and complete assigned deliveries. VIEWER cannot modify orders. CREATED to CONFIRMED to IN_DELIVERY to DELIVERED. Entering IN_DELIVERY requires a courier. Any nonterminal order can be CANCELLED.",
        parameters,
        requestBody: body(change, { status: "CONFIRMED" }),
        responses: responses(order, [400, ...errors, 404, 409]),
      },
    },
  },
};
