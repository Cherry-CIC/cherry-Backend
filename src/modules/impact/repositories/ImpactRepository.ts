import { firestore } from '../../../shared/config/firebaseConfig';
import { Order } from '../../order/model/Order';

export class ImpactRepository {
  async getOrdersForUser(userId: string): Promise<Order[]> {
    const orders = firestore.collection('orders');

    const [boughtSnapshot, soldSnapshot] = await Promise.all([
      orders.where('userId', '==', userId).get(),
      orders.where('sellerId', '==', userId).get(),
    ]);

    const ordersById = new Map<string, Order>();
    for (const doc of [...boughtSnapshot.docs, ...soldSnapshot.docs]) {
      ordersById.set(doc.id, { id: doc.id, ...doc.data() } as Order);
    }

    return [...ordersById.values()];
  }
}