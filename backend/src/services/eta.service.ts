import { OrderStatus } from '@prisma/client';
import { env } from '../config/env';
import { haversineDistanceKm } from '../utils/haversine';

export interface ETAResult {
  estimatedMinutes: number | null;
  distanceKm: number | null;
  estimatedDeliveryTime: string | null;
  isApproximate: true;
  note: string;
}

/**
 * Computes approximate ETA using Haversine distance and configurable average rider speed.
 * Note: Does not include live traffic unless a real traffic provider is integrated.
 */
export class EtaService {
  calculateETA(params: {
    orderStatus: OrderStatus;
    riderLat?: number | null;
    riderLng?: number | null;
    restaurantLat: number;
    restaurantLng: number;
    deliveryLat: number;
    deliveryLng: number;
    estimatedPrepMinutes?: number;
  }): ETAResult {
    const {
      orderStatus,
      riderLat,
      riderLng,
      restaurantLat,
      restaurantLng,
      deliveryLat,
      deliveryLng,
      estimatedPrepMinutes = 15,
    } = params;

    if (orderStatus === OrderStatus.DELIVERED || orderStatus === OrderStatus.CANCELLED) {
      return {
        estimatedMinutes: 0,
        distanceKm: 0,
        estimatedDeliveryTime: null,
        isApproximate: true,
        note: `Order is already ${orderStatus}.`,
      };
    }

    const speedKmh = env.AVERAGE_RIDER_SPEED_KMH;
    let totalDistanceKm = 0;
    let prepMinutesRemaining = 0;

    if (orderStatus === OrderStatus.PICKED_UP && riderLat != null && riderLng != null) {
      totalDistanceKm = haversineDistanceKm(riderLat, riderLng, deliveryLat, deliveryLng);
    } else if (riderLat != null && riderLng != null) {
      const toRestaurant = haversineDistanceKm(riderLat, riderLng, restaurantLat, restaurantLng);
      const toCustomer = haversineDistanceKm(restaurantLat, restaurantLng, deliveryLat, deliveryLng);
      totalDistanceKm = toRestaurant + toCustomer;
      if (orderStatus === OrderStatus.PLACED || orderStatus === OrderStatus.ACCEPTED) {
        prepMinutesRemaining = estimatedPrepMinutes;
      }
    } else {
      // No rider assigned yet: estimate restaurant -> customer + prep
      totalDistanceKm = haversineDistanceKm(restaurantLat, restaurantLng, deliveryLat, deliveryLng);
      if (
        orderStatus === OrderStatus.PAYMENT_PENDING ||
        orderStatus === OrderStatus.PLACED ||
        orderStatus === OrderStatus.ACCEPTED
      ) {
        prepMinutesRemaining = estimatedPrepMinutes;
      } else {
        prepMinutesRemaining = 5; // Dispatch buffer
      }
    }

    const travelMinutes = (totalDistanceKm / speedKmh) * 60;
    const estimatedMinutes = Math.max(1, Math.ceil(travelMinutes + prepMinutesRemaining));
    const estimatedDeliveryTime = new Date(Date.now() + estimatedMinutes * 60 * 1000).toISOString();

    return {
      estimatedMinutes,
      distanceKm: Number(totalDistanceKm.toFixed(2)),
      estimatedDeliveryTime,
      isApproximate: true,
      note: `Approximate ETA based on Haversine distance and average speed (${speedKmh} km/h); live traffic data is not integrated.`,
    };
  }
}

export const etaService = new EtaService();
