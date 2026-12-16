export type ReportTargetType = 'product' | 'user' | 'charity';
export type ReportStatus = 'open' | 'reviewing' | 'resolved' | 'rejected';

export const REPORT_TARGET_TYPES: ReportTargetType[] = [
  'product',
  'user',
  'charity',
];
export const REPORT_STATUSES: ReportStatus[] = [
  'open',
  'reviewing',
  'resolved',
  'rejected',
];

export interface Report {
  id: string;
  reporterId?: string;
  resolution?: 'removed_by_seller';
  purgeAt?: Date;
  targetType: ReportTargetType;
  targetId: string;
  reason: string;
  message?: string;
  status: ReportStatus;
  adminNote?: string;
  resolvedAt?: Date;
  resolvedBy?: string;
  createdAt: Date;
  updatedAt: Date;
}

export const isClosed = (status: unknown) =>
  status === 'resolved' || status === 'rejected';

export function threeMonthsAfter(date: Date): Date {
  const end = new Date(date);
  end.setUTCMonth(date.getUTCMonth() + 4, 0);
  end.setUTCDate(Math.min(date.getUTCDate(), end.getUTCDate()));
  return end;
}
