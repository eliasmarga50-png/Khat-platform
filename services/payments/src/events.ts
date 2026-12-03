import {
  EventType,
  type DomainEvent,
  type EventPayloads,
  type EventType as EventTypeName,
} from '@khat/contracts';
import { createDomainEvent } from '@khat/platform';

export function paymentEvent<K extends EventTypeName>(
  type: K,
  aggregateType: string,
  aggregateId: string,
  data: EventPayloads[K],
  correlationId: string,
): DomainEvent<K> {
  return createDomainEvent({
    type,
    producer: 'payments',
    aggregateType,
    aggregateId,
    correlationId,
    data,
  });
}

export { EventType };
