export type NotificationType =
  | 'order'
  | 'dispute'
  | 'refund'
  | 'shipping'
  | 'system';

export interface Notification {
  id: string;
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  data?: Record<string, string>;
  readAt?: Date;
  createdAt: Date;
}
