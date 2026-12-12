// SPDX-License-Identifier: LicenseRef-Proprietary
// Copyright (c) 2026 Restorino (https://restorino.com). All rights reserved.
/**
 * Paliers de fidélité disponibles.
 */
export type LoyaltyTier = 'BRONZE' | 'SILVER' | 'GOLD' | 'PLATINUM';

/**
 * Entité fidélité d'un client (`/api/customers/loyalty`).
 *
 * Le backend renvoie une `Map` : `customerId`, `restaurantId`,
 * `nextTierPointsNeeded` et `tierProgressPercentage` n'y figurent pas.
 * Un client sans historique n'a ni `id` ni `lifetimePoints`.
 */
export interface CustomerLoyalty {
  id?: string;
  totalPoints: number;
  availablePoints: number;
  lifetimePoints?: number;
  /** Sérialisé en chaîne : `BRONZE | SILVER | GOLD | PLATINUM`. */
  tier: LoyaltyTier;
  totalVisits?: number;
  totalSpent?: number;
  currency?: string;
  lastVisit?: string;
  tierConfig?: Record<string, unknown>;
}

/**
 * Types de récompenses échangeables (`LoyaltyReward.RewardType`).
 */
export type RewardType = 'DISCOUNT' | 'PERCENTAGE' | 'FREE_ITEM' | 'CASHBACK' | 'CUSTOM';

/**
 * Récompense du catalogue fidélité (`LoyaltyReward`).
 * Le coût s'appelle `pointsRequired` (et non `pointsCost`).
 */
export interface LoyaltyReward {
  id: string;
  restaurantId?: string;
  name: string;
  description?: string;
  pointsRequired: number;
  rewardType: RewardType;
  discountAmount?: number;
  discountPercentage?: number;
  minOrderAmount?: number;
  requiredTier?: LoyaltyTier;
  maxRedemptionsPerCustomer?: number;
  totalAvailable?: number;
  totalRedeemed?: number;
  validFrom?: string;
  validUntil?: string;
  isActive: boolean;
  imageUrl?: string;
}

/**
 * Résultat d'un échange de récompense (`LoyaltyService.RedemptionResult`).
 *
 * Il n'existe ni `success`, ni `pointsDeducted`, ni `promoCode` : un HTTP 2xx
 * vaut succès, et la remise est portée par `discountAmount` /
 * `discountPercentage` / `freeProductId`.
 */
export interface RedemptionResult {
  rewardId: string;
  rewardName: string;
  rewardType: RewardType;
  discountAmount?: number;
  discountPercentage?: number;
  freeProductId?: string;
  remainingPoints: number;
}

/**
 * Informations de récompense pour avis Google (`GoogleReviewConfigDTO`).
 */
export interface GoogleReviewInfoResponse {
  enabled: boolean;
  pointsAmount: number;
  cooldownDays?: number;
  googlePlaceUrl?: string;
  minRating?: number;
  requirePriorVisit?: boolean;
  maxPointsPerClaim?: number;
}

/**
 * Statut d'éligibilité de réclamation d'avis Google (`GoogleReviewCustomerStatusDTO`).
 */
export interface GoogleReviewStatusResponse {
  enabled: boolean;
  pointsAmount: number;
  cooldownDays?: number;
  googlePlaceUrl?: string;
  canClaim: boolean;
  reasonCannotClaim?: string;
  cooldownDaysRemaining?: number;
  activeClaim?: GoogleReviewClaimDTO | null;
}

/**
 * Requête pour réclamer des points suite à un avis Google.
 * Le backend exige `reviewerName` non vide et `rating` entre 1 et 5.
 */
export interface GoogleReviewClaimRequest {
  reviewerName: string;
  rating: number; // 1 à 5
  reviewComment?: string;
  proofImageUrl?: string;
}

/**
 * DTO de réclamation d'avis Google.
 */
export interface GoogleReviewClaimDTO {
  id: string;
  customerId: string;
  restaurantId: string;
  reviewerName: string;
  rating: number;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  pointsAwarded?: number;
  proofImageUrl?: string;
  rejectionReason?: string;
  createdAt: string;
  updatedAt?: string;
}

/**
 * Réponse d'upload d'une preuve de capture d'écran d'avis Google.
 */
export interface UploadReviewProofResponse {
  url: string;
}
