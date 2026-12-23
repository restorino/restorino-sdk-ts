// SPDX-License-Identifier: LicenseRef-Proprietary
// Copyright (c) 2026 Restorino (https://restorino.com). All rights reserved.
import { HttpClient } from '../http/http-client';
import {
  CustomerLoyalty,
  LoyaltyReward,
  RedemptionResult,
  GoogleReviewInfoResponse,
  GoogleReviewStatusResponse,
  GoogleReviewClaimRequest,
  GoogleReviewClaimDTO,
  UploadReviewProofResponse
} from '../types/loyalty';

export class LoyaltyModule {
  constructor(private http: HttpClient) {}

  /**
   * Récupère le statut fidélité (solde de points, palier courant et progression).
   */
  public async getStatus(): Promise<CustomerLoyalty> {
    return this.http.request<CustomerLoyalty>('/api/customers/loyalty', {
      method: 'GET',
      requiresAuth: true
    });
  }

  /**
   * Récupère la liste des récompenses échangeables.
   */
  public async getRewards(): Promise<LoyaltyReward[]> {
    return this.http.request<LoyaltyReward[]>('/api/customers/loyalty/rewards', {
      method: 'GET',
      requiresAuth: true
    });
  }

  /**
   * Échange des points contre une récompense.
   *
   * `Idempotency-Key` : le backend marque l'endpoint `@Idempotent`, mais
   * n'applique la garde que si l'en-tête est présent. Une clé est donc générée
   * par défaut (et reste stable à travers les réessais internes) ; l'appelant
   * peut fournir la sienne pour rendre un réessai applicatif sûr.
   */
  public async redeemReward(rewardId: string, idempotencyKey?: string): Promise<RedemptionResult> {
    return this.http.request<RedemptionResult>(
      `/api/customers/loyalty/rewards/${encodeURIComponent(rewardId)}/redeem`,
      {
        method: 'POST',
        requiresAuth: true,
        idempotencyKey: idempotencyKey ?? this.http.createIdempotencyKey()
      }
    );
  }

  /**
   * Récupère les informations publiques de la campagne d'avis Google du restaurant.
   * Le paramètre de chemin doit être un UUID : un slug est résolu comme pour
   * les autres routes vitrine (`MISSING_RESTAURANT_ID` s'il est absent).
   */
  public async getGoogleReviewInfo(restaurantId?: string): Promise<GoogleReviewInfoResponse> {
    const targetId = await this.http.resolveRestaurantUuid(restaurantId);

    return this.http.request<GoogleReviewInfoResponse>(
      `/api/public/restaurants/${encodeURIComponent(targetId)}/google-review-info`,
      { method: 'GET' }
    );
  }

  /**
   * Récupère le pass fidélité du client sous forme d'image PNG 300×300.
   *
   * Le corps n'est pas du JSON : le transport est appelé avec
   * `responseType: 'blob'` et le nom de fichier est `loyalty-pass-<code>.png`.
   */
  public async getQrCode(): Promise<Blob> {
    return this.http.request<Blob>('/api/customers/loyalty/qrcode', {
      method: 'GET',
      requiresAuth: true,
      responseType: 'blob'
    });
  }

  /**
   * Vérifie si le client connecté est éligible pour réclamer des points pour un avis Google.
   */
  public async getGoogleReviewStatus(): Promise<GoogleReviewStatusResponse> {
    return this.http.request<GoogleReviewStatusResponse>('/api/customers/google-review/status', {
      method: 'GET',
      requiresAuth: true
    });
  }

  /**
   * Soumet une réclamation de points pour un avis Google rédigé.
   * Une clé d'idempotence est générée par défaut pour éviter un double crédit
   * si la requête est rejouée.
   */
  public async claimGoogleReview(
    data: GoogleReviewClaimRequest,
    idempotencyKey?: string
  ): Promise<GoogleReviewClaimDTO> {
    // `reviewerName` est `@NotBlank` côté backend : une chaîne vide n'est pas
    // « absente », elle produit un 400. On laisse donc le serveur refuser un
    // appel incomplet au lieu de fabriquer une valeur de repli qui échoue.
    const payload: GoogleReviewClaimRequest = {
      reviewerName: data.reviewerName,
      rating: data.rating,
      reviewComment: data.reviewComment,
      proofImageUrl: data.proofImageUrl
    };
    return this.http.request<GoogleReviewClaimDTO>('/api/customers/google-review/claim', {
      method: 'POST',
      body: payload,
      requiresAuth: true,
      idempotencyKey: idempotencyKey ?? this.http.createIdempotencyKey()
    });
  }

  /**
   * Téléverse une capture d'écran de preuve pour la réclamation d'avis Google (max 5 Mo).
   */
  public async uploadGoogleReviewProof(file: File | Blob): Promise<UploadReviewProofResponse> {
    const formData = new FormData();
    formData.append('file', file);

    return this.http.request<UploadReviewProofResponse>('/api/customers/google-review/upload-proof', {
      method: 'POST',
      body: formData,
      isFormData: true,
      requiresAuth: true
    });
  }
}
