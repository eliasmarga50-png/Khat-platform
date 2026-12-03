/**
 * Public API paths are versioned at the gateway. Internal service routes are
 * never exposed by the gateway except where explicitly proxied.
 */
export const API_PREFIX = '/api/v1';

export const Routes = {
  health: '/health',
  live: '/health/live',
  ready: '/health/ready',
  metrics: '/metrics',
  auth: {
    register: '/auth/register',
    signIn: '/auth/sign-in',
    refresh: '/auth/refresh',
    signOut: '/auth/sign-out',
    forgotPassword: '/auth/forgot-password',
    resetPassword: '/auth/reset-password',
    sessions: '/auth/sessions',
    revokeSession: (id: string) => `/auth/sessions/${id}`,
  },
  users: {
    me: '/users/me',
    changePassword: '/users/me/password',
    adminList: '/admin/users',
    adminDetail: (id: string) => `/admin/users/${id}`,
    adminAudit: (id: string) => `/admin/users/${id}/audit`,
    adminCreateRepresentative: '/admin/users/representatives',
    adminStatus: (id: string) => `/admin/users/${id}/status`,
    adminStations: (id: string) => `/admin/users/${id}/stations`,
  },
  stations: {
    list: '/stations',
    adminCreate: '/admin/stations',
    adminUpdate: (id: string) => `/admin/stations/${id}`,
  },
  licenses: {
    submit: '/exporter-licenses',
    mine: '/exporter-licenses/me',
    adminList: '/admin/exporter-licenses',
    adminAudit: (id: string) => `/admin/exporter-licenses/${id}/audit`,
    adminReview: (id: string) => `/admin/exporter-licenses/${id}/review`,
  },
  supplies: {
    list: '/supplies',
    create: '/supplies',
    detail: (id: string) => `/supplies/${id}`,
    update: (id: string) => `/supplies/${id}`,
    photos: (id: string) => `/supplies/${id}/photos`,
    deletePhoto: (id: string, photoId: string) => `/supplies/${id}/photos/${photoId}`,
    publish: (id: string) => `/supplies/${id}/publish`,
    suspend: (id: string) => `/supplies/${id}/suspend`,
    close: (id: string) => `/supplies/${id}/close`,
    withdraw: (id: string) => `/supplies/${id}/withdraw`,
    expiring: '/supplies/expiring',
  },
  offers: {
    list: '/offers',
    create: '/offers',
    inventory: '/offers/inventory',
    detail: (id: string) => `/offers/${id}`,
    update: (id: string) => `/offers/${id}`,
    publish: (id: string) => `/offers/${id}/publish`,
    suspend: (id: string) => `/offers/${id}/suspend`,
    close: (id: string) => `/offers/${id}/close`,
    withdraw: (id: string) => `/offers/${id}/withdraw`,
    photos: (id: string) => `/offers/${id}/photos`,
    deletePhoto: (id: string, photoId: string) => `/offers/${id}/photos/${photoId}`,
  },
  negotiations: {
    list: '/negotiations',
    create: '/negotiations',
    detail: (id: string) => `/negotiations/${id}`,
    propose: (id: string) => `/negotiations/${id}/proposals`,
    accept: (id: string) => `/negotiations/${id}/accept`,
    decline: (id: string) => `/negotiations/${id}/decline`,
    withdraw: (id: string) => `/negotiations/${id}/withdraw`,
  },
  orders: {
    list: '/orders',
    detail: (id: string) => `/orders/${id}`,
    ready: (id: string) => `/orders/${id}/ready`,
    complete: (id: string) => `/orders/${id}/complete`,
    cancel: (id: string) => `/orders/${id}/cancel`,
    paymentIntent: (id: string) => `/orders/${id}/payment`,
  },
  payments: {
    list: '/payments',
    detail: (id: string) => `/payments/${id}`,
    refresh: (id: string) => `/payments/${id}/refresh`,
    refund: (id: string) => `/payments/${id}/refund`,
    config: '/payments/config',
    webhook: (provider: string) => `/payments/webhooks/${provider}`,
  },
  notifications: {
    list: '/notifications',
    read: (id: string) => `/notifications/${id}/read`,
    readAll: '/notifications/read-all',
    preferences: '/notifications/preferences',
    deliveries: (id: string) => `/notifications/${id}/deliveries`,
  },
} as const;

export const InternalRoutes = {
  identity: {
    userContext: (id: string) => `/internal/users/${id}/context`,
    userContexts: '/internal/users/contexts',
    adminIds: '/internal/users/admins',
  },
  listings: {
    supplyReservation: '/internal/reservations',
    releaseReservation: (id: string) => `/internal/reservations/${id}`,
    offerValidation: (id: string) => `/internal/offers/${id}/purchase-validation`,
    expire: '/internal/jobs/expire',
  },
  trading: {
    order: (id: string) => `/internal/orders/${id}`,
    purchaseOrderForOffer: (id: string) => `/internal/orders/${id}/offer-source`,
  },
  payments: {
    createIntent: '/internal/payments/intents',
  },
} as const;
