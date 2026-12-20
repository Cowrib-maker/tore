import type {
  CreateDeviceSessionInput,
  DeviceSession,
  RecordDeviceRequestInput,
  TouchDeviceSessionInput,
} from "@/domain/entities/subscription";

export interface DeviceSessionRepository {
  create(input: CreateDeviceSessionInput): Promise<DeviceSession>;
  findById(id: string): Promise<DeviceSession | null>;
  /**
   * Runs `fn` while holding a per-user lock that serializes device-session
   * creation, and passes it a repository bound to that lock's scope. Used so
   * the parallel first requests carrying one browser's freshly issued device
   * id (beacon, billing, sessions) create exactly one row with that id.
   */
  withCreationLock<T>(
    userId: string,
    fn: (repository: DeviceSessionRepository) => Promise<T>,
  ): Promise<T>;
  listByUserId(userId: string): Promise<DeviceSession[]>;
  listActiveByUserId(userId: string): Promise<DeviceSession[]>;
  touch(id: string, input: TouchDeviceSessionInput): Promise<DeviceSession>;
  /**
   * Atomically records one request: bumps lastSeenAt (and the given metadata)
   * and increments requestCountInWindow if the velocity window is still open,
   * else restarts the window at 1. Concurrent calls never lose a count.
   */
  recordRequest(id: string, input: RecordDeviceRequestInput): Promise<DeviceSession>;
  /** Scoped by userId at the query level — a foreign or nonexistent id
   * revokes nothing and returns null, never throws. */
  revoke(userId: string, id: string, revokedAt: Date): Promise<DeviceSession | null>;
  revokeAllForUser(
    userId: string,
    revokedAt: Date,
    exceptId?: string,
  ): Promise<number>;
}
