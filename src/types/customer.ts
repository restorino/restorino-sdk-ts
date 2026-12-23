// SPDX-License-Identifier: LicenseRef-Proprietary
// Copyright (c) 2026 Restorino (https://restorino.com). All rights reserved.
import { OrderStatus } from './orders';

/**
 * Article d'une commande telle que renvoyée par l'espace client.
 * Ce DTO nomme le prix unitaire `price` (et non `unitPrice`).
 */
export interface CustomerOrderItem {
  id: string;
  productId?: string;
  productName: string;
  quantity: number;
  price: number;
  totalPrice: number;
  specialInstructions?: string;
}

/**
 * Commande de l'historique client (`GET /api/customers/orders`).
 * Le backend renvoie `total`, `subtotal`, `tax`, `deliveryFee` — il n'existe
 * ni `totalAmount` ni `restaurantId` dans ce payload.
 */
export interface CustomerOrder {
  id: string;
  orderNumber: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  customerAddress?: string;
  status: OrderStatus;
  orderType: string;
  paymentMethod: string | null;
  paymentStatus: string;
  total: number;
  subtotal: number;
  tax: number;
  deliveryFee: number;
  currency: string;
  createdAt: string;
  updatedAt?: string;
  items: CustomerOrderItem[];
}

/**
 * Requête de mise à jour du profil client.
 *
 * `PUT /api/customers/me` persiste `firstName`, `lastName`, `phone` et `avatar`
 * (aligné sur `PUT /api/auth/customers/me`).
 */
export interface UpdateCustomerProfileRequest {
  firstName?: string;
  lastName?: string;
  phone?: string;
  avatar?: string;
}

/**
 * Requête pour noter une commande client.
 */
export interface OrderRatingRequest {
  foodQualityRating: number; // 1 à 5
  deliverySpeedRating: number; // 1 à 5
  serviceRating: number; // 1 à 5
  reviewText?: string;
}

/**
 * DTO d'évaluation d'une commande (`OrderRatingDTO`).
 * La note globale s'appelle `overallRating`, pas `averageRating`.
 */
export interface OrderRatingDTO {
  id: string;
  orderId: string;
  customerId: string;
  restaurantId: string;
  foodQualityRating: number;
  deliverySpeedRating: number;
  serviceRating: number;
  overallRating: number;
  reviewText?: string;
  restaurantResponse?: string;
  respondedAt?: string;
  isPublic?: boolean;
  isApproved?: boolean;
  helpfulCount?: number;
  createdAt: string;
}

/**
 * Réponse contenant le code et le lien de parrainage.
 */
export interface ReferralCodeResponse {
  referralCode: string;
  shareUrl: string;
}

/**
 * Historique des parrainages d'un client (`ReferralTracking`).
 */
export type ReferralStatus = 'PENDING' | 'COMPLETED' | 'EXPIRED' | 'CANCELLED';

export interface ReferralTrackingItem {
  id: string;
  referralCode: string;
  status: ReferralStatus;
  referrerCustomerId?: string;
  referredCustomerId?: string;
  /** 1 = parrainage direct, 2 = parrainage indirect. */
  referralLevel?: number;
  /** Points crédités au parrain. */
  referrerRewardPoints?: number;
  /** Points crédités au filleul. */
  referredRewardPoints?: number;
  createdAt?: string;
  completedAt?: string;
  expiresAt?: string;
}

/**
 * Synthèse du tableau de bord de parrainage.
 */
export interface ReferralDashboardResponse {
  referrals: ReferralTrackingItem[];
  completedCount?: number;
  pendingCount?: number;
}

/**
 * Notification in-app reçue par un client (`NotificationInboxItemResponse`).
 */
export interface CustomerNotification {
  id: string;
  orderId?: string;
  title: string;
  message: string;
  /** Le backend sérialise ce champ `notificationType` (et non `type`). */
  notificationType: string;
  /** Sérialisé `isRead` (et non `read`). */
  isRead: boolean;
  success?: boolean;
  customerEmail?: string;
  restaurantId?: string;
  provider?: string;
  errorCode?: string;
  retryCount?: number;
  campaignName?: string;
  actionButtonText?: string;
  actionButtonUrl?: string;
  sentAt?: string;
  createdAt: string;
  updatedAt?: string;
}

/**
 * Requête de soumission d'un témoignage (`TestimonialRequest`).
 * Le corps de l'avis s'appelle `content` (10 à 1000 caractères).
 */
export interface CreateTestimonialRequest {
  rating: number;
  content: string;
}

/**
 * Réponse pour un témoignage (`TestimonialResponse`).
 */
export interface TestimonialResponse {
  id: string;
  restaurantId: string;
  customerId?: string;
  customerName: string;
  content: string;
  rating: number;
  status?: 'PENDING' | 'APPROVED' | 'REJECTED';
  createdAt: string;
  approvedAt?: string;
  pointsAwarded?: number;
}

/**
 * Résultat de validation d'un code promotionnel.
 */
export interface PromoValidationResponse {
  valid: boolean;
  discount: number;
  message?: string;
  /** Code technique backend (`INVALID_CODE`, `EXPIRED`, `MINIMUM_NOT_MET`, …). */
  errorCode?: string;
  /** Absent quand le code est invalide. */
  promoId?: string;
}
