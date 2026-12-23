// SPDX-License-Identifier: LicenseRef-Proprietary
// Copyright (c) 2026 Restorino (https://restorino.com). All rights reserved.
/**
 * Lecture de flux PCM brut (Gemini Live) via Web Audio.
 *
 * Le backend annonce la fréquence réelle dans le cadre `AUDIO_META`
 * (24 000 Hz par défaut). La supposer à 16 kHz produit une lecture ~1,5× trop
 * rapide — cette implémentation accepte donc la fréquence annoncée.
 *
 * Sans `AudioContext` (SSR, navigateur ancien), le lecteur est un no-op sûr.
 */

export interface PcmPlayer {
  /** Fréquence d'échantillonnage courante du flux. */
  readonly sampleRate: number;
  readonly playing: boolean;
  /** Met à jour la fréquence (à appeler depuis `onAudioMeta`). */
  updateSampleRate(sampleRate: number): void;
  /**
   * Met à jour l'encodage annoncé par `AUDIO_META`.
   * Le lecteur ne décode que le PCM 16 bits : un flux `mp3`/`ogg`/`wav` est
   * ignoré au lieu d'être lu comme du PCM (bruit pleine échelle).
   */
  updateEncoding(encoding?: string): void;
  /** Ajoute un bloc PCM 16 bits signé little-endian à la file de lecture. */
  enqueue(chunk: Uint8Array | ArrayBuffer): void;
  /** Coupe la lecture en cours et vide la file. */
  stop(): void;
  /**
   * Libère le `AudioContext`. À appeler au démontage : les navigateurs
   * plafonnent le nombre de contextes simultanés (~6) et un nouveau lecteur
   * par session les épuise.
   */
  close(): void;
}

export interface PcmPlayerOptions {
  /** Défaut : 24 000 Hz (valeur annoncée par le backend). */
  sampleRate?: number;
  /** Défaut : 1 (mono). */
  channels?: number;
  /** Encodage initial annoncé par `AUDIO_META` (défaut : `pcm16`). */
  encoding?: string;
  /** Appelé quand la file se vide. */
  onEnded?: () => void;
}

const isPcm16Encoding = (encoding: string): boolean =>
  ['pcm16', 'pcm_s16le', 'linear16', 's16le'].includes(encoding.toLowerCase());

/** Un flux planifié au-delà de cette avance est considéré comme une rafale. */
const MAX_SCHEDULE_AHEAD_SECONDS = 2;

export function createPcmPlayer(options: PcmPlayerOptions = {}): PcmPlayer {
  const AudioCtor: typeof AudioContext | undefined =
    typeof window !== 'undefined'
      ? (window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
      : undefined;

  let sampleRate = options.sampleRate && options.sampleRate > 0 ? options.sampleRate : 24000;
  let encoding = (options.encoding || 'pcm16').toLowerCase();
  const channels = Math.max(1, options.channels ?? 1);
  let context: AudioContext | null = null;
  let nextStartTime = 0;
  let closed = false;
  const activeSources = new Set<AudioBufferSourceNode>();

  const ensureContext = (): AudioContext | null => {
    if (!AudioCtor || closed) return null;
    if (!context) {
      try {
        context = new AudioCtor();
      } catch {
        return null;
      }
    }
    if (context.state === 'suspended') {
      void context.resume().catch(() => {});
    }
    return context;
  };

  const stopAll = (): void => {
    for (const source of activeSources) {
      try {
        source.stop();
      } catch {
        // Déjà arrêté.
      }
    }
    activeSources.clear();
    nextStartTime = 0;
  };

  return {
    get sampleRate() {
      return sampleRate;
    },

    get playing() {
      return activeSources.size > 0;
    },

    updateSampleRate(rate: number) {
      if (Number.isFinite(rate) && rate > 0) sampleRate = rate;
    },

    updateEncoding(nextEncoding?: string) {
      encoding = (nextEncoding || 'pcm16').toLowerCase();
    },

    enqueue(chunk: Uint8Array | ArrayBuffer) {
      // Un flux MP3/OGG/WAV décodé comme du PCM produit du bruit à pleine
      // échelle. Mieux vaut ne rien lire et laisser l'appelant router ces
      // octets vers `decodeAudioData`.
      if (!isPcm16Encoding(encoding)) return;

      const audioContext = ensureContext();
      if (!audioContext) return;

      const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
      const frames = Math.floor(bytes.byteLength / (2 * channels));
      if (frames <= 0) return;

      let buffer: AudioBuffer;
      try {
        buffer = audioContext.createBuffer(channels, frames, sampleRate);
      } catch {
        // Fréquence non supportée par le navigateur.
        return;
      }

      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (let channel = 0; channel < channels; channel++) {
        const data = buffer.getChannelData(channel);
        for (let frame = 0; frame < frames; frame++) {
          const sample = view.getInt16((frame * channels + channel) * 2, true);
          // PCM16 signé → flottant [-1, 1]
          data[frame] = sample < 0 ? sample / 0x8000 : sample / 0x7fff;
        }
      }

      const source = audioContext.createBufferSource();
      source.buffer = buffer;
      source.connect(audioContext.destination);

      const startAt = Math.max(audioContext.currentTime + 0.02, nextStartTime);
      source.start(startAt);
      nextStartTime = startAt + buffer.duration;

      // Une rafale serveur ne doit pas planifier des minutes de lecture
      // d'avance : au-delà de 2 s, on repart de l'instant courant.
      if (nextStartTime - audioContext.currentTime > MAX_SCHEDULE_AHEAD_SECONDS) {
        nextStartTime = audioContext.currentTime + 0.02;
      }

      activeSources.add(source);
      source.onended = () => {
        activeSources.delete(source);
        if (activeSources.size === 0) options.onEnded?.();
      };
    },

    stop() {
      stopAll();
    },

    close() {
      stopAll();
      // Terminal : sans ce drapeau, le prochain `enqueue` recréait un
      // AudioContext et épuisait le plafond navigateur (~6).
      closed = true;
      if (context) {
        void context.close().catch(() => {});
        context = null;
      }
    }
  };
}
