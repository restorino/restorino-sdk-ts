// SPDX-License-Identifier: LicenseRef-Proprietary
// Copyright (c) 2026 Restorino (https://restorino.com). All rights reserved.
import { HttpClient, RestorinoApiError } from '../http/http-client';
import { PublicTableResponse } from '../types/tables';
import { isCanonicalUuid } from '../utils/uuid';

export class TablesModule {
  constructor(private http: HttpClient) {}

  /**
   * Récupère les informations d'une table scannée par QR Code (Dine-in).
   *
   * Le backend attend un UUID de restaurant et un UUID de table : un slug est
   * résolu via la fiche vitrine publique et passer un numéro de table produit un
   * 400 sans corps de réponse impossible à diagnostiquer côté client.
   */
  public async getTableInfo(tableId: string, restaurantId?: string): Promise<PublicTableResponse> {
    if (!isCanonicalUuid(tableId)) {
      throw new RestorinoApiError(
        400,
        'tableId doit être un UUID (le numéro affiché sur la table ne suffit pas).',
        'INVALID_TABLE_ID'
      );
    }
    const target = await this.http.resolveRestaurantUuid(restaurantId);

    return this.http.request<PublicTableResponse>(
      `/api/public/restaurants/${encodeURIComponent(target)}/tables/${encodeURIComponent(tableId)}`,
      { method: 'GET' }
    );
  }
}
