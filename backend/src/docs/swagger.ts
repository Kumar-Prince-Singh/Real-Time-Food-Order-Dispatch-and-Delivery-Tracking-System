export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'Tomato Live API',
    version: '1.0.0',
    description:
      'Real-Time Food Order Dispatch & Delivery Tracking System. Monetary amounts (total, unitPrice, amount) are represented as integer minor currency units.',
  },
  servers: [
    {
      url: 'http://localhost:5000',
      description: 'Local development server',
    },
  ],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
    },
    schemas: {
      ErrorResponse: {
        type: 'object',
        properties: {
          success: { type: 'boolean', example: false },
          error: {
            type: 'object',
            properties: {
              code: { type: 'string', example: 'UNAUTHORIZED' },
              message: { type: 'string', example: 'Authentication required' },
            },
          },
        },
      },
    },
  },
  paths: {
    '/health': {
      get: {
        summary: 'Health check',
        tags: ['System'],
        responses: {
          '200': { description: 'Service is healthy' },
        },
      },
    },
    '/api/auth/register/customer': {
      post: {
        summary: 'Register a customer',
        tags: ['Auth'],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'email', 'password'],
                properties: {
                  name: { type: 'string', example: 'Aarav Sharma' },
                  email: { type: 'string', example: 'aarav@example.com' },
                  password: { type: 'string', example: 'Password123!' },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'Customer registered' },
          '409': { description: 'Email already exists' },
        },
      },
    },
    '/api/auth/login': {
      post: {
        summary: 'Login and obtain JWT token',
        tags: ['Auth'],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: {
                  email: { type: 'string', example: 'customer@tomatolive.local' },
                  password: { type: 'string', example: 'Password123!' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Authenticated' },
          '401': { description: 'Invalid credentials' },
        },
      },
    },
    '/api/orders': {
      post: {
        summary: 'Create an order (idempotent)',
        tags: ['Orders'],
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: 'header',
            name: 'Idempotency-Key',
            required: true,
            schema: { type: 'string' },
            example: 'order-req-001',
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['restaurantId', 'items', 'deliveryLatitude', 'deliveryLongitude'],
                properties: {
                  restaurantId: { type: 'string', format: 'uuid' },
                  items: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        name: { type: 'string', example: 'Paneer Tikka' },
                        quantity: { type: 'integer', example: 2 },
                        unitPrice: { type: 'integer', example: 25000 },
                      },
                    },
                  },
                  deliveryLatitude: { type: 'number', example: 30.7333 },
                  deliveryLongitude: { type: 'number', example: 76.7794 },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'Order created in PAYMENT_PENDING state' },
          '400': { description: 'Missing Idempotency-Key or invalid payload' },
          '409': { description: 'Idempotency-Key reused with different payload' },
        },
      },
    },
    '/api/orders/{id}': {
      get: {
        summary: 'Get order details',
        tags: ['Orders'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: 'path', name: 'id', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': { description: 'Order details including id, status, total, ETA, timeline' },
          '403': { description: 'Forbidden' },
          '404': { description: 'Not found' },
        },
      },
    },
    '/api/orders/{id}/status': {
      post: {
        summary: 'Transition order status (Role: RESTAURANT, RIDER, CUSTOMER, ADMIN)',
        tags: ['Orders'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: 'path', name: 'id', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['status'],
                properties: {
                  status: {
                    type: 'string',
                    enum: ['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'],
                    example: 'READY',
                  },
                  reason: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Order status updated' },
          '403': { description: 'Forbidden for role/ownership' },
          '409': { description: 'Invalid state transition' },
        },
      },
    },
    '/api/orders/{id}/track': {
      get: {
        summary: 'Live order tracking via Server-Sent Events (SSE)',
        tags: ['Tracking'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: 'path', name: 'id', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': { description: 'SSE stream (snapshot + live updates)' },
          '403': { description: 'Forbidden' },
        },
      },
    },
    '/api/riders/{id}/location': {
      post: {
        summary: 'Update rider GPS location in Redis GEO',
        tags: ['Riders'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: 'path', name: 'id', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['latitude', 'longitude'],
                properties: {
                  latitude: { type: 'number', example: 30.739 },
                  longitude: { type: 'number', example: 76.771 },
                  isOnline: { type: 'boolean', example: true },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Location updated' },
          '409': { description: 'Stale or outdated location rejected' },
        },
      },
    },
    '/api/riders/{id}/offers': {
      get: {
        summary: 'Get pending delivery offers for a rider',
        tags: ['Riders'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: 'path', name: 'id', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': {
            description: 'List of active pending offers',
            content: {
              'application/json': {
                example: {
                  offers: [{ offer_id: 'offer-uuid', order_id: 'order-uuid' }],
                },
              },
            },
          },
        },
      },
    },
    '/api/riders/{id}/offers/{offerId}/accept': {
      post: {
        summary: 'Accept a delivery offer atomically',
        tags: ['Riders'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: 'path', name: 'id', required: true, schema: { type: 'string', format: 'uuid' } },
          { in: 'path', name: 'offerId', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': { description: 'Offer accepted and order assigned' },
          '409': { description: 'Offer expired, already assigned, or rider at capacity' },
        },
      },
    },
    '/api/riders/{id}/offers/{offerId}/reject': {
      post: {
        summary: 'Reject a delivery offer and trigger next rider dispatch',
        tags: ['Riders'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: 'path', name: 'id', required: true, schema: { type: 'string', format: 'uuid' } },
          { in: 'path', name: 'offerId', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': { description: 'Offer rejected' },
          '409': { description: 'Offer not pending' },
        },
      },
    },
    '/api/payments/webhook': {
      post: {
        summary: 'Payment provider webhook with HMAC-SHA256 verification',
        tags: ['Payments'],
        parameters: [
          {
            in: 'header',
            name: 'X-Signature',
            required: true,
            schema: { type: 'string' },
            example: 't=1735130000,v1=abcdef...',
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              example: {
                id: 'payment-event-001',
                type: 'payment.succeeded',
                data: {
                  order_id: 'order-uuid',
                  amount: 50000,
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Webhook processed or deduplicated' },
          '401': { description: 'Invalid or expired signature' },
          '409': { description: 'Amount mismatch' },
        },
      },
    },
    '/api/support/ask': {
      post: {
        summary: 'AI-powered customer support grounded in real order data',
        tags: ['Support'],
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              example: {
                order_id: 'order-uuid',
                question: 'Why is my order late?',
              },
            },
          },
        },
        responses: {
          '200': { description: 'Grounded support response with verified facts and estimates' },
        },
      },
    },
    '/api/eval/actors': {
      post: {
        summary: 'Provision evaluation actors (riders, restaurants, customers)',
        tags: ['Evaluation'],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              example: {
                riders: 5,
                restaurants: 2,
                customers: 10,
                near: { lat: 30.7333, lng: 76.7794 },
                rider_capacity: 2,
              },
            },
          },
        },
        responses: {
          '201': { description: 'Actors provisioned with JWT tokens' },
          '403': { description: 'Eval endpoints disabled' },
        },
      },
    },
  },
};
