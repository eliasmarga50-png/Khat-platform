import { Counter, Histogram, Registry, collectDefaultMetrics } from 'prom-client';
import type { NextFunction, Request, Response } from 'express';

export interface ServiceMetrics {
  registry: Registry;
  httpRequests: Counter<'method' | 'route' | 'status'>;
  httpDuration: Histogram<'method' | 'route' | 'status'>;
  eventsPublished: Counter<'type'>;
  eventsConsumed: Counter<'type' | 'outcome'>;
  jobsProcessed: Counter<'job' | 'outcome'>;
  paymentWebhooks: Counter<'provider' | 'outcome'>;
}

export function createMetrics(serviceName: string): ServiceMetrics {
  const registry = new Registry();
  registry.setDefaultLabels({ service: serviceName });
  collectDefaultMetrics({ register: registry, prefix: 'khat_' });

  const httpRequests = new Counter({
    name: 'khat_http_requests_total',
    help: 'HTTP requests by method, route and status',
    labelNames: ['method', 'route', 'status'],
    registers: [registry],
  });
  const httpDuration = new Histogram({
    name: 'khat_http_request_duration_seconds',
    help: 'HTTP request duration in seconds',
    labelNames: ['method', 'route', 'status'],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [registry],
  });
  const eventsPublished = new Counter({
    name: 'khat_events_published_total',
    help: 'Domain events published',
    labelNames: ['type'],
    registers: [registry],
  });
  const eventsConsumed = new Counter({
    name: 'khat_events_consumed_total',
    help: 'Domain events consumed',
    labelNames: ['type', 'outcome'],
    registers: [registry],
  });
  const jobsProcessed = new Counter({
    name: 'khat_jobs_processed_total',
    help: 'Background jobs processed',
    labelNames: ['job', 'outcome'],
    registers: [registry],
  });
  const paymentWebhooks = new Counter({
    name: 'khat_payment_webhooks_total',
    help: 'Payment webhook outcomes',
    labelNames: ['provider', 'outcome'],
    registers: [registry],
  });

  return {
    registry,
    httpRequests,
    httpDuration,
    eventsPublished,
    eventsConsumed,
    jobsProcessed,
    paymentWebhooks,
  };
}

export function metricsMiddleware(metrics: ServiceMetrics) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const route = `${req.method} ${req.route?.path ?? req.baseUrl ?? req.path}`;
      const status = String(res.statusCode);
      metrics.httpRequests.inc({ method: req.method, route, status });
      const seconds = Number(process.hrtime.bigint() - started) / 1e9;
      metrics.httpDuration.observe({ method: req.method, route, status }, seconds);
    });
    next();
  };
}
