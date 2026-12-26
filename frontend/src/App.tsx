import { useEffect, useState } from 'react';
import {
  Bike,
  BookOpen,
  CheckCircle2,
  ChefHat,
  Clock,
  CreditCard,
  Home,
  LogIn,
  LogOut,
  MapPin,
  MessageSquare,
  Navigation,
  Plus,
  RefreshCw,
  ShoppingBag,
  Sparkles,
  Star,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  api,
  AuthSession,
  DemoActors,
  OrderSummary,
  Restaurant,
  RiderOffer,
  SupportResponse,
} from './api';
import { AuthModal } from './components/AuthModal';
import { LiveCityMap } from './components/LiveCityMap';

type Tab = 'home' | 'tracking' | 'restaurant' | 'rider';

interface MenuItem {
  id: string;
  name: string;
  description: string;
  unitPrice: number;
  image: string;
  tag: string;
  rating: string;
}

const MENU_ITEMS: MenuItem[] = [
  {
    id: 'butter-chicken',
    name: 'Butter Chicken & Garlic Naan',
    description: 'Slow-simmered tomato makhani gravy with char-grilled tandoori chicken and 2 butter naans.',
    unitPrice: 28000,
    image: '/images/dish-butter-chicken.jpg',
    tag: 'Bestseller',
    rating: '4.9',
  },
  {
    id: 'dum-biryani',
    name: 'Hyderabadi Saffron Dum Biryani',
    description: 'Long-grain basmati layered with caramelized onions, saffron, mint, and cooling raita.',
    unitPrice: 32000,
    image: '/images/dish-biryani.jpg',
    tag: 'Chef Special',
    rating: '4.8',
  },
  {
    id: 'wood-pizza',
    name: 'Wood-Fired Margherita Pizza',
    description: 'Hand-stretched sourdough crust, San Marzano tomatoes, fresh mozzarella, and sweet basil.',
    unitPrice: 35000,
    image: '/images/dish-pizza.jpg',
    tag: 'Wood-Fired',
    rating: '4.7',
  },
  {
    id: 'royal-thali',
    name: 'Chef’s Royal Feast Combo',
    description: 'Signature curry, saffron rice, crispy starters, and freshly baked artisan breads.',
    unitPrice: 45000,
    image: '/images/hero-feast.jpg',
    tag: 'Value Combo',
    rating: '4.9',
  },
  {
    id: 'smash-burger',
    name: 'Double Smash Cheeseburger',
    description: 'Double seared patties, melted aged cheddar, caramelized onions, and sea-salted fries.',
    unitPrice: 26000,
    image: '/images/dish-burger.jpg',
    tag: 'Hot & Crispy',
    rating: '4.8',
  },
];

const LIFECYCLE_STEPS = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED'];

export function App() {
  const [tab, setTab] = useState<Tab>('home');
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [session, setSession] = useState<AuthSession | null>(null);
  const [actors, setActors] = useState<DemoActors | null>(null);

  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [selectedRestaurantId, setSelectedRestaurantId] = useState('');
  const [selectedCustomerIdx, setSelectedCustomerIdx] = useState(0);
  const [selectedRestaurantIdx, setSelectedRestaurantIdx] = useState(0);
  const [selectedRiderIdx, setSelectedRiderIdx] = useState(0);

  const [cart, setCart] = useState<Array<{ name: string; quantity: number; unitPrice: number }>>([
    { name: 'Butter Chicken & Garlic Naan', quantity: 1, unitPrice: 28000 },
  ]);
  const [deliveryLat, setDeliveryLat] = useState(30.7333);
  const [deliveryLng, setDeliveryLng] = useState(76.7794);
  const [idemKey, setIdemKey] = useState(() => `ui-order-${Date.now()}`);

  const [activeOrder, setActiveOrder] = useState<OrderSummary | null>(null);
  const [restaurantOrders, setRestaurantOrders] = useState<OrderSummary[]>([]);
  const [riderOrders, setRiderOrders] = useState<OrderSummary[]>([]);
  const [riderOffers, setRiderOffers] = useState<RiderOffer[]>([]);

  const [riderLat, setRiderLat] = useState(30.738);
  const [riderLng, setRiderLng] = useState(76.772);
  const [liveRiderPos, setLiveRiderPos] = useState<{ latitude: number; longitude: number } | null>(
    null,
  );
  const [liveEta, setLiveEta] = useState<{ estimatedMinutes: number | null; note?: string } | null>(
    null,
  );
  const [sseEvents, setSseEvents] = useState<string[]>([]);

  const [supportQuestion, setSupportQuestion] = useState('Why is my order taking time?');
  const [supportAnswer, setSupportAnswer] = useState<SupportResponse | null>(null);

  const [loading, setLoading] = useState(false);
  const [banner, setBanner] = useState<{ type: 'error' | 'success'; text: string } | null>(null);

  const customerToken =
    session?.user.role === 'CUSTOMER' ? session.token : actors?.customers[selectedCustomerIdx]?.token;
  const restaurantToken =
    session?.user.role === 'RESTAURANT'
      ? session.token
      : actors?.restaurants[selectedRestaurantIdx]?.token;
  const riderActor =
    session?.user.role === 'RIDER' && session.user.riderId
      ? { id: session.user.riderId, token: session.token }
      : actors?.riders[selectedRiderIdx];

  useEffect(() => {
    api
      .listRestaurants()
      .then((res) => {
        setRestaurants(res.restaurants);
        if (res.restaurants[0]) setSelectedRestaurantId(res.restaurants[0].id);
      })
      .catch(() => undefined);
  }, []);

  // Subscribe to SSE live tracking for the active customer order
  useEffect(() => {
    if (!activeOrder?.id || !customerToken) return;

    const es = new EventSource(
      `/api/orders/${activeOrder.id}/track?token=${encodeURIComponent(customerToken)}`,
    );

    const pushLog = (msg: string) =>
      setSseEvents((prev) => [`${new Date().toLocaleTimeString()} — ${msg}`, ...prev].slice(0, 12));

    es.addEventListener('snapshot', (e) => {
      const data = JSON.parse((e as MessageEvent).data);
      setActiveOrder((prev) =>
        prev ? { ...prev, status: data.status, assignedRiderId: data.assignedRiderId } : prev,
      );
      if (data.riderLocation?.latitude) setLiveRiderPos(data.riderLocation);
      if (data.eta) setLiveEta(data.eta);
      pushLog(`Snapshot: status=${data.status}`);
    });

    es.addEventListener('ORDER_STATUS_CHANGED', (e) => {
      const data = JSON.parse((e as MessageEvent).data);
      setActiveOrder((prev) => (prev ? { ...prev, status: data.data.status } : prev));
      if (data.data.eta) setLiveEta(data.data.eta);
      pushLog(`Status -> ${data.data.status}`);
    });

    es.addEventListener('RIDER_ASSIGNED', (e) => {
      const data = JSON.parse((e as MessageEvent).data);
      setActiveOrder((prev) => (prev ? { ...prev, assignedRiderId: data.data.riderId } : prev));
      if (data.data.latitude) {
        setLiveRiderPos({ latitude: data.data.latitude, longitude: data.data.longitude });
      }
      if (data.data.eta) setLiveEta(data.data.eta);
      pushLog(`Rider assigned: ${data.data.riderId.slice(0, 8)}...`);
    });

    es.addEventListener('RIDER_LOCATION_UPDATED', (e) => {
      const data = JSON.parse((e as MessageEvent).data);
      setLiveRiderPos({ latitude: data.data.latitude, longitude: data.data.longitude });
      if (data.data.eta) setLiveEta(data.data.eta);
      pushLog(`Rider moved (${data.data.latitude.toFixed(4)}, ${data.data.longitude.toFixed(4)})`);
    });

    es.addEventListener('ORDER_PICKED_UP', () => {
      setActiveOrder((prev) => (prev ? { ...prev, status: 'PICKED_UP' } : prev));
      pushLog('Order picked up by rider!');
    });

    es.addEventListener('ORDER_DELIVERED', () => {
      setActiveOrder((prev) => (prev ? { ...prev, status: 'DELIVERED' } : prev));
      pushLog('Order delivered!');
    });

    return () => {
      es.close();
    };
  }, [activeOrder?.id, customerToken]);

  function addToCart(item: MenuItem) {
    setCart((prev) => {
      const existing = prev.find((c) => c.name === item.name);
      if (existing) {
        return prev.map((c) => (c.name === item.name ? { ...c, quantity: c.quantity + 1 } : c));
      }
      return [...prev, { name: item.name, quantity: 1, unitPrice: item.unitPrice }];
    });
    setBanner({ type: 'success', text: `Added ${item.name} to your cart.` });
  }

  async function handleProvisionCity() {
    setLoading(true);
    setBanner(null);
    try {
      const provisioned = await api.provisionDemoCity();
      setActors(provisioned);
      const restRes = await api.listRestaurants();
      setRestaurants(restRes.restaurants);
      if (provisioned.restaurants[0]) {
        setSelectedRestaurantId(provisioned.restaurants[0].id);
      }
      setBanner({
        type: 'success',
        text: `Provisioned ${provisioned.riders.length} riders, ${provisioned.restaurants.length} restaurants, and ${provisioned.customers.length} customers near Chandigarh.`,
      });
    } catch (err) {
      setBanner({ type: 'error', text: (err as Error).message });
    } finally {
      setLoading(false);
    }
  }

  async function handlePlaceOrder() {
    if (!customerToken || !selectedRestaurantId || cart.length === 0) return;
    setLoading(true);
    setBanner(null);
    try {
      const created = await api.createOrder(customerToken, idemKey, {
        restaurantId: selectedRestaurantId,
        items: cart,
        deliveryLatitude: deliveryLat,
        deliveryLongitude: deliveryLng,
      });
      setActiveOrder(created);
      setLiveRiderPos(null);
      setSseEvents([]);
      setTab('tracking');
      setBanner({
        type: 'success',
        text: `Order ${created.id.slice(0, 8)}... created! Verify payment below to start kitchen prep.`,
      });
    } catch (err) {
      setBanner({ type: 'error', text: (err as Error).message });
    } finally {
      setLoading(false);
    }
  }

  async function handlePayOrder() {
    if (!activeOrder) return;
    setLoading(true);
    setBanner(null);
    try {
      const res = await api.simulatePaymentSuccess(activeOrder.id, activeOrder.total);
      setActiveOrder((prev) => (prev ? { ...prev, status: 'PLACED' } : prev));
      setBanner({ type: 'success', text: `Payment verified via HMAC webhook -> ${res.status}` });
    } catch (err) {
      setBanner({ type: 'error', text: (err as Error).message });
    } finally {
      setLoading(false);
    }
  }

  async function refreshRestaurantOrders() {
    if (!restaurantToken) return;
    try {
      const res = await api.listOrders(restaurantToken);
      setRestaurantOrders(res.orders);
    } catch (err) {
      setBanner({ type: 'error', text: (err as Error).message });
    }
  }

  async function refreshRiderData() {
    if (!riderActor) return;
    try {
      const [offersRes, ordersRes] = await Promise.all([
        api.getRiderOffers(riderActor.id, riderActor.token),
        api.listOrders(riderActor.token),
      ]);
      setRiderOffers(offersRes.offers);
      setRiderOrders(ordersRes.orders);
    } catch (err) {
      setBanner({ type: 'error', text: (err as Error).message });
    }
  }

  async function handleAskSupport() {
    if (!activeOrder || !customerToken) return;
    setLoading(true);
    try {
      const res = await api.askSupport(activeOrder.id, supportQuestion, customerToken);
      setSupportAnswer(res);
    } catch (err) {
      setBanner({ type: 'error', text: (err as Error).message });
    } finally {
      setLoading(false);
    }
  }

  const cartTotal = cart.reduce((sum, c) => sum + c.quantity * c.unitPrice, 0);

  return (
    <>
      <nav className="navbar">
        <div className="navbar-inner">
          <div className="brand" onClick={() => setTab('home')}>
            <div className="brand-badge">T</div>
            <div>
              <h1>Tomato Live</h1>
              <p>Real-Time Dispatch &amp; Delivery Platform</p>
            </div>
          </div>

          <div className="nav-links">
            <button
              className={`nav-btn ${tab === 'home' ? 'active' : ''}`}
              onClick={() => setTab('home')}
            >
              <Home size={15} /> Explore &amp; Order
            </button>
            <button
              className={`nav-btn ${tab === 'tracking' ? 'active' : ''}`}
              onClick={() => setTab('tracking')}
            >
              <Navigation size={15} /> Live Tracking
            </button>
            <button
              className={`nav-btn ${tab === 'restaurant' ? 'active' : ''}`}
              onClick={() => {
                setTab('restaurant');
                refreshRestaurantOrders();
              }}
            >
              <ChefHat size={15} /> Restaurant
            </button>
            <button
              className={`nav-btn ${tab === 'rider' ? 'active' : ''}`}
              onClick={() => {
                setTab('rider');
                refreshRiderData();
              }}
            >
              <Bike size={15} /> Rider
            </button>
            <a className="nav-btn" href="http://localhost:5000/docs" target="_blank" rel="noreferrer">
              <BookOpen size={15} /> API Docs
            </a>

            <button className="btn btn-amber" onClick={handleProvisionCity} disabled={loading}>
              <Sparkles size={15} /> {actors ? 'Demo City Ready' : 'Provision Demo City'}
            </button>

            {session ? (
              <button className="btn btn-secondary" onClick={() => setSession(null)}>
                <LogOut size={15} /> {session.user.name.split(' ')[0]} ({session.user.role})
              </button>
            ) : (
              <button className="btn btn-primary" onClick={() => setShowAuthModal(true)}>
                <LogIn size={15} /> Login / Register
              </button>
            )}
          </div>
        </div>
      </nav>

      <div className="app-shell">
        {banner && (
          <div className={`alert ${banner.type === 'error' ? 'alert-error' : 'alert-success'}`}>
            {banner.text}
          </div>
        )}

        {tab === 'home' && (
          <>
            <section className="hero">
              <img src="/images/hero-feast.jpg" alt="Gourmet food spread" className="hero-bg" />
              <div className="hero-overlay" />
              <div className="hero-content">
                <div className="hero-tag">
                  <Sparkles size={13} /> Powered by BullMQ + Redis GEO + PostgreSQL Locks
                </div>
                <h2>Crave it. Order it. Track every meter live.</h2>
                <p>
                  Experience sub-second idempotent ordering, HMAC-verified payments, asynchronous
                  nearest-rider dispatch, and real-time SSE delivery tracking.
                </p>
                <div className="hero-actions">
                  <button
                    className="btn btn-primary"
                    onClick={() => {
                      if (!actors && !session) {
                        handleProvisionCity();
                      } else {
                        document.getElementById('menu-section')?.scrollIntoView({ behavior: 'smooth' });
                      }
                    }}
                  >
                    <ShoppingBag size={16} />{' '}
                    {!actors && !session ? 'Launch Instant Demo & Order' : 'Browse Menu'}
                  </button>
                  {!session && (
                    <button className="btn btn-secondary" onClick={() => setShowAuthModal(true)}>
                      <LogIn size={16} /> Sign In / Create Account
                    </button>
                  )}
                </div>
              </div>
            </section>

            <section className="stats-strip">
              <div className="stat-card">
                <div className="stat-value">50,000+</div>
                <div className="stat-label">Daily City Order Capacity</div>
              </div>
              <div className="stat-card">
                <div className="stat-value">&lt; 30 sec</div>
                <div className="stat-label">Offer Timeout &amp; Auto-Reassign</div>
              </div>
              <div className="stat-card">
                <div className="stat-value">Redis GEO</div>
                <div className="stat-label">5-Second Live Rider Discovery</div>
              </div>
              <div className="stat-card">
                <div className="stat-value">0 Violations</div>
                <div className="stat-label">PostgreSQL Row-Locked Capacity</div>
              </div>
            </section>

            <div className="section-header">
              <h3>Featured Partner Kitchens</h3>
              <span className="muted">{restaurants.length} active kitchen(s)</span>
            </div>

            {restaurants.length === 0 ? (
              <div className="card" style={{ marginBottom: 28 }}>
                <p className="muted">
                  No restaurants loaded yet. Click <strong>Provision Demo City</strong> in the top
                  bar or register a Restaurant account to create kitchens.
                </p>
              </div>
            ) : (
              <div className="cards-grid">
                {restaurants.slice(0, 4).map((r) => (
                  <div key={r.id} className="food-card">
                    <div className="food-card-img-wrap">
                      <img
                        src="/images/restaurant-kitchen.jpg"
                        alt={r.name}
                        className="food-card-img"
                      />
                      <span className="food-card-badge">
                        <Clock size={11} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                        {r.avgPrepTimeMinutes} min prep
                      </span>
                    </div>
                    <div className="food-card-body">
                      <div>
                        <div className="row">
                          <span className="food-card-title">{r.name}</span>
                          <span className="pill pill-green">
                            <Star size={10} /> 4.8
                          </span>
                        </div>
                        <p className="food-card-sub">{r.address}</p>
                      </div>
                      <button
                        className={`btn ${
                          selectedRestaurantId === r.id ? 'btn-primary' : 'btn-secondary'
                        }`}
                        onClick={() => setSelectedRestaurantId(r.id)}
                      >
                        {selectedRestaurantId === r.id ? 'Selected Kitchen ✓' : 'Order From Here'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div id="menu-section" className="section-header">
              <h3>Popular Dishes</h3>
              <span className="muted">Click Add to build your order</span>
            </div>

            <div className="cards-grid">
              {MENU_ITEMS.map((item) => (
                <div key={item.id} className="food-card">
                  <div className="food-card-img-wrap">
                    <img src={item.image} alt={item.name} className="food-card-img" />
                    <span className="food-card-badge">{item.tag}</span>
                  </div>
                  <div className="food-card-body">
                    <div>
                      <div className="row">
                        <span className="food-card-title">{item.name}</span>
                        <span className="pill pill-amber">★ {item.rating}</span>
                      </div>
                      <p className="food-card-sub" style={{ marginTop: 4 }}>
                        {item.description}
                      </p>
                    </div>
                    <div className="row" style={{ marginTop: 6 }}>
                      <strong style={{ fontSize: 15 }}>
                        ₹{(item.unitPrice / 100).toFixed(2)}
                      </strong>
                      <button className="btn btn-primary" onClick={() => addToCart(item)}>
                        <Plus size={14} /> Add to Cart
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="card">
              <div className="card-title">
                <span>Your Cart &amp; Idempotent Checkout</span>
                {actors && !session && (
                  <select
                    className="select"
                    style={{ width: 'auto' }}
                    value={selectedCustomerIdx}
                    onChange={(e) => setSelectedCustomerIdx(Number(e.target.value))}
                  >
                    {actors.customers.map((c, idx) => (
                      <option key={c.id} value={idx}>
                        Demo Customer #{idx + 1}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {cart.length === 0 ? (
                <p className="muted">Your cart is empty. Add a dish above!</p>
              ) : (
                <>
                  {cart.map((c) => (
                    <div key={c.name} className="list-item row">
                      <div>
                        <strong>{c.name}</strong>
                        <div className="muted">
                          Qty: {c.quantity} × ₹{(c.unitPrice / 100).toFixed(2)}
                        </div>
                      </div>
                      <div className="row">
                        <strong>₹{((c.quantity * c.unitPrice) / 100).toFixed(2)}</strong>
                        <button
                          className="btn btn-secondary"
                          style={{ padding: '6px 8px' }}
                          onClick={() => setCart((prev) => prev.filter((x) => x.name !== c.name))}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  ))}

                  <div className="grid-2" style={{ gap: 12, marginTop: 12 }}>
                    <div className="field">
                      <label>Delivery Coordinates (Lat, Lng)</label>
                      <div className="row">
                        <input
                          className="input"
                          type="number"
                          step="0.0005"
                          value={deliveryLat}
                          onChange={(e) => setDeliveryLat(Number(e.target.value))}
                        />
                        <input
                          className="input"
                          type="number"
                          step="0.0005"
                          value={deliveryLng}
                          onChange={(e) => setDeliveryLng(Number(e.target.value))}
                        />
                      </div>
                    </div>
                    <div className="field">
                      <label>Idempotency-Key</label>
                      <div className="row">
                        <input
                          className="input mono"
                          value={idemKey}
                          onChange={(e) => setIdemKey(e.target.value)}
                        />
                        <button
                          className="btn btn-secondary"
                          onClick={() => setIdemKey(`ui-order-${Date.now()}`)}
                        >
                          New Key
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="row" style={{ marginTop: 10 }}>
                    <strong style={{ fontSize: 16 }}>
                      Total: ₹{(cartTotal / 100).toFixed(2)} ({cartTotal} minor units)
                    </strong>
                    <button
                      className="btn btn-primary"
                      disabled={!customerToken || !selectedRestaurantId || loading}
                      onClick={handlePlaceOrder}
                    >
                      <ShoppingBag size={15} /> Place Order &amp; Track Live
                    </button>
                  </div>
                </>
              )}
            </div>
          </>
        )}

        {tab === 'tracking' && (
          <div className="grid-2">
            <div className="card">
              <div className="card-title">
                <span>Live Order Tracking (SSE)</span>
                {activeOrder && <span className="pill pill-blue">{activeOrder.status}</span>}
              </div>

              {activeOrder ? (
                <>
                  {activeOrder.status === 'PAYMENT_PENDING' && (
                    <div className="alert" style={{ marginBottom: 14 }}>
                      <div className="row">
                        <span>Order is awaiting payment webhook verification.</span>
                        <button className="btn btn-success" onClick={handlePayOrder} disabled={loading}>
                          <CreditCard size={15} /> Verify Payment Webhook
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="stepper">
                    {LIFECYCLE_STEPS.map((step) => {
                      const currentIdx = LIFECYCLE_STEPS.indexOf(activeOrder.status);
                      const stepIdx = LIFECYCLE_STEPS.indexOf(step);
                      const done = currentIdx >= stepIdx;
                      return (
                        <div key={step} className={`step ${done ? 'done' : ''}`}>
                          {step}
                        </div>
                      );
                    })}
                  </div>

                  <LiveCityMap
                    restaurants={restaurants}
                    deliveryLat={deliveryLat}
                    deliveryLng={deliveryLng}
                    riderPos={liveRiderPos}
                  />

                  <div className="row" style={{ marginTop: 12 }}>
                    <span className="muted">
                      Order ID: <strong className="mono">{activeOrder.id}</strong>
                    </span>
                    <span className="muted">
                      Approx ETA:{' '}
                      <strong>
                        {liveEta?.estimatedMinutes != null ? `${liveEta.estimatedMinutes} min` : '—'}
                      </strong>
                    </span>
                  </div>

                  <div style={{ marginTop: 12, maxHeight: 130, overflowY: 'auto' }}>
                    {sseEvents.map((ev, i) => (
                      <div key={i} className="muted mono">
                        {ev}
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <p className="muted">
                  No active order yet. Go to <strong>Explore &amp; Order</strong> to place an order.
                </p>
              )}
            </div>

            <div className="card">
              <div className="card-title">
                <span>
                  <MessageSquare size={15} style={{ verticalAlign: 'middle', marginRight: 6 }} />
                  AI Customer Support
                </span>
              </div>
              <p className="muted" style={{ marginBottom: 12 }}>
                Grounded in real PostgreSQL order state, Redis GEO rider location, and Haversine ETA.
              </p>
              <div className="row">
                <input
                  className="input"
                  value={supportQuestion}
                  onChange={(e) => setSupportQuestion(e.target.value)}
                  placeholder="Ask: Where is my order? Why is my order late?"
                />
                <button
                  className="btn btn-primary"
                  disabled={!activeOrder || !customerToken || loading}
                  onClick={handleAskSupport}
                >
                  Ask Support
                </button>
              </div>
              {supportAnswer && (
                <div className="list-item" style={{ marginTop: 14 }}>
                  <div className="row" style={{ marginBottom: 8 }}>
                    <span className="pill pill-green">{supportAnswer.source}</span>
                    <span className="pill pill-amber">
                      Delay: {supportAnswer.verified_facts.delay_classification.category}
                    </span>
                  </div>
                  <p style={{ fontSize: 13 }}>{supportAnswer.answer}</p>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'restaurant' && (
          <div className="card">
            <div className="card-title">
              <span>Restaurant Kitchen Queue</span>
              <div className="row">
                {actors && !session && (
                  <select
                    className="select"
                    style={{ width: 'auto' }}
                    value={selectedRestaurantIdx}
                    onChange={(e) => setSelectedRestaurantIdx(Number(e.target.value))}
                  >
                    {actors.restaurants.map((r, idx) => (
                      <option key={r.id} value={idx}>
                        Restaurant #{idx + 1} ({r.id.slice(0, 6)})
                      </option>
                    ))}
                  </select>
                )}
                <button className="btn btn-secondary" onClick={refreshRestaurantOrders}>
                  <RefreshCw size={14} /> Refresh
                </button>
              </div>
            </div>

            {restaurantOrders.length === 0 ? (
              <p className="muted">
                No orders yet for this restaurant. Place &amp; verify payment for an order first.
              </p>
            ) : (
              restaurantOrders.map((ord) => (
                <div key={ord.id} className="list-item row">
                  <div>
                    <div className="mono">Order {ord.id}</div>
                    <div className="muted">
                      Status: <strong>{ord.status}</strong> | Total: ₹{(ord.total / 100).toFixed(2)}
                    </div>
                  </div>
                  <div className="row">
                    {ord.status === 'PLACED' && (
                      <button
                        className="btn btn-success"
                        onClick={async () => {
                          await api.updateOrderStatus(ord.id, 'ACCEPTED', restaurantToken!);
                          refreshRestaurantOrders();
                        }}
                      >
                        Accept Order
                      </button>
                    )}
                    {ord.status === 'ACCEPTED' && (
                      <button
                        className="btn btn-primary"
                        onClick={async () => {
                          await api.updateOrderStatus(ord.id, 'READY', restaurantToken!);
                          refreshRestaurantOrders();
                          setBanner({
                            type: 'success',
                            text: 'Order marked READY -> Outbox published dispatch job to BullMQ!',
                          });
                        }}
                      >
                        Mark READY (Trigger Dispatch)
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'rider' && (
          <div className="grid-2">
            <div className="card">
              <div className="card-title">
                <span>Rider Location &amp; Offers</span>
                <div className="row">
                  {actors && !session && (
                    <select
                      className="select"
                      style={{ width: 'auto' }}
                      value={selectedRiderIdx}
                      onChange={(e) => setSelectedRiderIdx(Number(e.target.value))}
                    >
                      {actors.riders.map((r, idx) => (
                        <option key={r.id} value={idx}>
                          Rider #{idx + 1} ({r.id.slice(0, 6)})
                        </option>
                      ))}
                    </select>
                  )}
                  <button className="btn btn-secondary" onClick={refreshRiderData}>
                    <RefreshCw size={14} /> Refresh
                  </button>
                </div>
              </div>

              <div className="grid-2" style={{ gap: 10 }}>
                <div className="field">
                  <label>Latitude</label>
                  <input
                    className="input"
                    type="number"
                    step="0.001"
                    value={riderLat}
                    onChange={(e) => setRiderLat(Number(e.target.value))}
                  />
                </div>
                <div className="field">
                  <label>Longitude</label>
                  <input
                    className="input"
                    type="number"
                    step="0.001"
                    value={riderLng}
                    onChange={(e) => setRiderLng(Number(e.target.value))}
                  />
                </div>
              </div>

              <div className="row" style={{ marginBottom: 16 }}>
                <button
                  className="btn btn-primary"
                  disabled={!riderActor}
                  onClick={async () => {
                    await api.updateRiderLocation(riderActor!.id, riderActor!.token, riderLat, riderLng);
                    setBanner({ type: 'success', text: 'Location pinged to Redis GEO!' });
                  }}
                >
                  <MapPin size={14} /> Send GPS Ping
                </button>
                <button
                  className="btn btn-secondary"
                  disabled={!riderActor}
                  onClick={async () => {
                    const nextLat = riderLat - 0.001;
                    const nextLng = riderLng + 0.001;
                    setRiderLat(nextLat);
                    setRiderLng(nextLng);
                    await api.updateRiderLocation(riderActor!.id, riderActor!.token, nextLat, nextLng);
                  }}
                >
                  <Navigation size={14} /> Move Step
                </button>
              </div>

              <div className="card-title">Pending Delivery Offers</div>
              {riderOffers.length === 0 ? (
                <p className="muted">No pending offers for this rider right now.</p>
              ) : (
                riderOffers.map((offer) => (
                  <div key={offer.offer_id} className="list-item row">
                    <div className="mono">Order {offer.order_id.slice(0, 12)}...</div>
                    <div className="row">
                      <button
                        className="btn btn-success"
                        onClick={async () => {
                          await api.acceptOffer(riderActor!.id, offer.offer_id, riderActor!.token);
                          refreshRiderData();
                        }}
                      >
                        <CheckCircle2 size={14} /> Accept
                      </button>
                      <button
                        className="btn btn-secondary"
                        onClick={async () => {
                          await api.rejectOffer(riderActor!.id, offer.offer_id, riderActor!.token);
                          refreshRiderData();
                        }}
                      >
                        <XCircle size={14} /> Reject
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="card">
              <div className="card-title">Assigned Deliveries</div>
              {riderOrders.length === 0 ? (
                <p className="muted">No assigned orders for this rider.</p>
              ) : (
                riderOrders.map((ord) => (
                  <div key={ord.id} className="list-item row">
                    <div>
                      <div className="mono">Order {ord.id.slice(0, 12)}...</div>
                      <div className="muted">Status: {ord.status}</div>
                    </div>
                    <div className="row">
                      {ord.status === 'READY' && (
                        <button
                          className="btn btn-amber"
                          onClick={async () => {
                            await api.updateOrderStatus(ord.id, 'PICKED_UP', riderActor!.token);
                            refreshRiderData();
                          }}
                        >
                          Mark PICKED_UP
                        </button>
                      )}
                      {ord.status === 'PICKED_UP' && (
                        <button
                          className="btn btn-success"
                          onClick={async () => {
                            await api.updateOrderStatus(ord.id, 'DELIVERED', riderActor!.token);
                            refreshRiderData();
                          }}
                        >
                          Mark DELIVERED
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      {showAuthModal && (
        <AuthModal
          onClose={() => setShowAuthModal(false)}
          onSuccess={(s) => {
            setSession(s);
            setBanner({
              type: 'success',
              text: `Signed in as ${s.user.name} (${s.user.role}).`,
            });
          }}
        />
      )}
    </>
  );
}

export default App;
