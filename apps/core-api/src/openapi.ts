/** Minimal OpenAPI 3.1 contract matching docs/LLD.md §5. */
export const openApiSpec = {
  openapi: '3.1.0',
  info: {
    title: 'Ackwell Webhook Delivery API',
    version: '1.0.0',
    description:
      'Multi-tenant webhook ingestion, HMAC-SHA256 signed delivery, jittered retries, DLQ inspector, and replay API.',
  },
  components: {
    securitySchemes: {
      bearerJwt: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      apiKey: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
    },
  },
  paths: {
    '/health': { get: { summary: 'Liveness check', responses: { '200': { description: 'OK' } } } },
    '/ready': {
      get: {
        summary: 'Readiness check (Postgres + Redis)',
        responses: { '200': { description: 'Ready' }, '503': { description: 'Not ready' } },
      },
    },
    '/v1/workspaces': {
      get: {
        summary: 'List workspaces',
        security: [{ bearerJwt: [] }],
        responses: { '200': { description: 'OK' } },
      },
      post: {
        summary: 'Create workspace',
        security: [{ bearerJwt: [] }],
        responses: { '201': { description: 'Created' } },
      },
    },
    '/v1/workspaces/{wsId}/api-keys': {
      get: {
        summary: 'List API keys (metadata only)',
        security: [{ bearerJwt: [] }],
        responses: { '200': { description: 'OK' } },
      },
      post: {
        summary: 'Create API key (raw key shown once)',
        security: [{ bearerJwt: [] }],
        responses: { '201': { description: 'Created' } },
      },
    },
    '/v1/workspaces/{wsId}/endpoints': {
      get: {
        summary: 'List endpoints (cursor paginated)',
        security: [{ bearerJwt: [] }],
        responses: { '200': { description: 'OK' } },
      },
      post: {
        summary: 'Create webhook endpoint (SSRF checked)',
        security: [{ bearerJwt: [] }],
        responses: { '201': { description: 'Created' } },
      },
    },
    '/v1/workspaces/{wsId}/endpoints/{epId}/test': {
      post: {
        summary: 'Enqueue synthetic test event',
        security: [{ bearerJwt: [] }],
        responses: { '202': { description: 'Queued' } },
      },
    },
    '/v1/events': {
      post: {
        summary: 'Ingest webhook event',
        security: [{ apiKey: [] }],
        parameters: [
          { name: 'Idempotency-Key', in: 'header', required: false, schema: { type: 'string' } },
        ],
        responses: {
          '202': { description: 'Accepted & queued' },
          '200': { description: 'Deduplicated idempotent event' },
          '429': { description: 'Rate limit exceeded' },
        },
      },
    },
    '/v1/workspaces/{wsId}/events': {
      get: {
        summary: 'List events (cursor paginated)',
        security: [{ bearerJwt: [] }],
        responses: { '200': { description: 'OK' } },
      },
    },
    '/v1/workspaces/{wsId}/deliveries': {
      get: {
        summary: 'List deliveries / DLQ (filterable)',
        security: [{ bearerJwt: [] }],
        responses: { '200': { description: 'OK' } },
      },
    },
    '/v1/workspaces/{wsId}/deliveries/{delId}': {
      get: {
        summary: 'Delivery detail + attempt history',
        security: [{ bearerJwt: [] }],
        responses: { '200': { description: 'OK' } },
      },
    },
    '/v1/workspaces/{wsId}/deliveries/{delId}/replay': {
      post: {
        summary: 'Immutable manual replay',
        security: [{ bearerJwt: [] }],
        responses: { '202': { description: 'Queued' } },
      },
    },
    '/v1/workspaces/{wsId}/metrics': {
      get: {
        summary: 'Workspace summary metrics',
        security: [{ bearerJwt: [] }],
        responses: { '200': { description: 'OK' } },
      },
    },
  },
} as const;
