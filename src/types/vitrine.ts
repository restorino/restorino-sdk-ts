// SPDX-License-Identifier: LicenseRef-Proprietary
// Copyright (c) 2026 Restorino (https://restorino.com). All rights reserved.
/**
 * Informations publiques de vitrine d'un restaurant (`PublicVitrineResponse`).
 *
 * La clé d'identité est `restaurantId` : il n'existe pas de champ `id`.
 */
export interface PublicVitrineResponse {
  restaurantId: string;
  name: string;
  description?: string;
  /** Chaîne unique (ex. « Italien »), pas un tableau. */
  cuisineType?: string;
  logoUrl?: string;
  coverImageUrl?: string;
  galleryImages?: string[];
  address?: string;
  city?: string;
  phone?: string;
  email?: string;
  location?: { latitude: number; longitude: number; address?: string; city?: string; postalCode?: string };
  menu?: PublicCategory[];
  /** `delivery | takeout | dine-in` (valeurs serveur). */
  deliveryMethods?: string[];
  minimumOrderAmount?: number;
  deliveryFee?: number;
  freeDeliveryThreshold?: number;
  estimatedDeliveryMinutes?: number;
  preparationTimeMinutes?: number;
  isOpen?: boolean;
  acceptingOrders?: boolean;
  openingHours?: Record<string, string>;
  specialHours?: string[];
  averageRating?: number;
  totalReviews?: number;
  priceRange?: number;
  canDeliverToCustomer?: boolean;
  distanceFromCustomer?: number;
  deliveryTimeToCustomer?: number;
  deliveryFeeToCustomer?: number;
  urlSlug?: string;
  metaTitle?: string;
  metaDescription?: string;
  paymentMethods?: string[];
  specialOffers?: string[];
  popularDishes?: string[];
  primaryColor?: string;
  secondaryColor?: string;
  customCss?: string;
  socialMediaLinks?: Record<string, string>;
  nextAvailableSlot?: string;
  currentOrderProcessingTime?: string;
  notices?: string[];
  hasTableReservations?: boolean;
  hasLoyaltyProgram?: boolean;
  featured?: boolean;
  tags?: string[];
}

/**
 * Critères de recherche (`RestaurantSearchRequest`).
 * Les noms sont ceux du backend : `searchTerm` / `cuisineType`. Les anciens
 * `query` / `cuisine` étaient ignorés silencieusement par Jackson.
 */
export interface RestaurantSearchRequest {
  searchTerm?: string;
  cuisineType?: string;
  city?: string;
  latitude?: number;
  longitude?: number;
  radiusKm?: number;
  priceRange?: number;
  minRating?: number;
  deliveryOptions?: string[];
  openNow?: boolean;
  featuredOnly?: boolean;
  /** Le backend valide `^(distance|rating|price|name|popularity)$`. */
  sortBy?: 'distance' | 'rating' | 'price' | 'name' | 'popularity';
  /** Le backend valide `^(asc|desc)$`. */
  sortDirection?: 'asc' | 'desc';
}

/**
 * Résultat de recherche (`RestaurantSearchResponse`).
 */
export interface RestaurantSearchResponse {
  restaurantId: string;
  name: string;
  description?: string;
  cuisineType?: string;
  logoUrl?: string;
  coverImageUrl?: string;
  address?: string;
  city?: string;
  latitude?: number;
  longitude?: number;
  distanceKm?: number;
  rating?: number;
  reviewCount?: number;
  priceRange?: number;
  minimumOrderAmount?: number;
  deliveryFee?: number;
  estimatedDeliveryMinutes?: number;
  deliveryMethods?: string[];
  isOpen?: boolean;
  acceptingOrders?: boolean;
  featured?: boolean;
  specialOffer?: string;
  openingHours?: string;
  phone?: string;
  urlSlug?: string;
  preparationTimeMinutes?: number;
  popularDishes?: string[];
  paymentMethods?: string[];
  canDeliver?: boolean;
  nextAvailableSlot?: string;
}

/**
 * Option ou supplément d'un plat (sauce, taille, extra).
 * Le backend expose `isActive` (entités Supplement/Garnish/Beverage).
 */
export interface ProductOption {
  id: string;
  name: string;
  price: number;
  isActive?: boolean;
  /** Variante entité : Jackson sérialise `isActive` en `active`. */
  active?: boolean;
  /** Produit auquel l'option est rattachée (suppléments du menu de commande). */
  productId?: string | null;
  /** Filtres boissons : `type`, `size`, `alcoholic`. */
  type?: string;
  size?: string;
  /** Menu public vitrine : le backend sérialise ce champ `isAlcoholic`. */
  isAlcoholic?: boolean;
  /** Menu client (`/api/customers/menu/beverages`) : champ `alcoholic`. */
  alcoholic?: boolean;
  description?: string;
  imageUrl?: string;
  displayOrder?: number;
  sortOrder?: number;
}

/**
 * Produit / plat public d'un menu.
 *
 * La forme dépend de l'endpoint : `/api/public/menu/**` renvoie le DTO
 * (`slug`, `allergenInfo`, `images`) tandis que `/api/customers/menu/**`
 * renvoie l'entité (`id`, `categoryId`, `allergens`). Les deux variantes sont
 * donc optionnelles ici plutôt que promises à tort.
 */
export interface PublicProduct {
  id?: string;
  categoryId?: string;
  restaurantId?: string;
  slug?: string;
  name: string;
  description?: string;
  url?: string;
  price: number;
  currency?: string;
  imageUrl?: string;
  images?: string[];
  isAvailable?: boolean;
  isFeatured?: boolean;
  isPopular?: boolean;
  preparationTimeMinutes?: number;
  /** Chaîne sérialisée par le DTO public. */
  allergenInfo?: string;
  /** Tableau tel que renvoyé par l'entité interne (l'endpoint de commande renvoie une chaîne). */
  allergens?: string[] | string;
  supplements?: ProductOption[];
  garnishes?: ProductOption[];
  sizes?: Array<{
    id?: string;
    name: string;
    price?: number;
    description?: string;
    isDefault?: boolean;
    isAvailable?: boolean;
    displayOrder?: number;
  }>;
  sku?: string;
  categoryName?: string;
  taxRate?: number;
  effectiveTaxRate?: number;
  sortOrder?: number;
  vegetarian?: boolean;
  vegan?: boolean;
  glutenFree?: boolean;
  /** Variante entité (`/api/customers/menu/**`) : Jackson sérialise `isAvailable` en `available`. */
  available?: boolean;
  /** Variante entité (`/api/customers/menu/**`) : Jackson sérialise `isActive` en `active`. */
  active?: boolean;
  deletedAt?: string;
  createdAt?: string;
  updatedAt?: string;
}

/**
 * Catégorie publique du menu.
 * `/orders/menu` fournit `categoryId` ; les endpoints SEO fournissent `slug`.
 */
export interface PublicCategory {
  id?: string;
  categoryId?: string;
  restaurantId?: string;
  /** Alias de tri renvoyé par les DTO `CategoryResponse`. */
  sortOrder?: number;
  slug?: string;
  name: string;
  description?: string;
  displayOrder?: number;
  imageUrl?: string;
  url?: string;
  isActive?: boolean;
  /** Variante entité : Jackson sérialise `isActive` en `active`. */
  active?: boolean;
  available?: boolean;
  images?: string[];
  preparationStation?: string;
  deletedAt?: string;
  createdAt?: string;
  updatedAt?: string;
  products?: PublicProduct[];
}

/**
 * Carte / Menu public complet du restaurant (`/orders/menu`).
 *
 * Le backend renvoie à la fois `menu` et `categories` (même contenu) ainsi que
 * les listes plates `supplements`, `garnishes` et `beverages` utilisées par le
 * tunnel de commande.
 */
export interface PublicMenuResponse {
  restaurantId: string;
  restaurantName: string;
  currency: string;
  categories: PublicCategory[];
  /** Alias de `categories` renvoyé par le backend. */
  menu?: PublicCategory[];
  minimumOrderValue?: number;
  deliveryFee?: number;
  freeDeliveryThreshold?: number;
  deliveryPerKmFee?: number;
  deliveryIncludedKm?: number;
  maxDeliveryDistance?: number;
  averagePreparationTime?: number;
  paymentMethods?: string[];
  acceptsOrders?: boolean;
  businessHours?: Array<Record<string, unknown>>;
  deliveryZones?: Array<Record<string, unknown>>;
  supplements?: ProductOption[];
  garnishes?: ProductOption[];
  beverages?: ProductOption[];
  packs?: Array<Record<string, unknown>>;
  locale?: string;
  publishedLocales?: string[];
}

/**
 * Résultat de vérification d'éligibilité de livraison (`delivery-check`).
 */
export interface DeliveryZoneCheckResponse {
  canDeliver: boolean;
  restaurantId?: string;
  customerLocation?: { latitude: number; longitude: number; address?: string };
  estimatedDeliveryTime?: number;
  /** Omis quand `canDeliver` est `false`. */
  deliveryFee?: number;
  minimumOrderAmount?: number;
}

/**
 * Statut d'ouverture temps réel d'un restaurant.
 */
export interface RestaurantStatusResponse {
  restaurantId?: string;
  isOpen: boolean;
  acceptingOrders: boolean;
  operatingStatus?: string;
}

/**
 * Enveloppe SEO renvoyée par `/api/public/seo/**`.
 * Les balises sont imbriquées sous `tags` et utilisent les noms OpenGraph
 * (`og:title`, `og:image`, `twitter:card`).
 */
export interface SeoMetaTagsResponse {
  tenantId?: string;
  baseUrl?: string;
  tags: {
    title?: string;
    description?: string;
    canonical?: string;
    'og:title'?: string;
    'og:description'?: string;
    'og:image'?: string;
    'twitter:card'?: string;
    robots?: string;
    'theme-color'?: string;
    [key: string]: string | undefined;
  };
}

/**
 * Avis public d'un restaurant.
 */
export interface PublicReview {
  id: string;
  customerName?: string;
  rating?: number;
  overallRating?: number;
  content?: string;
  reviewText?: string;
  createdAt?: string;
  [key: string]: unknown;
}

/**
 * Réponse de `/api/public/restaurants/{id}/reviews` (objet dédié, pas un `Page`).
 */
export interface RestaurantReviewsResponse {
  restaurantId: string;
  totalReviews: number;
  /** `null` quand le restaurant n'a encore aucun avis. */
  averageRating: number | null;
  reviews: PublicReview[];
  totalPages: number;
  currentPage: number;
}

/**
 * Résultat de résolution de domaine personnalisé (GET /api/vitrine/resolve-domain).
 */
export interface DomainResolutionResponse {
  found: boolean;
  restaurantName?: string;
  subdomainName?: string;
  customDomain?: string;
  isPublished?: boolean;
  domain?: string;
  message?: string;
}

/**
 * Configuration complète de la vitrine (`VitrineConfigResponse`).
 *
 * Renvoyée par `GET /api/vitrine/{tenantId}/public` (public ; `id`/`tenantId`
 * mis à `null`). Les mutations correspondantes vivent dans le dashboard /
 * l'API d'administration, hors périmètre de ce SDK public.
 */
export interface VitrineConfigResponse {
  /** `null` sur la route publique. */
  id?: string | null;
  /** `null` sur la route publique. */
  tenantId?: string | null;
  restaurantId?: string;
  restaurantName?: string;
  slogan?: string;
  description?: string;
  cuisineType?: string | null;

  contactEmail?: string;
  contactPhone?: string;
  contactAddress?: string;
  contactCity?: string;
  contactPostalCode?: string;
  contactMapUrl?: string;
  contactCountry?: string;
  contactLatitude?: number | null;
  contactLongitude?: number | null;

  socialFacebook?: string;
  socialTwitter?: string;
  socialInstagram?: string;
  socialLinkedin?: string;

  brandingPrimaryColor?: string;
  brandingSecondaryColor?: string;
  brandingAccentColor?: string;
  brandingLogoUrl?: string;
  brandingCoverImageUrl?: string;
  brandingFaviconUrl?: string;

  contentWelcomeText?: string;
  contentAboutText?: string;
  contentExperienceText?: string;
  contentMissionText?: string;
  contentFooterText?: string;
  contentLegalMentions?: string;
  contentFaqJson?: string;

  companyLegalName?: string;
  companySiret?: string;
  companyVatNumber?: string;
  companyCapital?: string;
  companyRcsCity?: string;
  companyLegalAddress?: string;
  companyDpoEmail?: string;
  companyDirectorPublication?: string;
  companyMediatorName?: string;
  companyMediatorUrl?: string;
  /** Blob JSON des politiques légales. */
  legalPoliciesJson?: string;

  aboutYearsExperience?: number;
  aboutSatisfiedClients?: number;
  aboutSpecialtiesCount?: number;

  seoMetaTitle?: string;
  seoMetaDescription?: string;
  seoMetaKeywords?: string;
  seoOgTitle?: string;
  seoOgDescription?: string;
  seoOgImageUrl?: string;
  seoTwitterTitle?: string;
  seoTwitterDescription?: string;
  seoTwitterImageUrl?: string;
  /** Toujours `{}` sur la route publique (calculé ailleurs). */
  seoStructuredData?: Record<string, unknown>;
  seoRobots?: string | null;
  seoRobotsIndex?: boolean | null;
  seoRobotsFollow?: boolean | null;
  seoRobotsNoarchive?: boolean | null;
  seoRobotsMaxSnippet?: number | null;
  seoRobotsMaxVideoPreview?: number | null;
  seoRobotsMaxImagePreview?: string | null;
  seoRobotsUnavailableAfter?: string | null;

  subdomainName?: string;
  subdomainCustomDomain?: string;
  subdomainIsActive?: boolean;
  subdomainRedirects?: Record<string, unknown>;
  subdomainAnalytics?: Record<string, unknown>;

  settingsIsPublished?: boolean;
  settingsShowPrices?: boolean;
  settingsAllowOnlineOrders?: boolean;
  settingsAllowReservations?: boolean;
  settingsAllowLogin?: boolean;
  settingsCurrency?: string;
  settingsLanguage?: string;
  settingsDeliveryFee?: number | null;
  settingsMinOrderAmount?: number | null;
  settingsTaxRate?: number | null;
  settingsShowFaq?: boolean;
  /**
   * True when Google Sign-In is available for this storefront: the platform has a
   * Google OAuth client configured AND the storefront allows login.
   */
  settingsGoogleLoginEnabled?: boolean;
  /**
   * Public Google OAuth client id (`settingsGoogleLoginEnabled` implies non-null).
   * Safe to ship to browsers — Google verifies the ID token audience server-side.
   * Initialize Google Identity Services with it and pass the returned credential to
   * `auth.loginWithGoogle({ googleToken })`.
   */
  settingsGoogleClientId?: string | null;

  voiceAgentEnabled?: boolean;
  /** Voix réservée aux clients connectés (`VitrineConfigResponse.voiceAgentCustomerOnly`). */
  voiceAgentCustomerOnly?: boolean | null;

  /** `template-1` … `template-6`. */
  templateId?: string;
  templateAppliedAt?: string;

  /** Le français est toujours implicite (`['fr', …]`). */
  publishedLocales?: string[];
  /** Libellés de chrome storefront (clés pointées : `nav.home`, …). */
  uiLabels?: Record<string, string>;

  createdAt?: string;
  updatedAt?: string;
}

/** JSON-LD Schema.org bundle (`GET /api/vitrine/{tenant}/schema.json`). */
export interface JsonLdSchema {
  '@context'?: string;
  '@graph'?: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

/** Compteur de commandes actives (`/api/menu/restaurant/{id}/live-stats`). */
export interface RestaurantLiveStatsResponse {
  count: number;
  last_updated?: string;
  error?: string;
}

/** Période de service d'une journée (`BusinessHoursResponse.servicePeriods`). */
export interface ServicePeriodResponse {
  id?: string;
  serviceName?: string;
  serviceType?: string;
  startTime?: string;
  endTime?: string;
  isActive?: boolean;
  sortOrder?: number;
  notes?: string;
  formattedTimeRange?: string;
  durationInHours?: number;
}

/** Horaires d'ouverture publics d'un jour (`BusinessHoursResponse`). */
export interface BusinessHoursResponse {
  id?: string;
  dayOfWeek?: string;
  dayName?: string;
  isOpen?: boolean;
  is24Hours?: boolean;
  notes?: string;
  totalHours?: number;
  servicePeriods?: ServicePeriodResponse[];
}

/** Période de service d'une exception (`SpecialHoursResponse.servicePeriods`). */
export interface SpecialServicePeriodResponse {
  id?: string;
  startTime?: string;
  endTime?: string;
  formattedStartTime?: string;
  formattedEndTime?: string;
  formattedDuration?: string;
  crossesMidnight?: boolean;
  durationHours?: number;
  notes?: string;
}

/** Horaires exceptionnels publics (`SpecialHoursResponse`). */
export interface SpecialHoursResponse {
  id?: string;
  title?: string;
  description?: string;
  date?: string;
  formattedDate?: string;
  open?: boolean;
  /** Alias explicite éventuel de `open`. */
  isOpen?: boolean;
  recurring?: boolean;
  isRecurring?: boolean;
  recurrenceType?: string;
  recurrencePattern?: string;
  formattedRecurrence?: string;
  active?: boolean;
  isActive?: boolean;
  priority?: number;
  notes?: string;
  totalHours?: number;
  servicePeriods?: SpecialServicePeriodResponse[];
}

/** Statut d'ouverture calculé par le module horaires (`RestaurantStatusResponse`). */
export interface RestaurantHoursStatusResponse {
  currentlyOpen?: boolean;
  isCurrentlyOpen?: boolean;
  currentService?: string;
  nextOpeningTime?: string;
  nextOpeningTimeFormatted?: string;
  todayTotalHours?: number;
  weeklyTotalHours?: number;
  totalOpenDays?: number;
  message?: string;
}

/** Avis externe agrégé (`ExternalReviewDTO`). */
export interface ExternalReview {
  id?: string;
  source?: string;
  externalReviewId?: string;
  authorName?: string;
  authorAvatarUrl?: string;
  rating?: number;
  comment?: string;
  reviewUrl?: string;
  reviewDate?: string;
  ownerResponse?: string;
  ownerResponseDate?: string;
  featured?: boolean;
}

/** Synthèse d'avis externes (`ExternalReviewSummaryResponse`). */
export interface ExternalReviewSummaryResponse {
  averageRating?: number | null;
  totalReviews?: number;
  sourceCounts?: Record<string, number>;
  ratingDistribution?: Record<string, number>;
  reviews?: ExternalReview[];
}
