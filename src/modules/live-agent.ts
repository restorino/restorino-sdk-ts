// SPDX-License-Identifier: LicenseRef-Proprietary
// Copyright (c) 2026 Restorino (https://restorino.com). All rights reserved.
import { HttpClient, RestorinoApiError } from '../http/http-client';
import {
  LiveAgentAudioMeta,
  LiveAgentCloseInfo,
  LiveAgentSessionConfig,
  LiveAgentStatus,
  LiveAgentClientAction,
  LiveAgentEvent,
  LiveAgentEventListener
} from '../types/live-agent';

/** Cadres de contrôle : jamais des actions, même si leur message contient
 *  `ACTION_…` (ex. `{"type":"ERROR","message":"ACTION_EXPIRED"}`). */
const NON_ACTION_FRAMES = new Set([
  'ERROR',
  'AUDIO_META',
  'TRANSCRIPT',
  'STATUS',
  'INTERRUPTED',
  'SESSION_ENDED',
  'TTS_UNAVAILABLE',
  'STT_UNAVAILABLE'
]);

function isRecord(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Le backend émet ses actions sous la forme
 * `{"type":"ACTION_CART_ADD","payload":{…}}`, sans `action` de premier niveau.
 */
function isActionFrame(data: any): boolean {
  return (
    typeof data.type === 'string' && data.type.startsWith('ACTION_') && !NON_ACTION_FRAMES.has(data.type)
  );
}

/**
 * Copie de surface sans clés de pollution de prototype. `JSON.parse` crée une
 * propriété propre `__proto__` (contrairement à la syntaxe objet) : la recopier
 * dans un objet littéral écraserait son prototype.
 */
function sanitizeRecord(source: Record<string, any>): Record<string, any> {
  const safe: Record<string, any> = {};
  for (const [key, value] of Object.entries(source)) {
    if (key !== '__proto__' && key !== 'constructor' && key !== 'prototype') {
      safe[key] = value;
    }
  }
  return safe;
}

/**
 * Les actions en attente portent leur identifiant dans `payload.actionId`
 * (`ACTION_RESERVATION_PENDING` / `ACTION_ORDER_PENDING`) ; les cadres
 * historiques le portent à la racine. `confirmAction()` exige cet identifiant.
 */
function pickActionId(data: Record<string, any>): string | undefined {
  if (isRecord(data.payload) && typeof data.payload.actionId === 'string') {
    return data.payload.actionId;
  }
  return typeof data.actionId === 'string' ? data.actionId : undefined;
}

/**
 * Handle d'une session active avec l'agent vocal interactif Gemini Live.
 */
export class LiveAgentSession {
  private ws: WebSocket | null = null;
  private status: LiveAgentStatus = 'CONNECTING';
  private listeners: Map<LiveAgentEvent, Set<(...args: any[]) => void>> = new Map();
  private audioMeta: LiveAgentAudioMeta | null = null;
  private closed = false;

  constructor(
    private config: LiveAgentSessionConfig,
    source: string | (() => Promise<string>)
  ) {
    if (typeof source === 'string') {
      // Le jeton est déjà connu : ouverture immédiate, comportement synchrone.
      this.initWebSocket(source);
    } else {
      void this.bootstrap(source);
    }
  }

  /**
   * Le jeton de session doit être obtenu par HTTP avant l'ouverture du socket :
   * le backend refuse (`SESSION_GRANT_REQUIRED`, close 1008) tout socket sans
   * `?grant=` valide.
   */
  private async bootstrap(source: string | (() => Promise<string>)): Promise<void> {
    try {
      const url = typeof source === 'function' ? await source() : source;
      if (this.closed) return;
      this.initWebSocket(url);
    } catch (e: any) {
      const err = e instanceof Error ? e : new Error(String(e));
      if (this.config.onError) this.config.onError(err);
      this.emit('error', err);
      this.updateStatus('ERROR');
    }
  }

  /**
   * Enregistre un écouteur d'événement typé.
   * Retourne une fonction de désabonnement pour les cycles de vie React (useEffect).
   */
  public on<E extends LiveAgentEvent>(event: E, listener: LiveAgentEventListener<E>): () => void {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event)!.add(listener);
    return () => this.off(event, listener);
  }

  /**
   * Supprime un écouteur d'événement précédemment enregistré.
   */
  public off<E extends LiveAgentEvent>(event: E, listener: LiveAgentEventListener<E>): void {
    const set = this.listeners.get(event);
    if (set) {
      set.delete(listener);
    }
  }

  private emit<E extends LiveAgentEvent>(event: E, ...args: any[]): void {
    const set = this.listeners.get(event);
    if (set) {
      for (const listener of set) {
        try {
          (listener as any)(...args);
        } catch {
          // Isoler les erreurs des callbacks abonnés
        }
      }
    }
  }

  private initWebSocket(url: string): void {
    if (typeof WebSocket === 'undefined') {
      const err = new Error("L'API WebSocket n'est pas disponible dans cet environnement.");
      if (this.config.onError) this.config.onError(err);
      this.emit('error', err);
      this.updateStatus('ERROR');
      return;
    }

    try {
      this.ws = new WebSocket(url);
      this.ws.binaryType = 'arraybuffer';

      this.ws.onopen = () => {
        this.updateStatus('CONNECTED');
      };

      this.ws.onmessage = (event: MessageEvent) => {
        // Un cadre en vol après `disconnect()` ne doit pas ressusciter
        // l'état (`SPEAKING` après `DISCONNECTED`).
        if (this.closed) return;
        if (typeof event.data === 'string') {
          try {
            const data = JSON.parse(event.data);
            if (!data || typeof data !== 'object' || Array.isArray(data)) return;
            // Protection contre la pollution de prototype
            if (data.type === '__proto__' || data.action === '__proto__') return;

            if (data.type === 'AUDIO_META') {
              // Le backend annonce la fréquence réelle (24 kHz par défaut) :
              // la supposer à 16 kHz produisait une lecture accélérée.
              const meta: LiveAgentAudioMeta = {
                encoding: typeof data.encoding === 'string' ? data.encoding : undefined,
                sampleRate: Number(data.sampleRate) || 24000,
                channels: Number(data.channels) || 1
              };
              this.audioMeta = meta;
              if (this.config.onAudioMeta) this.config.onAudioMeta(meta);
              this.emit('audioMeta', meta);
            } else if (data.type === 'TRANSCRIPT') {
              // Le backend alterne `agent` et `assistant` : on normalise.
              const role: 'user' | 'assistant' = data.role === 'user' ? 'user' : 'assistant';
              if (this.config.onTranscript) this.config.onTranscript(role, data.text);
              this.emit('transcript', role, data.text);
            } else if (data.type === 'STATUS' && data.message) {
              this.updateStatus(data.message as LiveAgentStatus);
            } else if (data.type === 'INTERRUPTED') {
              if (this.config.onInterrupted) this.config.onInterrupted();
              this.emit('interrupted');
              this.updateStatus('INTERRUPTED');
            } else if (data.type === 'SESSION_ENDED') {
              // Le handler serveur envoie `message` (et non `reason`)
              // (`LiveAgentWebSocketHandler` : event.put("message", reason)).
              const reason =
                typeof data.message === 'string'
                  ? data.message
                  : typeof data.reason === 'string'
                    ? data.reason
                    : undefined;
              if (this.config.onSessionEnded) this.config.onSessionEnded(reason);
              this.emit('sessionEnded', reason);
              this.updateStatus('DISCONNECTED');
            } else if (data.type === 'TTS_UNAVAILABLE') {
              // Le serveur bascule en réponse texte seule quand la voix
              // neuronale est indisponible : sans ce signal, le client attend
              // une piste audio qui ne viendra jamais.
              const err = new Error(String(data.message || 'neural_voice_unavailable'));
              if (this.config.onTtsUnavailable) this.config.onTtsUnavailable(err);
              this.emit('ttsUnavailable', err);
            } else if (data.type === 'STT_UNAVAILABLE') {
              // La parole n'a pas pu être transcrite : l'UI doit proposer la saisie
              // texte au lieu d'attendre une réponse qui ne viendra pas.
              const err = new Error(String(data.message || 'voice_to_text_unavailable'));
              if (this.config.onSttUnavailable) this.config.onSttUnavailable(err);
              this.emit('sttUnavailable', err);
            } else if (data.type === 'ERROR' || data.error) {
              // Les erreurs serveur (`{"error":"SESSION_GRANT_REQUIRED"}`) n'ont
              // ni `type` ni `action` : sans cette branche elles étaient ignorées.
              const err = new Error(String(data.message || data.error || 'Erreur du Live Agent.'));
              if (this.config.onError) this.config.onError(err);
              this.emit('error', err);
              this.updateStatus('ERROR');
            } else if (isActionFrame(data)) {
              // Sans cette branche, aucune action n'atteignait le consommateur :
              // le serveur n'envoie pas de `action` de premier niveau, donc
              // `confirmAction(actionId)` était inutilisable.
              const actionPayload: LiveAgentClientAction = {
                action: data.type,
                payload: isRecord(data.payload) ? sanitizeRecord(data.payload) : sanitizeRecord(data),
                actionId: pickActionId(data)
              };
              if (this.config.onClientAction) this.config.onClientAction(actionPayload);
              this.emit('action', actionPayload);
            } else if (data.action && typeof data.action === 'string') {
              // Compatibilité : cadres historiques `{ action, actionId }`.
              const actionPayload: LiveAgentClientAction = {
                action: data.action,
                payload: sanitizeRecord(data),
                actionId: typeof data.actionId === 'string' ? data.actionId : undefined
              };
              if (this.config.onClientAction) this.config.onClientAction(actionPayload);
              this.emit('action', actionPayload);
            }
          } catch {
            // Message texte brut
            if (this.config.onTranscript) {
              this.config.onTranscript('assistant', event.data);
            }
            this.emit('transcript', 'assistant', event.data);
          }
        } else if (event.data instanceof ArrayBuffer) {
          const uint8 = new Uint8Array(event.data);
          if (this.config.onAudio) {
            this.config.onAudio(uint8);
          }
          this.emit('audio', uint8);
          this.updateStatus('SPEAKING');
        }
      };

      this.ws.onerror = () => {
        const error = new Error('Erreur de connexion WebSocket avec le Live Agent.');
        if (this.config.onError) this.config.onError(error);
        this.emit('error', error);
        this.updateStatus('ERROR');
      };

      this.ws.onclose = (event: CloseEvent) => {
        const code = typeof event?.code === 'number' ? event.code : 1006;
        const reason =
          typeof event?.reason === 'string' && event.reason.length > 0 ? event.reason : undefined;
        const info: LiveAgentCloseInfo = { code, reason };

        // 4001 = fin de session décidée par le serveur (durée max, inactivité).
        if (!this.closed && code === 4001) {
          if (this.config.onSessionEnded) this.config.onSessionEnded(reason);
          this.emit('sessionEnded', reason);
        }
        this.updateStatus('DISCONNECTED');
        if (this.config.onClose) this.config.onClose(info);
        this.emit('close', info);
        // Session terminée : plus aucun événement ne sera émis. Conserver les
        // abonnements retenait toutes les fermetures (et leurs contextes)
        // jusqu'à la fin de vie de la page.
        this.listeners.clear();
        this.ws = null;
      };
    } catch (e: any) {
      const err = e instanceof Error ? e : new Error(String(e));
      if (this.config.onError) this.config.onError(err);
      this.emit('error', err);
      this.updateStatus('ERROR');
    }
  }

  private updateStatus(newStatus: LiveAgentStatus): void {
    this.status = newStatus;
    if (this.config.onStatusChange) {
      this.config.onStatusChange(newStatus);
    }
    this.emit('status', newStatus);
  }

  private sendJson(payload: Record<string, unknown>): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("Impossible d'envoyer le message : WebSocket non connecté.");
    }
    this.ws.send(JSON.stringify(payload));
  }

  /**
   * Envoie une invite textuelle à l'agent vocal.
   */
  public sendText(text: string): void {
    // Envoyer d'abord : si le socket est fermé, `sendJson` lève et l'état
    // reste celui d'avant au lieu d'afficher `THINKING` pour rien.
    this.sendJson({ type: 'TEXT', text });
    this.updateStatus('THINKING');
  }

  /**
   * Envoie un flux de données audio brutes issues du micro du client
   * (PCM 16 kHz pour l'uplink, conformément au backend).
   */
  public sendAudio(pcmData: Uint8Array | ArrayBuffer | Blob): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    if (pcmData instanceof Uint8Array) {
      // Un sous-tableau (ex. vue sur un tampon partagé) ne doit envoyer que
      // sa plage utile : `pcmData.buffer` expédiait tout le tampon sous-jacent.
      const view = pcmData.slice();
      this.ws.send(view.buffer as ArrayBuffer);
    } else {
      this.ws.send(pcmData);
    }
  }

  /**
   * Confirme une action proposée par l'agent (ajout au panier, réservation).
   * Sans cette confirmation, l'action reste en attente puis expire (5 min).
   *
   * `cartItems` (optionnel) transmet le panier affiché côté navigateur : le
   * backend le préfère au snapshot `CART_STATE` en cache, garantissant que la
   * commande vocale est tarifée sur ce que le client voit réellement.
   */
  public confirmAction(actionId: string, cartItems?: Array<Record<string, unknown>>): void {
    const payload: Record<string, unknown> = { type: 'CONFIRM_ACTION', actionId };
    if (Array.isArray(cartItems)) {
      payload.cart = cartItems;
    }
    this.sendJson(payload);
  }

  /**
   * Publie le panier courant côté navigateur (`CART_STATE`). Le backend le
   * conserve (max 200 lignes) et le relit pour les actions vocales.
   */
  public sendCartState(items: Array<Record<string, unknown>>): void {
    this.sendJson({ type: 'CART_STATE', items });
  }

  /**
   * Signale la fin de la parole utilisateur (≈400 ms de silence) : le backend
   * clôt immédiatement le tour sans attendre le timeout de silence du fournisseur.
   */
  public sendAudioStreamEnd(): void {
    this.sendJson({ type: 'audio_stream_end' });
  }

  /**
   * Interrompt la prise de parole de l'agent.
   */
  public interrupt(): void {
    this.sendJson({ type: 'INTERRUPT' });
  }

  /**
   * Métadonnées audio annoncées par le serveur (`null` avant `AUDIO_META`).
   */
  public getAudioMeta(): LiveAgentAudioMeta | null {
    return this.audioMeta;
  }

  /**
   * Retourne l'état courant de l'agent.
   */
  public getStatus(): LiveAgentStatus {
    return this.status;
  }

  /**
   * Ferme la session avec l'agent vocal.
   */
  public disconnect(): void {
    this.closed = true;
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.updateStatus('DISCONNECTED');
  }
}

/**
 * Module pour l'Agent Vocal & Conseiller Culinaire interactif (Gemini Live).
 * Permet aux visiteurs de la vitrine de dialoguer à la voix avec le restaurant,
 * de se faire conseiller un plat selon leurs goûts/allergies et d'ajouter au panier vocalement.
 */
export class LiveAgentModule {
  constructor(private http: HttpClient) {}

  /**
   * Démarre une session vocale interactive avec le conseiller virtuel du restaurant.
   *
   * Sans `grant`, le SDK demande d'abord un jeton au backend : `connect()`
   * retourne alors une promesse qui **rejette** si le grant est refusé (le
   * backend est *fail-closed* : `SESSION_GRANT_REQUIRED`, close 1008, aucun
   * socket utile sans grant). Fournir `grant` garde `connect()` synchrone.
   */
  public connect(config: LiveAgentSessionConfig & { grant: string }): LiveAgentSession;
  public connect(config: LiveAgentSessionConfig): Promise<LiveAgentSession>;
  public connect(config: LiveAgentSessionConfig): LiveAgentSession | Promise<LiveAgentSession> {
    const rawSlug = config.restaurantSlug || this.http.getConfig().restaurantId || '';
    const slug = rawSlug.replace(/[\r\n\x00-\x1F\x7F\u2028\u2029]/g, '').trim();

    if (!slug) {
      throw new Error('restaurantSlug est requis pour ouvrir une session Live Agent.');
    }

    const explicitWsUrl = config.wsUrl;
    if (explicitWsUrl && !/^wss?:\/\//i.test(explicitWsUrl.trim())) {
      throw new Error("L'URL WebSocket doit obligatoirement commencer par 'ws://' ou 'wss://'.");
    }

    const optionalParams = {
      customerName: this.cleanQueryValue(config.customerName),
      stt: this.cleanQueryValue(config.stt)
    };

    // Un `grant` fourni par l'appelant évite l'aller-retour HTTP et garde
    // `connect()` synchrone (utile en SSR/test et pour les jetons pré-obtenus).
    if (config.grant) {
      const url = this.appendQuery(explicitWsUrl || this.buildDefaultWsUrl(), {
        restaurantSlug: slug,
        grant: config.grant,
        ...optionalParams
      });
      return new LiveAgentSession(config, url);
    }

    return this.openSession(config, slug, explicitWsUrl, optionalParams);
  }

  private cleanQueryValue(value?: string): string | undefined {
    if (typeof value !== 'string') return undefined;
    const cleaned = value.replace(/[\r\n\x00-\x1F\x7F\u2028\u2029]/g, '').trim();
    return cleaned.length > 0 ? cleaned : undefined;
  }

  /** Obtient le grant **avant** d'ouvrir le socket, et propage l'échec. */
  private async openSession(
    config: LiveAgentSessionConfig,
    slug: string,
    explicitWsUrl: string | undefined,
    optionalParams: { customerName?: string; stt?: string }
  ): Promise<LiveAgentSession> {
    const grant = await this.requestSessionGrant(slug);
    const url = this.appendQuery(explicitWsUrl || this.buildDefaultWsUrl(), {
      restaurantSlug: slug,
      grant,
      ...optionalParams
    });
    return new LiveAgentSession(config, url);
  }

  /**
   * Obtient un jeton de session à usage unique.
   * Tout refus est propagé avec son statut HTTP : ouvrir le socket sans grant
   * ne produisait qu'une fermeture 1008 côté serveur, sans explication.
   */
  private async requestSessionGrant(slug: string): Promise<string> {
    let response: { grant?: string } | null;
    try {
      response = await this.http.request<{ grant?: string }>(
        `/api/public/live-agent/${encodeURIComponent(slug)}/session`,
        { method: 'POST', skipAuthRefresh: true, retries: 0 }
      );
    } catch (err) {
      if (err instanceof RestorinoApiError) {
        // Conserve le code métier backend (`CUSTOMER_ACCOUNT_REQUIRED`,
        // `PLAN_REQUIRED`, …) et son message : un client connecté refusé pour
        // `voiceAgentCustomerOnly` ne doit pas lire « aucune connexion sans grant ».
        const backendCode = err.error && err.error !== 'API_ERROR' ? ` ${err.error}` : '';
        const detail = err.message ? ` ${err.message}` : '';
        const denied = new RestorinoApiError(
          err.status,
          `Live Agent : grant de session refusé (HTTP ${err.status}${backendCode}).${detail} Le serveur rejette toute connexion sans grant (SESSION_GRANT_REQUIRED).`,
          'SESSION_GRANT_FAILED',
          err.field,
          err.raw
        );
        // Conserve les métadonnées utiles au backoff et au support.
        denied.requestId = err.requestId;
        denied.retryAfterMs = err.retryAfterMs;
        throw denied;
      }
      throw err;
    }

    if (!response || typeof response.grant !== 'string' || response.grant.length === 0) {
      throw new RestorinoApiError(
        200,
        'Live Agent : la réponse du serveur ne contient aucun grant de session.',
        'INVALID_RESPONSE',
        undefined,
        response
      );
    }
    return response.grant;
  }

  /**
   * Déduit l'URL WebSocket depuis `baseUrl` en conservant un éventuel
   * préfixe de chemin (proxy `/api`, version `/v1`…).
   */
  private buildDefaultWsUrl(): string {
    const base = (this.http.getConfig().baseUrl || '').trim();

    if (!/^https?:\/\//i.test(base)) {
      const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost';
      const wsProtocol = origin.startsWith('https') ? 'wss' : 'ws';
      const host = origin.replace(/^https?:\/\//, '').replace(/\/+$/, '');
      const path = base
        .replace(/^\/+/, '')
        .replace(/\/+$/, '')
        // Un proxy Next.js expose un préfixe de chemin : le socket est monté
        // sur le chemin public dédié, jamais sous le préfixe de l'API HTTP.
        .replace(/\/(api|ws)$/i, '');
      return `${wsProtocol}://${host}${path ? `/${path}` : ''}`;
    }

    const url = new URL(base);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.search = '';
    url.hash = '';
    url.pathname = url.pathname.replace(/\/(api|ws)$/i, '').replace(/\/+$/, '');
    return url.toString().replace(/\/+$/, '');
  }

  private appendQuery(url: string, params: Record<string, string | undefined>): string {
    const wsBase = url.replace(/\/+$/, '');
    const resource = '/ws/public/live-agent';
    const target = wsBase.includes('/ws/') ? wsBase : `${wsBase}${resource}`;

    try {
      const parsed = new URL(target);
      for (const [key, value] of Object.entries(params)) {
        if (value === undefined || value === '') parsed.searchParams.delete(key);
        else parsed.searchParams.set(key, value);
      }
      return parsed.toString();
    } catch {
      const separator = target.includes('?') ? '&' : '?';
      const query = Object.entries(params)
        .filter(([, value]) => value !== undefined && value !== '')
        .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
        .join('&');
      return query ? `${target}${separator}${query}` : target;
    }
  }
}
