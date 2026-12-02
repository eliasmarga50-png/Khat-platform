import {
  EventType,
  type DomainEvent,
  type EventType as EventTypeName,
  type EventPayloads,
} from '@khat/contracts';
import { createDomainEvent } from '@khat/platform';

export function identityEvent<K extends EventTypeName>(
  type: K,
  aggregateType: string,
  aggregateId: string,
  data: EventPayloads[K],
  correlationId: string,
): DomainEvent<K> {
  return createDomainEvent({
    type,
    producer: 'identity',
    aggregateType,
    aggregateId,
    correlationId,
    data,
  });
}

export { EventType };
