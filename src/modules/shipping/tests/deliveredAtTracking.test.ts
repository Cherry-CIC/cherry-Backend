const mockFirestore = { collection: jest.fn(), runTransaction: jest.fn() };
jest.mock('../../../shared/config/firebaseConfig', () => ({ firestore: mockFirestore }));
import { ShipmentRepository } from '../repositories/ShipmentRepository';
import { Shipment } from '../models/Shipment';

describe('deliveredAt persistence', () => {
  let documents: Record<string, Record<string, any>>;
  const timestamp = (date: Date) => ({ toMillis: () => date.getTime() });
  const shipment = { id: 's', orderId: 'o' } as Shipment;
  const repo = new ShipmentRepository();
  const time = (hour: number) => new Date(Date.UTC(2026, 10, 5, hour));

  beforeEach(() => {
    documents = { 'shipments/s': {}, 'orders/o': {} };
    mockFirestore.collection.mockImplementation((name) => ({ doc: (id: string) => name + '/' + id }));
    mockFirestore.runTransaction.mockImplementation(async (fn) => {
      const writes: Array<() => void> = [];
      const result = await fn({
        get: async (ref: string) => ({ get: (key: string) => documents[ref][key] }),
        update: (ref: string, data: Record<string, any>) => writes.push(() => {
          Object.entries(data).forEach(([key, value]) => {
            documents[ref][key] = value instanceof Date ? timestamp(value) : value;
          });
        }),
      });
      writes.forEach((write) => write());
      return result;
    });
  });

  it('keeps the original locker deadline and starts confirmation only on collection', async () => {
    const ready = { status: 'en_route', pickupStatus: 'awaiting_collection' } as const;
    await repo.applyTrackingEvent(shipment, { ...ready, collectionDeadlineAt: time(82) }, {}, time(10));
    await repo.applyTrackingEvent(shipment, { ...ready, collectionDeadlineAt: time(83) }, {}, time(11));
    expect(documents['shipments/s'].collectionDeadlineAt.toMillis()).toBe(time(82).getTime());
    expect(documents['shipments/s'].deliveredAt).toBeUndefined();

    const collected = { status: 'delivered', pickupStatus: 'collected' } as const;
    await repo.applyTrackingEvent(shipment, collected, {}, time(15));
    expect(await repo.applyTrackingEvent(shipment, collected, {}, time(16))).toBe(false);
    await repo.applyTrackingEvent(shipment, ready, {}, time(17));
    await repo.applyTrackingEvent(shipment, { status: 'en_route' }, {}, time(18));
    expect(documents['shipments/s'].status).toBe('delivered');
    expect(documents['shipments/s'].pickupStatus).toBe('collected');
    expect(documents['shipments/s'].collectedAt.toMillis()).toBe(time(15).getTime());
    expect(documents['shipments/s'].deliveredAt.toMillis()).toBe(time(15).getTime());
  });

  it('restores pickup after a temporary exception only on a newer event, keeping the first deadline', async () => {
    const ready = { status: 'en_route', pickupStatus: 'awaiting_collection' } as const;
    const shipped = { status: 'shipped', shipmentStatus: 'en_route' } as const;
    await repo.applyTrackingEvent(shipment, { ...ready, collectionDeadlineAt: time(82) }, shipped, time(10));
    await repo.applyTrackingEvent(shipment, { status: 'exception' }, { status: 'failed' }, time(12));
    for (const stale of [null, time(11), time(12)]) {
      expect(await repo.applyTrackingEvent(shipment, ready, shipped, stale)).toBe(false);
    }
    expect(documents['orders/o'].status).toBe('failed');

    // A concurrent handler may have computed a new deadline before the first write.
    const retry = { ...ready, collectionDeadlineAt: time(85) };
    expect(await repo.applyTrackingEvent(shipment, retry, shipped, time(13))).toBe('restored');
    expect(documents['orders/o']).toMatchObject(shipped);
    expect(documents['shipments/s']).toMatchObject({ ...ready, lastTrackingEventMs: time(13).getTime() });
    expect(documents['shipments/s'].collectionDeadlineAt.toMillis()).toBe(time(82).getTime());
    expect(await repo.applyTrackingEvent(shipment, ready, shipped, time(14))).toBe(false);
    await repo.applyTrackingEvent(shipment, { status: 'cancelled' }, { status: 'cancelled' }, time(15));
    expect(await repo.applyTrackingEvent(shipment, ready, shipped, time(16))).toBe(false);
  });

  it('accepts delayed collection after an untimed ready event without advancing carrier time', async () => {
    await repo.applyTrackingEvent(shipment, { status: 'en_route' }, {}, time(9));
    const ready = { status: 'en_route', pickupStatus: 'awaiting_collection', collectionDeadlineAt: time(84) } as const;
    expect(await repo.applyTrackingEvent(shipment, ready, {}, null)).toBe(true);
    expect(documents['shipments/s'].lastTrackingEventMs).toBe(time(9).getTime());
    const collected = { status: 'delivered', pickupStatus: 'collected' } as const;
    expect(await repo.applyTrackingEvent(shipment, collected, {}, time(8))).toBe(false);
    expect(await repo.applyTrackingEvent(shipment, collected, {}, time(11))).toBe(true);
    expect(documents['shipments/s'].collectedAt.toMillis()).toBe(time(11).getTime());
  });

  it('only allows a newer collection to correct an exception without restarting confirmation', async () => {
    const collected = { status: 'delivered', pickupStatus: 'collected' } as const;
    const delivered = { status: 'delivered' } as const;
    await repo.applyTrackingEvent(shipment, collected, delivered, time(10));
    await repo.applyTrackingEvent(shipment, { status: 'exception' }, { status: 'failed' }, time(12));
    expect(await repo.applyTrackingEvent(shipment, { status: 'en_route' }, {}, time(13))).toBe(false);
    expect(await repo.applyTrackingEvent(shipment, collected, delivered, time(11))).toBe(false);
    expect(await repo.applyTrackingEvent(shipment, collected, delivered, null)).toBe(false);
    expect(documents['orders/o'].status).toBe('failed');
    expect(await repo.applyTrackingEvent(shipment, collected, delivered, time(14))).toBe(true);
    expect(documents['orders/o'].status).toBe('delivered');
    expect(documents['shipments/s'].collectedAt.toMillis()).toBe(time(10).getTime());
    expect(await repo.applyTrackingEvent(shipment, collected, delivered, time(15))).toBe(false);
  });

  it('persists deliveredAt only on the first delivered event', async () => {
    await repo.applyTrackingEvent(shipment, { status: 'en_route' }, { shipmentStatus: 'en_route' }, time(10));
    await repo.applyTrackingEvent(shipment, { status: 'delivered' }, { shipmentStatus: 'delivered' }, time(12));
    await repo.applyTrackingEvent(shipment, { status: 'delivered' }, { shipmentStatus: 'delivered' }, time(14));

    expect(documents['shipments/s'].deliveredAt.toMillis()).toBe(time(12).getTime());
    expect(documents['shipments/s'].status).toBe('delivered');
  });
});
