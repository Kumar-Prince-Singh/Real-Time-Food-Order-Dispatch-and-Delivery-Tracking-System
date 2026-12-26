import { OrderStatus, PaymentStatus, UserRole } from '@prisma/client';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { prisma } from '../config/prisma';
import { ForbiddenError, NotFoundError } from '../utils/errors';
import { AuthUser } from '../types/express';
import { etaService } from './eta.service';
import { locationService } from './location.service';

export type DelayCategory =
  | 'RESTAURANT_PREPARATION_DELAY'
  | 'RIDER_UNAVAILABLE'
  | 'RIDER_ASSIGNMENT_DELAY'
  | 'TRAFFIC_DELAY'
  | 'RIDER_LOCATION_STALE'
  | 'PAYMENT_DELAY'
  | 'UNKNOWN';

export class SupportService {
  async getOrderDetails(orderId: string) {
    return prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: true,
        payment: true,
        restaurant: {
          select: {
            id: true,
            name: true,
            latitude: true,
            longitude: true,
            avgPrepTimeMinutes: true,
          },
        },
        assignedRider: {
          select: {
            id: true,
            isOnline: true,
            lastLocationUpdate: true,
            user: { select: { name: true } },
          },
        },
      },
    });
  }

  async getOrderStatus(orderId: string) {
    return prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        status: true,
        assignedRiderId: true,
        dispatchAttempts: true,
        dispatchFailureReason: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  async getRiderLocation(orderId: string) {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { assignedRiderId: true },
    });
    if (!order?.assignedRiderId) {
      return null;
    }
    const loc = await locationService.getRiderLatestLocation(order.assignedRiderId);
    return {
      riderId: order.assignedRiderId,
      ...loc,
    };
  }

  async calculateETA(orderId: string) {
    const order = await this.getOrderDetails(orderId);
    if (!order) return null;
    const riderLoc = order.assignedRiderId
      ? await locationService.getRiderLatestLocation(order.assignedRiderId)
      : null;

    return etaService.calculateETA({
      orderStatus: order.status,
      riderLat: riderLoc?.latitude,
      riderLng: riderLoc?.longitude,
      restaurantLat: order.restaurant.latitude,
      restaurantLng: order.restaurant.longitude,
      deliveryLat: order.deliveryLatitude,
      deliveryLng: order.deliveryLongitude,
      estimatedPrepMinutes: order.estimatedPrepMinutes,
    });
  }

  async getOrderTimeline(orderId: string) {
    return prisma.orderTimeline.findMany({
      where: { orderId },
      orderBy: { createdAt: 'asc' },
    });
  }

  async classifyDelayReason(orderId: string): Promise<{
    category: DelayCategory;
    isDelayed: boolean;
    supportingFacts: string[];
  }> {
    const order = await this.getOrderDetails(orderId);
    if (!order) {
      return {
        category: 'UNKNOWN',
        isDelayed: false,
        supportingFacts: ['Order not found.'],
      };
    }

    const nowMs = Date.now();
    const ageMinutes = Math.round((nowMs - order.createdAt.getTime()) / 60000);
    const facts: string[] = [
      `Order status is ${order.status}.`,
      `Order was created ${ageMinutes} minute(s) ago.`,
    ];

    if (order.status === OrderStatus.PAYMENT_PENDING || order.payment?.status === PaymentStatus.PENDING) {
      facts.push(`Payment status is ${order.payment?.status ?? 'PENDING'}.`);
      return {
        category: 'PAYMENT_DELAY',
        isDelayed: ageMinutes >= 2,
        supportingFacts: facts,
      };
    }

    if (order.status === OrderStatus.PLACED || order.status === OrderStatus.ACCEPTED) {
      const expectedPrep = order.estimatedPrepMinutes || order.restaurant.avgPrepTimeMinutes;
      const isDelayed = ageMinutes > expectedPrep;
      facts.push(`Restaurant estimated preparation time is ${expectedPrep} minute(s).`);
      return {
        category: 'RESTAURANT_PREPARATION_DELAY',
        isDelayed,
        supportingFacts: facts,
      };
    }

    if (order.status === OrderStatus.READY && !order.assignedRiderId) {
      if (order.dispatchFailureReason) {
        facts.push(`Dispatch reported: ${order.dispatchFailureReason}`);
        return {
          category: 'RIDER_UNAVAILABLE',
          isDelayed: true,
          supportingFacts: facts,
        };
      }
      facts.push(`Dispatch attempts made: ${order.dispatchAttempts}. No rider has accepted yet.`);
      return {
        category: 'RIDER_ASSIGNMENT_DELAY',
        isDelayed: true,
        supportingFacts: facts,
      };
    }

    if (order.assignedRiderId) {
      const loc = await locationService.getRiderLatestLocation(order.assignedRiderId);
      if (!loc.isFresh) {
        facts.push(
          `Assigned rider (${order.assignedRiderId}) last sent a location update at ${
            loc.lastLocationUpdate?.toISOString() ?? 'never'
          }, which exceeds the ${env.RIDER_OFFLINE_SECONDS}s freshness threshold.`,
        );
        return {
          category: 'RIDER_LOCATION_STALE',
          isDelayed: true,
          supportingFacts: facts,
        };
      }
      facts.push(`Assigned rider (${order.assignedRiderId}) has a fresh location update.`);
    }

    // Note: TRAFFIC_DELAY is never returned because live traffic telemetry is not integrated.
    return {
      category: 'UNKNOWN',
      isDelayed: false,
      supportingFacts: facts,
    };
  }

  async askSupport(orderId: string, question: string, actor: AuthUser) {
    const order = await this.getOrderDetails(orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }

    if (actor.role !== UserRole.ADMIN && actor.customerId !== order.customerId) {
      throw new ForbiddenError('You can only ask support about your own orders');
    }

    // Execute all grounded backend tools
    const [statusInfo, riderLocation, eta, timeline, delayClassification] = await Promise.all([
      this.getOrderStatus(orderId),
      this.getRiderLocation(orderId),
      this.calculateETA(orderId),
      this.getOrderTimeline(orderId),
      this.classifyDelayReason(orderId),
    ]);

    const toolContext = {
      order: {
        id: order.id,
        status: statusInfo?.status,
        total: order.total,
        restaurantName: order.restaurant.name,
        assignedRiderId: order.assignedRiderId,
        riderName: order.assignedRider?.user.name ?? null,
        createdAt: order.createdAt.toISOString(),
      },
      riderLocation,
      eta,
      delayClassification,
      timeline: timeline.map((t) => ({
        eventType: t.eventType,
        fromStatus: t.fromStatus,
        toStatus: t.toStatus,
        message: t.message,
        createdAt: t.createdAt.toISOString(),
      })),
    };

    let answer = this.buildDeterministicAnswer(question, toolContext);
    let source: 'ai' | 'deterministic_fallback' = 'deterministic_fallback';

    if (env.AI_PROVIDER_API_KEY) {
      try {
        const aiAnswer = await this.callAiProvider(question, toolContext);
        if (aiAnswer) {
          answer = aiAnswer;
          source = 'ai';
        }
      } catch (err) {
        logger.warn({ err, orderId }, 'AI provider failed; using deterministic fallback');
      }
    }

    return {
      order_id: orderId,
      question,
      answer,
      source,
      verified_facts: {
        status: statusInfo?.status,
        assigned_rider_id: order.assignedRiderId,
        rider_location: riderLocation
          ? {
              latitude: riderLocation.latitude,
              longitude: riderLocation.longitude,
              is_fresh: riderLocation.isFresh,
              last_update: riderLocation.lastLocationUpdate?.toISOString() ?? null,
            }
          : null,
        delay_classification: delayClassification,
        timeline_events: toolContext.timeline,
      },
      estimates: {
        eta_minutes: eta?.estimatedMinutes ?? null,
        estimated_delivery_time: eta?.estimatedDeliveryTime ?? null,
        distance_km: eta?.distanceKm ?? null,
        is_approximate: true,
        note: eta?.note ?? null,
      },
    };
  }

  private buildDeterministicAnswer(
    question: string,
    ctx: {
      order: {
        id: string;
        status?: OrderStatus;
        restaurantName: string;
        assignedRiderId: string | null;
        riderName: string | null;
      };
      riderLocation: {
        latitude: number | null;
        longitude: number | null;
        isFresh: boolean;
      } | null;
      eta: {
        estimatedMinutes: number | null;
        estimatedDeliveryTime: string | null;
        distanceKm: number | null;
        note: string;
      } | null;
      delayClassification: {
        category: DelayCategory;
        isDelayed: boolean;
        supportingFacts: string[];
      };
      timeline: Array<{ eventType: string; message: string; createdAt: string }>;
    },
  ): string {
    const q = question.toLowerCase();
    const parts: string[] = [];

    parts.push(
      `Verified fact: Your order (${ctx.order.id}) from ${ctx.order.restaurantName} is currently in status ${ctx.order.status}.`,
    );

    if (ctx.order.assignedRiderId) {
      parts.push(
        `Verified fact: Rider ${ctx.order.riderName ?? ctx.order.assignedRiderId} is assigned${
          ctx.riderLocation?.latitude != null
            ? ` (last known coordinates: ${ctx.riderLocation.latitude.toFixed(4)}, ${ctx.riderLocation.longitude?.toFixed(4)}, fresh=${ctx.riderLocation.isFresh})`
            : ''
        }.`,
      );
    } else {
      parts.push('Verified fact: No rider is currently assigned to this order.');
    }

    if (q.includes('late') || q.includes('delay') || q.includes('why')) {
      parts.push(
        `Delay assessment (${ctx.delayClassification.category}): ${ctx.delayClassification.supportingFacts.join(' ')}`,
      );
    }

    if (q.includes('accepted') || q.includes('when') || q.includes('picked')) {
      const accepted = ctx.timeline.find((t) => t.eventType === 'ORDER_ACCEPTED');
      const picked = ctx.timeline.find((t) => t.eventType === 'ORDER_PICKED_UP');
      if (accepted) parts.push(`Verified fact: Order was accepted at ${accepted.createdAt}.`);
      if (picked) parts.push(`Verified fact: Order was picked up at ${picked.createdAt}.`);
    }

    if (ctx.eta && ctx.eta.estimatedMinutes !== null && ctx.order.status !== OrderStatus.DELIVERED) {
      parts.push(
        `Estimate: Approximate remaining time is ${ctx.eta.estimatedMinutes} minute(s) (~${ctx.eta.distanceKm} km; ${ctx.eta.note}).`,
      );
    }

    return parts.join(' ');
  }

  private async callAiProvider(question: string, toolContext: unknown): Promise<string | null> {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${env.AI_MODEL}:generateContent?key=${env.AI_PROVIDER_API_KEY}`;
    const systemPrompt =
      'You are Tomato Live Customer Support. Answer ONLY using the provided JSON tool data. ' +
      'Never invent order status, rider location, ETA, payment status, or delay reasons. ' +
      'Clearly distinguish verified facts from approximate estimates.';

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: `${systemPrompt}\n\nTool Data:\n${JSON.stringify(toolContext)}\n\nCustomer Question: ${question}`,
              },
            ],
          },
        ],
      }),
    });

    if (!response.ok) {
      return null;
    }

    const data = (await response.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    return data.candidates?.[0]?.content?.parts?.[0]?.text ?? null;
  }
}

export const supportService = new SupportService();
