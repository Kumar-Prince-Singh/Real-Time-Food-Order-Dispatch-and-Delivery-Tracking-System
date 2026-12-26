import { Restaurant } from '../api';

interface MapProps {
  restaurants: Restaurant[];
  deliveryLat: number;
  deliveryLng: number;
  riderPos: { latitude: number; longitude: number } | null;
}

const CENTER_LAT = 30.7333;
const CENTER_LNG = 76.7794;
const SPAN = 0.04;

function project(lat: number, lng: number): { x: number; y: number } {
  const x = ((lng - (CENTER_LNG - SPAN / 2)) / SPAN) * 400;
  const y = (1 - (lat - (CENTER_LAT - SPAN / 2)) / SPAN) * 240;
  return {
    x: Math.max(16, Math.min(384, x)),
    y: Math.max(16, Math.min(224, y)),
  };
}

export function LiveCityMap({ restaurants, deliveryLat, deliveryLng, riderPos }: MapProps) {
  const customerPt = project(deliveryLat, deliveryLng);
  const riderPt = riderPos ? project(riderPos.latitude, riderPos.longitude) : null;

  return (
    <div style={{ background: '#0b101b', borderRadius: 10, border: '1px solid #2a3245', padding: 10 }}>
      <svg viewBox="0 0 400 240" style={{ width: '100%', height: 220, display: 'block' }}>
        <defs>
          <pattern id="grid" width="25" height="25" patternUnits="userSpaceOnUse">
            <path d="M 25 0 L 0 0 0 25" fill="none" stroke="#182133" strokeWidth="1" />
          </pattern>
        </defs>
        <rect width="400" height="240" fill="url(#grid)" />

        {restaurants.map((r) => {
          const pt = project(r.latitude, r.longitude);
          return (
            <g key={r.id}>
              <circle cx={pt.x} cy={pt.y} r="7" fill="#f59e0b" />
              <text x={pt.x + 10} y={pt.y + 4} fill="#fcd34d" fontSize="10">
                {r.name.slice(0, 14)}
              </text>
            </g>
          );
        })}

        <g>
          <circle cx={customerPt.x} cy={customerPt.y} r="7" fill="#3b82f6" />
          <text x={customerPt.x + 10} y={customerPt.y + 4} fill="#93c5fd" fontSize="10">
            Customer
          </text>
        </g>

        {riderPt && (
          <g>
            <circle cx={riderPt.x} cy={riderPt.y} r="9" fill="rgba(16, 185, 129, 0.25)" />
            <circle cx={riderPt.x} cy={riderPt.y} r="5" fill="#10b981" />
            <text x={riderPt.x + 10} y={riderPt.y + 4} fill="#6ee7b7" fontSize="10" fontWeight="bold">
              Rider (Live)
            </text>
          </g>
        )}
      </svg>
      <div className="row muted" style={{ marginTop: 6, fontSize: 11 }}>
        <span>🟡 Restaurant</span>
        <span>🔵 Customer Dropoff</span>
        <span>🟢 Assigned Rider</span>
      </div>
    </div>
  );
}
