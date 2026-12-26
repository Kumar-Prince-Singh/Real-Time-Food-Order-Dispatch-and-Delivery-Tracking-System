import { OrderStatus } from '@prisma/client';
import { etaService } from '../../src/services/eta.service';
import { haversineDistanceKm } from '../../src/utils/haversine';

describe('Haversine & ETA Calculation', () => {
  it('computes zero distance for identical coordinates', () => {
    expect(haversineDistanceKm(30.7333, 76.7794, 30.7333, 76.7794)).toBe(0);
  });

  it('computes approximate distance between two Chandigarh coordinates', () => {
    const dist = haversineDistanceKm(30.7415, 76.7681, 30.7333, 76.7794);
    expect(dist).toBeGreaterThan(1.0);
    expect(dist).toBeLessThan(2.0);
  });

  it('returns 0 ETA for DELIVERED orders', () => {
    const eta = etaService.calculateETA({
      orderStatus: OrderStatus.DELIVERED,
      restaurantLat: 30.7415,
      restaurantLng: 76.7681,
      deliveryLat: 30.7333,
      deliveryLng: 76.7794,
    });
    expect(eta.estimatedMinutes).toBe(0);
    expect(eta.estimatedDeliveryTime).toBeNull();
  });

  it('calculates approximate ETA using rider location when PICKED_UP', () => {
    const eta = etaService.calculateETA({
      orderStatus: OrderStatus.PICKED_UP,
      riderLat: 30.7400,
      riderLng: 76.7720,
      restaurantLat: 30.7415,
      restaurantLng: 76.7681,
      deliveryLat: 30.7333,
      deliveryLng: 76.7794,
    });
    expect(eta.estimatedMinutes).toBeGreaterThanOrEqual(1);
    expect(eta.isApproximate).toBe(true);
    expect(eta.estimatedDeliveryTime).not.toBeNull();
  });
});
