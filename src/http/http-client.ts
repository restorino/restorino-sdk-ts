// SPDX-License-Identifier: LicenseRef-Proprietary
// Copyright (c) 2026 Restorino (https://restorino.com). All rights reserved.
import { RestorinoClientConfig } from '../types/common';
import { isStorefrontEndpoint } from '../security/scope';
import { isCanonicalUuid } from '../utils/uuid';

/**
 * Marque partagée par les builds CJS et ESM (registre global des symboles).
 * Elle évite qu'un simple objet `{ name: 'RestorinoApiError' }` soit pris pour
 * une vraie erreur du SDK.
 */
const RESTORINO_ERROR_BRAND: unique symbol = Symbol.for('restorino.sdk.apiError');

/**
 * Classe d'erreur spécialisée pour les retours API Restorino.
 */
export class RestorinoApiError extends Error {
  public status: number;
  /** Code machine stable (alias historique de `code`). */
  public error: string;
  /** Code machine stable (`ORDER_VALIDATION_FAILED`, `NETWORK_ERROR`, …). */
  public code: string;
  /** Vrai si l'erreur est transitoire et peut être retentée en sécurité. */
  public retryable: boolean;
  public field?: string;
  public raw: unknown;
  /** En-tête `x-request-id` de la réponse (utile au support). */
  public requestId?: string;
  /** Délai demandé par `Retry-After`, en millisecondes. */
  public retryAfterMs?: number;
  /** @internal Marque d'identité inter-builds. */
  public readonly [RESTORINO_ERROR_BRAND] = true;

  /**
   * Rend `instanceof` fiable entre les builds CJS (`dist/`) et ESM (`dist/esm/`).
   *
   * Le paquet expose deux entrées ; sans ce garde, une erreur levée par l'une
   * n'est pas reconnue par l'autre et le `switch` de gestion d'erreur
   * recommandé tombe silencieusement dans `default`.
   */
  static [Symbol.hasInstance](value: unknown): boolean {
    return (
      typeof value === 'object' &&
      value !== null &&
      (value as Record<symbol, unknown>)[RESTORINO_ERROR_BRAND] === true
    );
  }

  constructor(status: number, message: string, error = 'ApiError', field?: string, raw?: unknown) {
    super(message);
    this.name = 'RestorinoApiError';
    this.status = status;
    this.error = error;
    this.code = error;
    this.retryable = RestorinoApiError.classifyRetryable(status, error);
    this.field = field;
    this.raw = raw;
  }

  private static classifyRetryable(status: number, code: string): boolean {
    if (
      code === 'REQUEST_ABORTED' ||
      code === 'OUT_OF_SCOPE_ENDPOINT' ||
      code === 'INVALID_REQUEST' ||
      code === 'INVALID_RESPONSE'
    ) {
      return false;
    }
    return (
      status === 0 || status === 408 || status === 429 || status === 502 || status === 503 || status === 504
    );
  }
}

/**
 * Options configurables par requête HTTP.
 */
export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'HEAD';
  body?: any;
  params?: Record<string, any>;
  headers?: Record<string, string>;
  requiresAuth?: boolean;
  isFormData?: boolean;
  timeoutMs?: number;
  retries?: number;
  retryDelayMs?: number;
  skipAuthRefresh?: boolean;
  signal?: AbortSignal;
  /** En-tête `Idempotency-Key` (création de commande, réservation, paiement). */
  idempotencyKey?: string;
  /** Format de la réponse attendue (défaut: JSON). */
  responseType?: 'json' | 'text' | 'blob' | 'arraybuffer';
}

/**
 * Client HTTP optimisé sans dépendance (Fetch natif du navigateur / Node.js).
 */
export class HttpClient {
  private config: RestorinoClientConfig;
  /**
   * Périmètre figé à la construction. `config.scope` reste exposé pour
   * l'observabilité, mais le garde lit ce champ : une écriture directe dans
   * `http.config.scope` ne peut pas élargir le périmètre.
   */
  private readonly enforcedScope: 'storefront' | 'all';
  private token: string | null = null;
  private refreshToken: string | null = null;
  private ephemeralFingerprint: string | null = null;
  private refreshPromise: Promise<boolean> | null = null;
  /** Incrémenté à chaque fermeture de session (voir `clearTokens`). */
  private sessionGeneration = 0;
  /** Empêche une rafale de POST /api/auth/refresh après un échec. */
  private refreshBlockedUntil = 0;
  /** Vrai après une expiration/fermeture : supprime les tentatives de refresh. */
  private sessionDead = false;
  /** Compteur local, garantit l'unicité des clés d'idempotence sans CSPRNG. */
  private idempotencyCounter = 0;
  /** Cache slug → UUID pour les routes backend qui n'acceptent qu'un UUID. */
  private readonly resolvedRestaurantIds = new Map<string, string>();

  /** Taille maximale lue sur un corps de réponse d'erreur (8 Kio). */
  private static readonly MAX_ERROR_BODY_BYTES = 8192;
  private static readonly DEFAULT_TOKEN_KEY = 'restorino_customer_token';
  private static readonly DEFAULT_REFRESH_TOKEN_KEY = 'restorino_customer_refresh_token';
  private static readonly DEFAULT_FINGERPRINT_KEY = 'restorino_device_fingerprint';
  /** Durée pendant laquelle un refresh échoué n'est pas retenté. */
  private static readonly REFRESH_BACKOFF_MS = 30000;

  /**
   * Valide `baseUrl` : seuls les absolus http(s) et les chemins racine
   * relatifs sont acceptés. Bloque `javascript:`, `data:`, `file:`, les URL
   * protocol-relative (`//evil.com`) et les identifiants embarqués
   * (`https://user:pass@host`).
   */
  private static normalizeBaseUrl(raw?: string): string {
    const value = typeof raw === 'string' ? raw.trim() : '';

    // Chaîne vide = même origine (le storefront sert de proxy/BFF).
    if (value === '') return '';

    if (value.startsWith('//')) {
      throw new Error('baseUrl protocol-relative interdit : précisez https://… ou un chemin relatif.');
    }

    if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
      if (!/^https?:\/\//i.test(value)) {
        throw new Error('baseUrl doit utiliser le protocole http(s).');
      }
      let parsed: URL;
      try {
        parsed = new URL(value);
      } catch {
        throw new Error('baseUrl invalide.');
      }
      if (parsed.username || parsed.password) {
        throw new Error('baseUrl ne doit pas embarquer d’identifiants.');
      }
      if (parsed.search || parsed.hash) {
        throw new Error('baseUrl ne doit pas comporter de paramètres de requête (?) ou d’ancre (#).');
      }
      // Le SDK transporte des cookies HttpOnly et des jetons Bearer : un
      // transport en clair vers un hôte public les exposerait à tout le
      // réseau. Loopback et plages privées restent autorisés (dev, POS LAN).
      if (parsed.protocol === 'http:' && !HttpClient.isLocalHostname(parsed.hostname)) {
        throw new Error('baseUrl en clair (http) interdit hors réseau local : utilisez https://.');
      }
      return value.replace(/\/+$/, '');
    }

    if (!value.startsWith('/')) {
      throw new Error('baseUrl doit être absolu (https://…) ou commencer par /.');
    }

    return value.replace(/\/+$/, '');
  }

  constructor(config: RestorinoClientConfig) {
    this.config = {
      ...config,
      baseUrl: HttpClient.normalizeBaseUrl(config && config.baseUrl),
      // Défaut explicite : le contrat storefront ne peut pas être désactivé par omission.
      scope: config?.scope === 'all' ? 'all' : 'storefront'
    };
    this.enforcedScope = this.config.scope === 'all' ? 'all' : 'storefront';
    this.token = this.loadToken();
    this.refreshToken = this.loadRefreshToken();
  }

  /**
   * Récupère le token JWT en mémoire ou dans le stockage.
   */
  public getToken(): string | null {
    return this.token;
  }

  /**
   * Récupère le refresh token en mémoire ou dans le stockage.
   */
  public getRefreshToken(): string | null {
    return this.refreshToken;
  }

  /**
   * Enregistre un nouveau token JWT client.
   */
  public setToken(token: string | null): void {
    this.token = token;
    if (token) {
      this.refreshBlockedUntil = 0;
      this.sessionDead = false;
    }
    this.persistValue(this.tokenStorageKey(), token);
  }

  /**
   * Enregistre un nouveau refresh token client.
   */
  public setRefreshToken(refreshToken: string | null): void {
    this.refreshToken = refreshToken;
    if (refreshToken) {
      this.refreshBlockedUntil = 0;
      this.sessionDead = false;
    }
    this.persistValue(this.refreshTokenStorageKey(), refreshToken);
  }

  /**
   * Enregistre simultanément le token d'accès et le refresh token.
   */
  public setAuthTokens(token: string | null, refreshToken?: string | null): void {
    this.setToken(token);
    if (refreshToken !== undefined) {
      this.setRefreshToken(refreshToken);
    }
  }

  /**
   * Réarme la session après une authentification réussie.
   *
   * En mode cookies le backend ne renvoie aucun token local : sans cet appel,
   * la session resterait marquée « morte » après un `clearTokens()` de login et
   * aucun refresh ultérieur ne serait tenté.
   */
  public markSessionActive(): void {
    this.sessionDead = false;
    this.refreshBlockedUntil = 0;
  }

  /**
   * Supprime le token d'accès.
   *
   * Incrémente la génération de session pour qu'un rafraîchissement en vol ne
   * puisse pas réinstaller le jeton qui vient d'être retiré.
   */
  public clearToken(): void {
    this.sessionGeneration++;
    this.setToken(null);
  }

  /**
   * Supprime l'ensemble des tokens (accès et rafraîchissement).
   *
   * Incrémente la génération de session : un rafraîchissement en vol ne peut
   * plus réinstaller des jetons après une déconnexion.
   */
  public clearTokens(): void {
    this.sessionGeneration++;
    this.refreshBlockedUntil = Date.now() + HttpClient.REFRESH_BACKOFF_MS;
    this.sessionDead = true;
    this.setToken(null);
    this.setRefreshToken(null);
  }

  /**
   * Met à jour dynamiquement la configuration du client (ex: changement de restaurantId).
   */
  public updateConfig(newConfig: Partial<RestorinoClientConfig>): void {
    if (!newConfig || typeof newConfig !== 'object') return;
    const safeConfig: Partial<RestorinoClientConfig> = {};
    for (const [key, value] of Object.entries(newConfig)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      (safeConfig as any)[key] = value;
    }

    if (typeof safeConfig.baseUrl === 'string') {
      safeConfig.baseUrl = HttpClient.normalizeBaseUrl(safeConfig.baseUrl);
    }

    // Le périmètre ne peut pas être élargi après construction : sinon du code
    // applicatif (ou une XSS) pourrait passer en 'all' puis appeler des routes
    // privilégiées. Il se fixe à la création du client, pas à l'exécution.
    delete (safeConfig as Record<string, unknown>).scope;

    const previousTenant = this.config.tenantId;
    const previousRestaurant = this.config.restaurantId;
    const previousBaseUrl = this.config.baseUrl;
    this.config = { ...this.config, ...safeConfig };

    // Changer de contexte tenant/restaurant, ou d'origine, sans invalider la
    // session laisse en place un JWT appartenant à l'ancien contexte (fuite
    // inter-tenant) — pire, changer `baseUrl` enverrait le Bearer et
    // l'empreinte d'appareil à un hôte tiers.
    const contextChanged =
      (safeConfig.tenantId !== undefined && safeConfig.tenantId !== previousTenant) ||
      (safeConfig.restaurantId !== undefined && safeConfig.restaurantId !== previousRestaurant);
    const originChanged = safeConfig.baseUrl !== undefined && safeConfig.baseUrl !== previousBaseUrl;

    if (contextChanged || originChanged) {
      this.clearTokens();
      this.resolvedRestaurantIds.clear();
    }
  }

  /**
   * Retourne la configuration active.
   */
  public getConfig(): RestorinoClientConfig {
    return {
      ...this.config,
      // Rapporte le périmètre réellement appliqué : si `config.scope` a été
      // modifié à la main, le garde continue d'utiliser `enforcedScope`.
      scope: this.enforcedScope,
      defaultHeaders: this.config.defaultHeaders ? { ...this.config.defaultHeaders } : undefined
    };
  }

  /**
   * Génère une clé d'idempotence pour l'en-tête `Idempotency-Key`.
   *
   * Elle reste stable pendant les réessais internes d'un même appel, ce qui
   * permet au backend (`@Idempotent`) de renvoyer la réponse d'origine au lieu
   * de réexécuter une mutation porteuse de valeur (rachat de points, avis).
   */
  public createIdempotencyKey(): string {
    const cryptoObj = (globalThis as any)?.crypto;
    if (cryptoObj?.randomUUID) return cryptoObj.randomUUID();
    if (cryptoObj?.getRandomValues) {
      const bytes = new Uint8Array(16);
      cryptoObj.getRandomValues(bytes);
      return Array.from(bytes, (b: number) => b.toString(16).padStart(2, '0')).join('');
    }
    // Sans CSPRNG : le compteur d'instance évite qu'un même client réutilise
    // une clé, ce qui suffit à ne pas recevoir la réponse mise en cache d'un
    // autre appel du même tenant.
    return `idem-${Date.now().toString(36)}-${(this.idempotencyCounter++).toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  /**
   * Mode de stockage effectif.
   *
   * Défaut = mémoire : un refresh token en `localStorage` est lisible par tout
   * XSS. Le backend a délibérément déplacé les jetons en cookies HttpOnly ;
   * persister un jeton en JS annulerait cette protection. Le stockage navigateur
   * doit donc être demandé explicitement.
   */
  private storageMode(): 'local' | 'session' | 'memory' {
    if (this.config.storageType === 'localStorage') return 'local';
    if (this.config.storageType === 'sessionStorage') return 'session';
    return 'memory';
  }

  private persistValue(key: string, value: string | null): void {
    if (typeof window === 'undefined') return;
    const mode = this.storageMode();
    if (mode === 'memory') return;

    try {
      const store = mode === 'session' ? sessionStorage : localStorage;
      if (value) store.setItem(key, value);
      else store.removeItem(key);
    } catch {
      // Ignorer si stockage inaccessible
    }
  }

  private loadStoredValue(key: string): string | null {
    if (typeof window === 'undefined') return null;
    const mode = this.storageMode();
    if (mode === 'memory') return null;

    try {
      const store = mode === 'session' ? sessionStorage : localStorage;
      const raw = store.getItem(key);
      if (raw && typeof raw === 'string') {
        const trimmed = raw.trim();
        // Prévention contre les tokens empoisonnés contenant CRLF, caractères de contrôle ou séparateurs Unicode
        if (
          trimmed !== '' &&
          trimmed !== 'null' &&
          trimmed !== 'undefined' &&
          !/[\r\n\x00-\x1F\x7F\u2028\u2029]/.test(trimmed)
        ) {
          return trimmed;
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Suffixe de portée pour les clés persistées : deux clients (ou deux
   * contextes tenant/restaurant) ne doivent jamais lire ni écraser les jetons
   * l'un de l'autre dans le même `localStorage`.
   */
  private storageScopeSuffix(): string {
    const parts = [this.config.tenantId, this.config.restaurantId]
      .map((value) => (typeof value === 'string' ? value.trim() : ''))
      .filter(Boolean)
      .map((value) => encodeURIComponent(value));
    return parts.length > 0 ? `:${parts.join(':')}` : '';
  }

  private tokenStorageKey(): string {
    return this.config.tokenStorageKey || `${HttpClient.DEFAULT_TOKEN_KEY}${this.storageScopeSuffix()}`;
  }

  private refreshTokenStorageKey(): string {
    return (
      this.config.refreshTokenStorageKey ||
      `${HttpClient.DEFAULT_REFRESH_TOKEN_KEY}${this.storageScopeSuffix()}`
    );
  }

  private deviceFingerprintStorageKey(): string {
    return this.config.deviceFingerprintStorageKey || HttpClient.DEFAULT_FINGERPRINT_KEY;
  }

  private loadToken(): string | null {
    return this.loadStoredValue(this.tokenStorageKey());
  }

  private loadRefreshToken(): string | null {
    return this.loadStoredValue(this.refreshTokenStorageKey());
  }

  /**
   * Tente de rafraîchir le token JWT via l'endpoint de refresh du backend.
   * Utilise une promesse partagée pour mutualiser les requêtes concurrentes.
   */
  public async tryRefreshToken(): Promise<boolean> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    // Après un échec, ne pas transformer chaque requête protégée en nouveau
    // POST /api/auth/refresh : sans cette borne, une session morte génère une
    // requête de refresh par poll, indéfiniment.
    if (this.sessionDead || Date.now() < this.refreshBlockedUntil) {
      return false;
    }

    // Le refresh est **cookie-only** : le backend ne lit ni corps ni en-tête.
    // Sans transport de cookies (credentials `omit`, ou `same-origin` vers une
    // autre origine), l'appel est voué au 401 et ne ferait qu'annoncer à tort
    // une session expirée.
    if (!this.refreshTransportAvailable()) {
      return false;
    }

    const runRefresh = async (): Promise<boolean> => {
      const generation = this.sessionGeneration;
      const hadLocalToken = this.token !== null;
      try {
        // Le backend lit le refresh token **uniquement** dans le cookie
        // HttpOnly : `AuthSessionController#refreshToken` n'a pas de
        // `@RequestBody` et rien ne consomme `x-refresh-token`. L'envoyer
        // aussi dans le corps et un en-tête exposait le secret aux journaux
        // de corps, aux proxies et au tracing, sans aucun gain fonctionnel.
        const refreshResponse = await this.executeSingleRequest<{
          token?: string;
          refreshToken?: string;
          success?: boolean;
        }>('/api/auth/refresh', {
          method: 'POST',
          headers: { 'X-Auth-Scope': 'customer' },
          skipAuthRefresh: true,
          retries: 0
        });

        // Déconnexion pendant le rafraîchissement : ne pas ressusciter les jetons.
        if (generation !== this.sessionGeneration) {
          return false;
        }

        // Un 200 explicite `{success:false}` n'est pas un renouvellement :
        // le prendre pour tel rejouerait la requête avec les mêmes jetons et
        // masquerait la vraie cause derrière un 401 secondaire.
        if (refreshResponse && refreshResponse.success === false) {
          this.refreshBlockedUntil = Date.now() + HttpClient.REFRESH_BACKOFF_MS;
          return false;
        }

        // Le backend renvoie désormais aussi `token` dans le corps. En mode
        // cookies (aucun jeton local), l'adopter ferait envoyer un
        // `Authorization: Bearer` en plus du cookie ; lorsqu'un autre onglet
        // fait tourner le cookie, les deux divergent et JwtAuthenticationFilter
        // répond 401 TOKEN_SOURCE_MISMATCH. On n'adopte donc le jeton du corps
        // que pour les clients qui en détenaient déjà un (mode Bearer).
        if (hadLocalToken && refreshResponse && refreshResponse.token) {
          this.setToken(refreshResponse.token);
          if (refreshResponse.refreshToken) {
            this.setRefreshToken(refreshResponse.refreshToken);
          }
        }

        // Le backend rafraîchit à partir des cookies HttpOnly : un 2xx =
        // session renouvelée, même sans jeton dans le corps.
        this.refreshBlockedUntil = 0;
        return true;
      } catch {
        this.refreshBlockedUntil = Date.now() + HttpClient.REFRESH_BACKOFF_MS;
        if (this.config.onRefreshTokenFailed) {
          this.config.onRefreshTokenFailed();
        }
        return false;
      } finally {
        this.refreshPromise = null;
      }
    };

    // Web Locks serialise rotation across tabs. Without it, two tabs rotating
    // the same refresh cookie can race single-use rotation on backends that
    // enforce reuse detection. The backend policy stays authoritative; the API
    // is optional, so unsupported runtimes keep the single-tab behaviour.
    const locks = (globalThis as any)?.navigator?.locks;
    this.refreshPromise = locks?.request
      ? (locks.request('restorino-token-refresh', runRefresh) as Promise<boolean>)
      : runRefresh();

    return this.refreshPromise;
  }

  /**
   * Un refresh ne peut aboutir que si le navigateur enverra le cookie
   * `customer_refresh_token` à cet appel.
   */
  private refreshTransportAvailable(): boolean {
    const mode = this.credentialsMode();
    if (mode === 'omit') return false;
    if (mode !== 'same-origin') return true;

    // `same-origin` : le cookie n'est envoyé que si baseUrl partage l'origine
    // de la page. Une baseUrl relative est, par construction, même-origine.
    if (!this.config.baseUrl) return true;
    if (typeof window === 'undefined') return false;
    try {
      return new URL(this.config.baseUrl, window.location.href).origin === window.location.origin;
    } catch {
      return false;
    }
  }

  /**
   * Nettoie les valeurs d'en-tête contre l'injection CRLF, injection de sauts de ligne Unicode et caractères de contrôle.
   */
  private sanitizeHeaderValue(val: unknown): string {
    if (val === null || val === undefined) return '';
    return String(val)
      .replace(/[\r\n\x00-\x1F\x7F\u2028\u2029]/g, '')
      .trim();
  }

  /**
   * Effectue un appel HTTP avec gestion de retry exponentiel et annulation.
   */
  public async request<T>(endpoint: string, options: RequestOptions = {}): Promise<T> {
    const method = options.method || 'GET';
    const isIdempotent = method === 'GET' || method === 'HEAD';
    // `options.retries` ne doit jamais rendre rejouable une mutation non
    // idempotente sans clé : un 504 signifie « l'écriture a peut-être été
    // appliquée ». Une mutation n'est rejouable que si l'appelant fournit une
    // `Idempotency-Key` (le backend renvoie alors la réponse d'origine).
    const maxRetries = isIdempotent
      ? options.retries !== undefined
        ? options.retries
        : (this.config.retries ?? 0)
      : options.idempotencyKey
        ? (options.retries ?? 0)
        : 0;
    const baseRetryDelay =
      options.retryDelayMs !== undefined ? options.retryDelayMs : (this.config.retryDelayMs ?? 300);

    let lastError: any = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (options.signal?.aborted) {
        throw new RestorinoApiError(0, 'Requête annulée.', 'REQUEST_ABORTED');
      }

      if (attempt > 0) {
        // Backoff exponentiel avec jitter, borné par `Retry-After` quand le
        // serveur en fournit un (429 / 503).
        const backoff = baseRetryDelay * Math.pow(2, attempt - 1) + Math.random() * 50;
        const retryAfterMs = lastError instanceof RestorinoApiError ? lastError.retryAfterMs : undefined;
        const delay = Math.min(
          retryAfterMs !== undefined ? Math.max(backoff, retryAfterMs) : backoff,
          retryAfterMs !== undefined ? 60000 : 10000
        );
        await new Promise<void>((resolve, reject) => {
          const signal = options.signal;
          if (signal?.aborted) {
            reject(new RestorinoApiError(0, 'Requête annulée pendant le réessai.', 'REQUEST_ABORTED'));
            return;
          }

          let settled = false;
          const onAbort = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(new RestorinoApiError(0, 'Requête annulée pendant le réessai.', 'REQUEST_ABORTED'));
          };
          const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            signal?.removeEventListener('abort', onAbort);
            resolve();
          }, delay);

          signal?.addEventListener('abort', onAbort, { once: true });
        });
      }

      try {
        return await this.executeSingleRequest<T>(endpoint, options);
      } catch (err: any) {
        lastError = err;

        if (options.signal?.aborted || err?.error === 'REQUEST_ABORTED') {
          throw err;
        }

        // Déterminer si l'erreur est transitoire (éligible au retry)
        const isTransient =
          err instanceof RestorinoApiError &&
          (err.status === 0 ||
            err.status === 408 ||
            err.status === 429 ||
            err.status === 502 ||
            err.status === 503 ||
            err.status === 504);

        // 409 Conflict = verrou optimiste / course. On ne le rejoue que lorsque
        // le rejeu est sûr : requête idempotente ou `Idempotency-Key` fournie.
        // Rejouer un POST sans clé peut dupliquer une écriture partiellement appliquée.
        const isConflict = err instanceof RestorinoApiError && err.status === 409;
        const conflictReplaySafe = isIdempotent || Boolean(options.idempotencyKey);
        // Le budget 409 est un sous-ensemble du budget de réessai, pas un
        // budget parallèle : `retries: 0` ne doit pas produire un rejeu.
        const canRetryConflict = isConflict && conflictReplaySafe && attempt < Math.min(maxRetries, 2);

        if ((!isTransient && !canRetryConflict) || (!canRetryConflict && attempt >= maxRetries)) {
          throw err;
        }
      }
    }

    throw lastError;
  }

  /**
   * Résout un identifiant de restaurant (UUID ou slug) vers l'UUID attendu par
   * les routes backend qui font `UUID.fromString` sur le chemin.
   *
   * Les UUID canoniques (y compris seeded/v7) sont renvoyés sans appel réseau.
   * Un slug est résolu une seule fois via la fiche vitrine publique et mis en
   * cache pour l'instance de client courante.
   */
  public async resolveRestaurantUuid(identifier?: string): Promise<string> {
    const configured = identifier || this.config.restaurantId;
    const target = typeof configured === 'string' ? configured.trim() : '';
    if (!target) {
      throw new RestorinoApiError(
        400,
        'restaurantId est requis : fournissez-le à la configuration du client ou à l’appel.',
        'MISSING_RESTAURANT_ID'
      );
    }
    if (isCanonicalUuid(target)) return target;

    const cached = this.resolvedRestaurantIds.get(target);
    if (cached) return cached;

    const config = await this.request<{ restaurantId?: string }>(
      `/api/public/restaurants/${encodeURIComponent(target)}`,
      { method: 'GET' }
    );
    const restaurantId = typeof config?.restaurantId === 'string' ? config.restaurantId.trim() : '';
    if (!restaurantId) {
      throw new RestorinoApiError(
        404,
        'Restaurant introuvable : impossible de résoudre cet identifiant en UUID.',
        'RESTAURANT_NOT_FOUND'
      );
    }
    this.resolvedRestaurantIds.set(target, restaurantId);
    return restaurantId;
  }

  /**
   * Effectue une exécution unitaire de requête HTTP.
   *
   * Le même contrôleur d'annulation et le même minuteur couvrent l'en-tête
   * **et** la lecture du corps : une réponse lente ne peut pas bloquer une
   * promesse au-delà de `timeoutMs`. Les erreurs de parsing JSON sont
   * normalisées en `RestorinoApiError(INVALID_RESPONSE)`.
   */
  private async executeSingleRequest<T>(endpoint: string, options: RequestOptions = {}): Promise<T> {
    const {
      method = 'GET',
      body,
      params,
      headers: customHeaders = {},
      requiresAuth = false,
      isFormData = false,
      timeoutMs,
      skipAuthRefresh = false,
      signal: callerSignal,
      responseType = 'json'
    } = options;
    const requestGeneration = this.sessionGeneration;

    // Périmètre : le SDK storefront ne peut appeler que la surface publique et
    // l'espace client. Tout le reste est refusé AVANT quel appel réseau, y
    // compris via l'échappatoire `http.request()`.
    if (this.enforcedScope !== 'all' && !isStorefrontEndpoint(endpoint)) {
      throw new RestorinoApiError(
        403,
        `Endpoint hors périmètre storefront : ${endpoint}`,
        'OUT_OF_SCOPE_ENDPOINT'
      );
    }

    const url = this.buildUrl(endpoint, params);
    const isIdempotentMethod = method === 'GET' || method === 'HEAD';
    const hasBody = body !== undefined && body !== null;

    if (isIdempotentMethod && hasBody) {
      throw new RestorinoApiError(
        400,
        'Une requête GET/HEAD ne peut pas porter de corps.',
        'INVALID_REQUEST'
      );
    }

    // Les réponses binaires (QR PNG) ne doivent pas annoncer `Accept: application/json` :
    // Spring MVC répond 406 Not Acceptable sur un handler `produces = image/png`.
    const acceptHeader =
      responseType === 'blob' || responseType === 'arraybuffer' ? '*/*' : 'application/json';
    const headers: Record<string, string> = { Accept: acceptHeader };
    this.mergeHeaders(headers, this.config.defaultHeaders);
    this.mergeHeaders(headers, customHeaders);

    if (!isFormData && hasBody && method !== 'GET') {
      this.setHeader(headers, 'Content-Type', 'application/json');
    }

    this.applyTenantHeaders(headers);

    // Runtime serveur : l'en-tête Cookie de la requête entrante est transmis
    // tel quel (le navigateur gère seul ses cookies HttpOnly).
    if (
      typeof this.config.cookieHeader === 'string' &&
      this.config.cookieHeader.trim() !== '' &&
      !this.hasHeader(headers, 'cookie')
    ) {
      this.setHeader(headers, 'Cookie', this.sanitizeHeaderValue(this.config.cookieHeader));
    }

    const deviceFingerprint = this.getDeviceFingerprint();
    if (deviceFingerprint) {
      this.setHeader(headers, 'X-Device-Fingerprint', deviceFingerprint);
    }

    if (options.idempotencyKey) {
      this.setHeader(headers, 'Idempotency-Key', this.sanitizeHeaderValue(options.idempotencyKey));
    }

    // Double-submit CSRF : le backend publie le jeton dans le cookie lisible
    // `XSRF-TOKEN` et exige `X-XSRF-TOKEN` sur toute mutation non exemptée.
    if (!isIdempotentMethod && this.config.csrf !== false) {
      const configuredCsrf = this.sanitizeHeaderValue(this.config.csrfToken);
      const csrfToken = configuredCsrf || this.readCookie('XSRF-TOKEN');
      if (csrfToken) {
        this.setHeader(headers, 'X-XSRF-TOKEN', this.sanitizeHeaderValue(csrfToken));
      }
    }

    if (this.token) {
      this.setHeader(headers, 'Authorization', `Bearer ${this.sanitizeHeaderValue(this.token)}`);
    } else if (requiresAuth && this.credentialsMode() === 'omit') {
      // Sans token et sans cookies, aucun moyen de s'authentifier : on échoue
      // localement plutôt que d'émettre un appel voué au 401.
      throw new RestorinoApiError(401, 'Authentification requise pour cette action.', 'UNAUTHORIZED');
    }

    const controller = new AbortController();
    const effectiveTimeout = timeoutMs !== undefined ? timeoutMs : (this.config.timeoutMs ?? 30000);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    let onCallerAbort: (() => void) | null = null;

    const cleanup = (): void => {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      // Sans ce retrait, un AbortSignal longue durée (partagé entre requêtes)
      // accumule un listener par appel : fuite mémoire et avertissements
      // MaxListeners sous Node.
      if (callerSignal && onCallerAbort) {
        callerSignal.removeEventListener('abort', onCallerAbort);
        onCallerAbort = null;
      }
    };

    if (effectiveTimeout > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort(new Error(`Délai d'attente dépassé (${effectiveTimeout}ms).`));
      }, effectiveTimeout);
    }

    if (callerSignal) {
      if (callerSignal.aborted) {
        cleanup();
        throw new RestorinoApiError(0, 'Requête annulée.', 'REQUEST_ABORTED');
      }
      onCallerAbort = () => controller.abort(callerSignal.reason);
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }

    const fetchOptions: RequestInit = {
      method,
      headers,
      body: isFormData ? body : hasBody ? JSON.stringify(body) : undefined,
      credentials: this.credentialsMode(),
      signal: controller.signal
    };

    const startedAt = Date.now();
    // `onRequest`/`onResponse` documentent l'absence de query string : un
    // appel via l'échappatoire `http.request('/x?token=…')` la fuitait dans
    // les logs de l'application.
    const hookPath = endpoint.split('?')[0].split('#')[0];
    this.emitHook(() => this.config.onRequest?.({ method, path: hookPath }));

    try {
      let response: Response;
      try {
        response = await fetch(url, fetchOptions);
      } catch (networkError: any) {
        if (networkError?.name === 'AbortError' || controller.signal.aborted) {
          // Distinguer l'annulation de l'appelant du timeout interne : les deux
          // passent par `controller.abort`, mais seul le second est un 408.
          throw this.abortError(timedOut, networkError);
        }
        throw new RestorinoApiError(
          0,
          networkError?.message || 'Impossible de contacter le serveur.',
          'NETWORK_ERROR'
        );
      }

      const requestId = response.headers.get('x-request-id') || undefined;
      this.emitHook(() =>
        this.config.onResponse?.({
          method,
          path: hookPath,
          status: response.status,
          durationMs: Date.now() - startedAt,
          requestId
        })
      );

      // Un 401 sur un endpoint public (login, reset…) ne doit jamais détruire
      // la session en cours : on ne réagit que sur les appels authentifiés.
      if (response.status === 401 && requiresAuth) {
        const autoRefreshEnabled = this.config.autoRefreshToken !== false;
        const canRefresh =
          autoRefreshEnabled && !skipAuthRefresh && !this.sessionDead && this.refreshTransportAvailable();

        if (canRefresh) {
          const refreshed = await this.tryRefreshToken();
          if (controller.signal.aborted) {
            throw this.abortError(timedOut);
          }
          if (refreshed) {
            // Rejouer une seule fois la requête protégée
            return this.executeSingleRequest<T>(endpoint, {
              ...options,
              skipAuthRefresh: true
            });
          }
        }

        // Plusieurs requêtes concurrentes reçoivent le même 401 : seule la
        // première ferme la session et notifie, sinon `onTokenExpired` est
        // déclenché N fois pour une seule expiration.
        if (!this.sessionDead) {
          this.clearTokens();
          if (this.config.onTokenExpired) {
            this.config.onTokenExpired();
          }
        }
      }

      if (!response.ok) {
        await this.handleErrorResponse(response, requestId, controller.signal);
      }

      // Une réponse 2xx prouve que la session est utilisable : réarmer le
      // refresh pour une éventuelle expiration ultérieure. Ne pas réarmer si un
      // clearTokens() est survenu pendant que cette requête était en vol
      // (génération différente) : elle appartient à la session déjà fermée.
      if (this.sessionGeneration === requestGeneration) {
        this.sessionDead = false;
      }

      // Gestion des réponses vides (ex: 204 No Content)
      if (response.status === 204) {
        return {} as T;
      }

      if (responseType === 'blob') {
        if (typeof response.blob !== 'function') {
          throw new RestorinoApiError(
            response.status,
            'Réponse binaire demandée mais le runtime ne fournit pas `Response.blob()`.',
            'INVALID_RESPONSE'
          );
        }
        return (await response.blob()) as unknown as T;
      }
      if (responseType === 'arraybuffer') {
        if (typeof response.arrayBuffer !== 'function') {
          throw new RestorinoApiError(
            response.status,
            'Réponse binaire demandée mais le runtime ne fournit pas `Response.arrayBuffer()`.',
            'INVALID_RESPONSE'
          );
        }
        return (await response.arrayBuffer()) as unknown as T;
      }

      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      let text: string;
      try {
        text = await this.readSuccessBody(response);
      } catch (readError: any) {
        if (readError instanceof SyntaxError) {
          throw new RestorinoApiError(
            response.status,
            'Réponse JSON invalide du serveur.',
            'INVALID_RESPONSE',
            undefined,
            readError.message.slice(0, 2048)
          );
        }
        throw readError;
      }

      if (responseType === 'text') {
        return text as unknown as T;
      }

      if (!contentType.includes('json')) {
        // 200 sans corps : rien à désérialiser.
        if (text.trim() === '') {
          return {} as T;
        }

        // Tous les endpoints de ce SDK répondent en JSON. Un 2xx non-JSON vient
        // d'un proxy mal configuré ou d'une page de capture : le typer en `T`
        // produisait des `undefined` impossibles à tracer (et masquait un éventuel
        // détournement de trafic).
        throw new RestorinoApiError(
          response.status,
          `Réponse non-JSON inattendue (${contentType || 'content-type absent'}) : vérifiez la baseUrl et le proxy.`,
          'INVALID_RESPONSE',
          undefined,
          text.slice(0, 2048)
        );
      }

      if (text.trim() === '') {
        return {} as T;
      }

      try {
        // Couvre `application/json`, `application/ld+json`, `application/problem+json`.
        return JSON.parse(text) as T;
      } catch {
        throw new RestorinoApiError(
          response.status,
          'Réponse JSON invalide du serveur.',
          'INVALID_RESPONSE',
          undefined,
          text.slice(0, 2048)
        );
      }
    } catch (error: any) {
      if (error instanceof RestorinoApiError) {
        throw error;
      }
      if (error?.name === 'AbortError' || controller.signal.aborted) {
        throw this.abortError(timedOut, error);
      }
      throw new RestorinoApiError(
        0,
        error?.message || 'Impossible de lire la réponse du serveur.',
        'NETWORK_ERROR'
      );
    } finally {
      cleanup();
    }
  }

  private abortError(timedOut: boolean, cause?: any): RestorinoApiError {
    if (timedOut) {
      return new RestorinoApiError(
        408,
        cause?.message || 'La requête a expiré (timeout).',
        'REQUEST_TIMEOUT'
      );
    }
    return new RestorinoApiError(0, 'Requête annulée.', 'REQUEST_ABORTED');
  }

  private async readSuccessBody(response: Response): Promise<string> {
    if (typeof (response as any).text === 'function') {
      return response.text();
    }
    if (typeof (response as any).json === 'function') {
      const parsed = await (response as any).json();
      return JSON.stringify(parsed);
    }
    return '';
  }

  /**
   * Hôtes pour lesquels un transport en clair reste acceptable : loopback,
   * mDNS et plages privées RFC 1918 (poste de dev, terminal POS sur le LAN).
   */
  private static isLocalHostname(hostname: string): boolean {
    const host = String(hostname || '')
      .toLowerCase()
      .replace(/^\[|\]$/g, '');
    return (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host === '::1' ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    );
  }

  private credentialsMode(): RequestCredentials {
    return this.config.credentials || 'include';
  }

  /**
   * Écrit un en-tête en supprimant d'abord toute variante de casse existante.
   * Sans cela, `content-type` fourni par l'appelant + `Content-Type` du SDK
   * produisent deux clés distinctes, que Fetch fusionne en
   * `text/plain, application/json` (415 côté serveur).
   */
  private setHeader(target: Record<string, string>, name: string, value: string): void {
    const lower = name.toLowerCase();
    for (const existing of Object.keys(target)) {
      if (existing.toLowerCase() === lower) delete target[existing];
    }
    target[name] = value;
  }

  private mergeHeaders(target: Record<string, string>, source?: Record<string, string>): void {
    if (!source) return;
    for (const [key, value] of Object.entries(source)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      if (value === undefined || value === null) continue;
      const cleanKey = this.sanitizeHeaderValue(key);
      if (!cleanKey) continue;
      this.setHeader(target, cleanKey, this.sanitizeHeaderValue(value));
    }
  }

  /**
   * Le backend refuse (403 TENANT_HEADER_CONFLICT) un `x-restaurant-id` qui
   * n'est pas un UUID ou qui contredit le JWT. Les slugs partent donc dans
   * `x-tenant-slug`, les UUID canoniques dans leur en-tête dédié.
   */
  private applyTenantHeaders(headers: Record<string, string>): void {
    const tenant = this.sanitizeHeaderValue(this.config.tenantId);
    const restaurant = this.sanitizeHeaderValue(this.config.restaurantId);

    if (tenant) {
      if (isCanonicalUuid(tenant)) this.setHeader(headers, 'x-tenant-id', tenant);
      else this.setHeader(headers, 'x-tenant-slug', tenant);
    }

    if (restaurant) {
      if (isCanonicalUuid(restaurant)) this.setHeader(headers, 'x-restaurant-id', restaurant);
      else if (!this.hasHeader(headers, 'x-tenant-slug'))
        this.setHeader(headers, 'x-tenant-slug', restaurant);
    }
  }

  private hasHeader(headers: Record<string, string>, name: string): boolean {
    const lower = name.toLowerCase();
    return Object.keys(headers).some((key) => key.toLowerCase() === lower);
  }

  private readCookie(name: string): string | null {
    let cookieSource: string | null = null;
    if (typeof document !== 'undefined' && typeof document.cookie === 'string') {
      cookieSource = document.cookie;
    } else if (typeof this.config.cookieHeader === 'string' && this.config.cookieHeader.trim() !== '') {
      // Runtime serveur (Node.js / route handler) : le client reçoit l'en-tête
      // Cookie de la requête courante via un client par requête.
      cookieSource = this.config.cookieHeader;
    }
    if (!cookieSource) return null;
    try {
      const prefix = `${name}=`;
      for (const part of cookieSource.split(';')) {
        const trimmed = part.trim();
        if (trimmed.startsWith(prefix)) {
          return decodeURIComponent(trimmed.slice(prefix.length));
        }
      }
    } catch {
      // Cookie inaccessible (sandbox, iframe) : on continue sans CSRF header.
    }
    return null;
  }

  /**
   * Identifiant d'appareil stable envoyé au backend (`X-Device-Fingerprint`).
   * Les contrôles de liaison/révocation d'appareil restent autoritaires côté
   * backend ; un identifiant stable évite les faux positifs de changement.
   */
  private getDeviceFingerprint(): string | null {
    const configured = this.sanitizeHeaderValue(this.config.deviceFingerprint);
    if (configured) return configured;

    if (this.ephemeralFingerprint) return this.ephemeralFingerprint;
    if (typeof window === 'undefined') return null;

    let stored = this.loadStoredValue(this.deviceFingerprintStorageKey());
    if (!stored) {
      try {
        if (typeof localStorage !== 'undefined') {
          const raw = localStorage.getItem(this.deviceFingerprintStorageKey());
          if (
            raw &&
            typeof raw === 'string' &&
            raw.trim() !== '' &&
            raw.trim() !== 'null' &&
            raw.trim() !== 'undefined' &&
            !/[\r\n\x00-\x1F\x7F\u2028\u2029]/.test(raw)
          ) {
            stored = raw.trim();
          }
        }
      } catch {
        // localStorage inaccessible
      }
    }

    if (stored) {
      this.ephemeralFingerprint = stored;
      return stored;
    }

    const generated = this.generateDeviceFingerprint();
    if (!generated) {
      // Aucun CSPRNG disponible : ne rien envoyer. Le backend retombe alors
      // sur un signal dérivé de la requête au lieu d'un identifiant
      // `Math.random` qui change à chaque chargement et déclencherait les
      // contrôles de continuité de session côté serveur.
      return null;
    }

    this.persistValue(this.deviceFingerprintStorageKey(), generated);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(this.deviceFingerprintStorageKey(), generated);
      }
    } catch {
      // Ignorer si localStorage inaccessible
    }

    this.ephemeralFingerprint = generated;
    return generated;
  }

  /**
   * Génère l'empreinte d'appareil. Retourne `null` quand aucun générateur
   * cryptographique n'existe : une valeur devinable ou volatile est pire
   * qu'aucune valeur, car les contrôles de session serveur peuvent la rejeter.
   */
  private generateDeviceFingerprint(): string | null {
    const cryptoObj = (globalThis as any)?.crypto;
    if (cryptoObj?.randomUUID) {
      return cryptoObj.randomUUID();
    }
    if (cryptoObj?.getRandomValues) {
      const bytes = new Uint8Array(16);
      cryptoObj.getRandomValues(bytes);
      return Array.from(bytes, (b: number) => b.toString(16).padStart(2, '0')).join('');
    }
    return null;
  }

  private buildUrl(endpoint: string, params?: Record<string, any>): string {
    const base = this.config.baseUrl.replace(/\/+$/, '');
    let cleanEndpoint = (typeof endpoint === 'string' ? endpoint : '').trim();

    // Nettoyer les backslashes (\) et caractères de contrôle pour prévenir les contournements de protocole (SSRF / Open Redirect)
    cleanEndpoint = cleanEndpoint.replace(/\\/g, '/');
    cleanEndpoint = cleanEndpoint.replace(/[\r\n\x00-\x1F\x7F\u2028\u2029]/g, '');

    // Supprimer le schéma & l'autorité si un endpoint absolu est accidentellement injecté
    cleanEndpoint = cleanEndpoint.replace(/^https?:\/\/[^\/]+/i, '');

    if (!cleanEndpoint.startsWith('/')) {
      cleanEndpoint = '/' + cleanEndpoint;
    }
    // Empêcher les URL protocol-relative (ex: "//evil.com")
    cleanEndpoint = cleanEndpoint.replace(/^\/+/, '/');

    // Éviter /api/api/... quand la baseUrl porte déjà le préfixe du proxy Next.js.
    if (/\/api$/i.test(base) && /^\/api\//i.test(cleanEndpoint)) {
      cleanEndpoint = cleanEndpoint.replace(/^\/api/i, '');
    }

    let fullUrl = `${base}${cleanEndpoint}`;

    if (params && typeof params === 'object') {
      const searchParams = new URLSearchParams();
      for (const [key, value] of Object.entries(params)) {
        // Protection contre la pollution de prototype
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
          continue;
        }
        if (value !== undefined && value !== null && value !== '') {
          searchParams.append(key, String(value));
        }
      }
      const queryString = searchParams.toString();
      if (queryString) {
        fullUrl += (fullUrl.includes('?') ? '&' : '?') + queryString;
      }
    }

    return fullUrl;
  }

  private emitHook(run: () => void): void {
    try {
      run();
    } catch {
      // Un hook d'observation ne doit jamais casser une requête.
    }
  }

  private parseRetryAfter(response: Response): number | undefined {
    const raw = response.headers.get('retry-after');
    if (!raw) return undefined;

    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(seconds * 1000, 60000);
    }

    const date = Date.parse(raw);
    if (Number.isFinite(date)) {
      return Math.min(Math.max(date - Date.now(), 0), 60000);
    }

    return undefined;
  }

  /**
   * Lit un corps de réponse en s'arrêtant au plafond, sans matérialiser la
   * totalité du flux. Une réponse d'erreur volumineuse (proxy mal configuré,
   * serveur compromis) ne doit pas saturer la heap du client.
   */
  private async readBoundedBody(response: Response): Promise<string> {
    const limit = HttpClient.MAX_ERROR_BODY_BYTES;
    const stream = response.body as ReadableStream<Uint8Array> | null | undefined;

    if (stream && typeof stream.getReader === 'function') {
      const reader = stream.getReader();
      const decoder = new TextDecoder();
      let text = '';
      let bytes = 0;

      try {
        while (bytes < limit) {
          const { done, value } = await reader.read();
          if (done || !value) break;
          bytes += value.byteLength;
          text += decoder.decode(value, { stream: true });
        }
      } finally {
        try {
          await reader.cancel();
        } catch {
          // Flux déjà terminé ou annulé par le runtime.
        }
      }

      return text.slice(0, limit);
    }

    return (await response.text()).slice(0, limit);
  }

  private async handleErrorResponse(
    response: Response,
    requestId?: string,
    signal?: AbortSignal
  ): Promise<never> {
    let errorData: any = {};
    try {
      const rawText = await this.readBoundedBody(response);

      if (rawText.trim() !== '') {
        try {
          const parsed = JSON.parse(rawText);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            for (const [k, v] of Object.entries(parsed)) {
              if (k !== '__proto__' && k !== 'constructor' && k !== 'prototype') {
                errorData[k] = v;
              }
            }
          } else {
            errorData = { message: String(parsed) };
          }
        } catch {
          // Si le JSON a été tronqué au plafond de taille, extraire message/error sans parser l'objet complet
          const msgMatch = rawText.match(/"message"\s*:\s*"([^"\\]*(?:\\.[^"\\]*)*)"/);
          const errMatch = rawText.match(/"error"\s*:\s*"([^"\\]*(?:\\.[^"\\]*)*)"/);
          if (msgMatch || errMatch) {
            errorData = {
              message: msgMatch ? msgMatch[1] : rawText,
              error: errMatch ? errMatch[1] : undefined
            };
          } else {
            errorData = { message: rawText };
          }
        }
      }
    } catch (readError: any) {
      // Un abandon/timeout pendant la lecture du corps d'erreur doit rester
      // un 408/REQUEST_ABORTED, jamais un message générique.
      if (signal?.aborted || readError?.name === 'AbortError') {
        throw readError;
      }
      errorData = { message: response.statusText || 'Erreur inconnue' };
    }

    // Le backend renvoie les erreurs métier soit dans le corps JSON
    // (`{ code, message }` ou `{ error, message }`), soit dans des EN-TÊTES
    // avec un corps vide (`Error-Code` + `X-Error-Message` / `Error-Message`).
    const headerCode =
      response.headers.get('error-code') || response.headers.get('x-error-code') || undefined;
    const headerMessage =
      response.headers.get('x-error-message') || response.headers.get('error-message') || undefined;

    const rawCode =
      (errorData && typeof errorData.code === 'string' && errorData.code) ||
      (errorData && typeof errorData.error === 'string' && errorData.error) ||
      headerCode;
    const errorType = rawCode || 'API_ERROR';
    const rawMessage =
      (errorData && typeof errorData.message === 'string' && errorData.message) ||
      headerMessage ||
      (errorData && typeof errorData.error === 'string' && errorData.error) ||
      `Erreur serveur (${response.status})`;
    const message = rawMessage.slice(0, 1000);
    // Spring @Valid errors live in `validationErrors[]` instead of top-level `field`.
    const firstValidation =
      errorData && Array.isArray(errorData.validationErrors) && errorData.validationErrors[0]
        ? errorData.validationErrors[0]
        : undefined;
    const field =
      (errorData && typeof errorData.field === 'string' && errorData.field) ||
      (firstValidation && typeof firstValidation.field === 'string' && firstValidation.field) ||
      undefined;

    // Borner le corps d'erreur conservé en mémoire : une réponse volumineuse
    // (ou piégée) ne doit pas saturer la heap du client.
    let rawPayload: unknown = errorData;
    if (
      errorData &&
      typeof errorData === 'object' &&
      Object.keys(errorData).length === 0 &&
      (headerCode || headerMessage)
    ) {
      rawPayload = { code: headerCode, error: headerCode, message: headerMessage };
    }
    try {
      if (JSON.stringify(errorData).length > 8192) {
        rawPayload = { message };
      }
    } catch {
      rawPayload = { message };
    }

    const error = new RestorinoApiError(response.status, message, errorType, field, rawPayload);
    error.requestId = requestId;

    const retryAfterMs = this.parseRetryAfter(response);
    if (retryAfterMs !== undefined) {
      error.retryAfterMs = retryAfterMs;
    }

    throw error;
  }
}
