import type { ClientSession } from 'mongoose';
import { describe, expect, it, vi } from 'vitest';
import { supportsMongoTransactions, withTransaction } from '../../packages/platform/src/mongo.js';

describe('MongoDB transaction helper', () => {
  it('recognizes replica-set and sharded-cluster topologies', () => {
    expect(supportsMongoTransactions({ setName: 'khat-rs' })).toBe(true);
    expect(supportsMongoTransactions({ msg: 'isdbgrid' })).toBe(true);
    expect(supportsMongoTransactions({})).toBe(false);
  });

  it('runs work with a null session when transactions are disabled', async () => {
    const work = vi.fn(async (session: ClientSession | null) =>
      session === null ? 'completed' : 'unexpected',
    );
    const result = await withTransaction({} as never, false, work);
    expect(result).toBe('completed');
    expect(work).toHaveBeenCalledOnce();
    expect(work).toHaveBeenCalledWith(null);
  });

  it('starts and ends a session when transactions are enabled', async () => {
    const session = {
      withTransaction: vi.fn(async (callback: () => Promise<void>) => callback()),
      endSession: vi.fn(async () => undefined),
    };
    const connection = { startSession: vi.fn(async () => session) };
    const work = vi.fn(async () => 'committed');

    const result = await withTransaction(connection as never, true, work);

    expect(result).toBe('committed');
    expect(connection.startSession).toHaveBeenCalledOnce();
    expect(session.withTransaction).toHaveBeenCalledOnce();
    expect(session.endSession).toHaveBeenCalledOnce();
  });

  it('ends the session when the transactional callback fails', async () => {
    const failure = new Error('write failed');
    const session = {
      withTransaction: vi.fn(async (callback: () => Promise<void>) => callback()),
      endSession: vi.fn(async () => undefined),
    };
    const connection = { startSession: vi.fn(async () => session) };

    await expect(
      withTransaction(connection as never, true, async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(session.endSession).toHaveBeenCalledOnce();
  });
});
