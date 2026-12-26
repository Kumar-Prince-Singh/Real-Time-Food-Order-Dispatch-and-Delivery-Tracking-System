import { useState } from 'react';
import { X } from 'lucide-react';
import { api, AuthSession } from '../api';

interface AuthModalProps {
  onClose: () => void;
  onSuccess: (session: AuthSession) => void;
}

export function AuthModal({ onClose, onSuccess }: AuthModalProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [role, setRole] = useState<'CUSTOMER' | 'RESTAURANT' | 'RIDER'>('CUSTOMER');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [restaurantName, setRestaurantName] = useState('');
  const [address, setAddress] = useState('Sector 17, Chandigarh');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      if (mode === 'login') {
        const res = await api.login(email, password);
        onSuccess(res.data);
      } else if (role === 'CUSTOMER') {
        const res = await api.registerCustomer({ name, email, password });
        onSuccess(res.data);
      } else if (role === 'RESTAURANT') {
        const res = await api.registerRestaurant({
          name,
          email,
          password,
          restaurantName: restaurantName || `${name}'s Kitchen`,
          address,
          latitude: 30.739,
          longitude: 76.774,
        });
        onSuccess(res.data);
      } else {
        const res = await api.registerRider({ name, email, password, capacity: 2 });
        onSuccess(res.data);
      }
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ marginBottom: 16 }}>
          <h3 style={{ fontSize: 18, fontWeight: 800 }}>
            {mode === 'login' ? 'Sign In to Tomato Live' : 'Create an Account'}
          </h3>
          <button className="btn btn-secondary" style={{ padding: '6px 8px' }} onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="row" style={{ marginBottom: 16 }}>
          <button
            type="button"
            className={`btn ${mode === 'login' ? 'btn-primary' : 'btn-secondary'}`}
            style={{ flex: 1 }}
            onClick={() => setMode('login')}
          >
            Login
          </button>
          <button
            type="button"
            className={`btn ${mode === 'register' ? 'btn-primary' : 'btn-secondary'}`}
            style={{ flex: 1 }}
            onClick={() => setMode('register')}
          >
            Register
          </button>
        </div>

        {error && <div className="alert alert-error">{error}</div>}

        <form onSubmit={handleSubmit}>
          {mode === 'register' && (
            <>
              <div className="field">
                <label>Account Role</label>
                <select
                  className="select"
                  value={role}
                  onChange={(e) => setRole(e.target.value as 'CUSTOMER' | 'RESTAURANT' | 'RIDER')}
                >
                  <option value="CUSTOMER">Customer</option>
                  <option value="RESTAURANT">Restaurant</option>
                  <option value="RIDER">Delivery Rider</option>
                </select>
              </div>
              <div className="field">
                <label>Full Name</label>
                <input
                  className="input"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Aarav Sharma"
                />
              </div>
              {role === 'RESTAURANT' && (
                <>
                  <div className="field">
                    <label>Restaurant Name</label>
                    <input
                      className="input"
                      required
                      value={restaurantName}
                      onChange={(e) => setRestaurantName(e.target.value)}
                      placeholder="Spice Garden"
                    />
                  </div>
                  <div className="field">
                    <label>Address</label>
                    <input
                      className="input"
                      required
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                    />
                  </div>
                </>
              )}
            </>
          )}

          <div className="field">
            <label>Email</label>
            <input
              className="input"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
          </div>

          <div className="field">
            <label>Password (min 8 chars)</label>
            <input
              className="input"
              type="password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
            />
          </div>

          <button className="btn btn-primary" style={{ width: '100%', marginTop: 8 }} disabled={loading}>
            {loading ? 'Please wait...' : mode === 'login' ? 'Sign In' : 'Create Account'}
          </button>
        </form>
      </div>
    </div>
  );
}
