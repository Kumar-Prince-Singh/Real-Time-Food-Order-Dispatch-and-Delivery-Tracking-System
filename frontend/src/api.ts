export type OrderStatus =
  | 'PAYMENT_PENDING'
  | 'PLACED'
  | 'ACCEPTED'
  | 'READY'
  | 'PICKED_UP'
  | 'DELIVERED'
  | 'CANCELLED';

export interface AuthSession {
  token: string;
  user: {
    id: string;
    name: string;
    email: string;
    role: 'CUSTOMER' | 'RESTAURANT' | 'RIDER' | 'ADMIN';
    customerId?: string;
    restaurantId?: string;
    riderId?: string;
  };
}

export interface DemoActors {
  riders: Array<{ id: string; token: string; capacity: number }>;
  restaurants: Array<{ id: string; token: string }>;
  customers: Array<{ id: string; token: string }>;
}

export interface Restaurant {
  id: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  isOpen: boolean;
  avgPrepTimeMinutes: number;
}

export interface OrderSummary {
  id: string;
  status: OrderStatus;
  total: number;
  customerId: string;
  restaurantId: string;
  assignedRiderId: string | null;
  deliveryLatitude: number;
  deliveryLongitude: number;
  createdAt: string;
  restaurant?: { id: string; name: string; latitude: number; longitude: number };
  items?: Array<{ id: string; name: string; quantity: number; unitPrice: number }>;
  eta?: {
    estimatedMinutes: number | null;
    distanceKm: number | null;
    estimatedDeliveryTime: string | null;
    note: string;
  };
}

export interface RiderOffer {
  offer_id: string;
  order_id: string;
}

export interface SupportResponse {
  order_id: string;
  question: string;
  answer: string;
  source: string;
  verified_facts: {
    status: string;
    delay_classification: {
      category: string;
      isDelayed: boolean;
      supportingFacts: string[];
    };
  };
  estimates: {
    eta_minutes: number | null;
    distance_km: number | null;
    note: string | null;
  };
}

const WEBHOOK_SECRET = 'whsec_aiopen_r2_test';

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function apiFetch<T>(path: string, options: RequestInit = {}, token?: string): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error?.message || `HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  health: () => apiFetch<{ status: string; database: string; redis: string }>('/health'),

  login: (email: string, password: string) =>
    apiFetch<{ success: boolean; data: AuthSession }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  registerCustomer: (payload: { name: string; email: string; password: string; phone?: string }) =>
    apiFetch<{ success: boolean; data: AuthSession }>('/api/auth/register/customer', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  registerRestaurant: (payload: {
    name: string;
    email: string;
    password: string;
    restaurantName: string;
    address: string;
    latitude: number;
    longitude: number;
  }) =>
    apiFetch<{ success: boolean; data: AuthSession }>('/api/auth/register/restaurant', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  registerRider: (payload: { name: string; email: string; password: string; capacity?: number }) =>
    apiFetch<{ success: boolean; data: AuthSession }>('/api/auth/register/rider', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  provisionDemoCity: () =>
    apiFetch<DemoActors>('/api/eval/actors', {
      method: 'POST',
      body: JSON.stringify({
        riders: 5,
        restaurants: 2,
        customers: 3,
        near: { lat: 30.7333, lng: 76.7794 },
        rider_capacity: 2,
      }),
    }),

  listRestaurants: () => apiFetch<{ restaurants: Restaurant[] }>('/api/restaurants'),

  listOrders: (token: string) => apiFetch<{ orders: OrderSummary[] }>('/api/orders', {}, token),

  getOrder: (orderId: string, token: string) =>
    apiFetch<OrderSummary>(`/api/orders/${orderId}`, {}, token),

  createOrder: (
    token: string,
    idempotencyKey: string,
    payload: {
      restaurantId: string;
      items: Array<{ name: string; quantity: number; unitPrice: number }>;
      deliveryLatitude: number;
      deliveryLongitude: number;
    },
  ) =>
    apiFetch<OrderSummary>(
      '/api/orders',
      {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(payload),
      },
      token,
    ),

  simulatePaymentSuccess: async (orderId: string, amount: number) => {
    const payload = JSON.stringify({
      id: `ui-pay-${orderId}-${Date.now()}`,
      type: 'payment.succeeded',
      data: { order_id: orderId, amount },
    });
    const t = Math.floor(Date.now() / 1000);
    const sig = await hmacSha256Hex(WEBHOOK_SECRET, `${t}.${payload}`);
    return apiFetch<{ received: boolean; status: string }>('/api/payments/webhook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Signature': `t=${t},v1=${sig}`,
      },
      body: payload,
    });
  },

  updateOrderStatus: (orderId: string, status: OrderStatus, token: string) =>
    apiFetch<{ id: string; status: OrderStatus }>(
      `/api/orders/${orderId}/status`,
      {
        method: 'POST',
        body: JSON.stringify({ status }),
      },
      token,
    ),

  updateRiderLocation: (
    riderId: string,
    token: string,
    latitude: number,
    longitude: number,
    isOnline = true,
  ) =>
    apiFetch(
      `/api/riders/${riderId}/location`,
      {
        method: 'POST',
        body: JSON.stringify({ latitude, longitude, isOnline }),
      },
      token,
    ),

  getRiderOffers: (riderId: string, token: string) =>
    apiFetch<{ offers: RiderOffer[] }>(`/api/riders/${riderId}/offers`, {}, token),

  acceptOffer: (riderId: string, offerId: string, token: string) =>
    apiFetch(`/api/riders/${riderId}/offers/${offerId}/accept`, { method: 'POST' }, token),

  rejectOffer: (riderId: string, offerId: string, token: string) =>
    apiFetch(`/api/riders/${riderId}/offers/${offerId}/reject`, { method: 'POST' }, token),

  askSupport: (orderId: string, question: string, token: string) =>
    apiFetch<SupportResponse>(
      '/api/support/ask',
      {
        method: 'POST',
        body: JSON.stringify({ order_id: orderId, question }),
      },
      token,
    ),
};
