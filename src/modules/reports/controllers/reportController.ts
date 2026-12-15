import { Request, Response } from 'express';
import { ResponseHandler } from '../../../shared/utils/responseHandler';
import { sendListingSafetyError } from '../../../shared/utils/listingSafety';
import {
  REPORT_STATUSES,
  REPORT_TARGET_TYPES,
  ReportStatus,
  ReportTargetType,
} from '../model/Report';
import { ReportRepository } from '../repositories/ReportRepository';

const safeString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

const isSafeTargetIdentifier = (value: string): boolean =>
  value.length <= 128 &&
  value !== '.' &&
  value !== '..' &&
  !/[\/\\\x00-\x1f\x7f-\x9f]/.test(value);

export const createReport = async (
  req: Request,
  res: Response,
): Promise<void> => {
  const reporterId = (req as any).user?.uid;
  if (!reporterId) {
    ResponseHandler.unauthorized(res, 'Authentication required');
    return;
  }

  const targetType = safeString(req.body?.targetType);
  const targetId = safeString(req.body?.targetId);
  const reason = safeString(req.body?.reason);
  const message = safeString(req.body?.message) || undefined;

  if (
    !targetType ||
    !REPORT_TARGET_TYPES.includes(targetType as ReportTargetType) ||
    !targetId ||
    !isSafeTargetIdentifier(targetId) ||
    (targetType === 'product' && !/^[a-zA-Z0-9_-]{3,50}$/.test(targetId)) ||
    !reason ||
    reason.length > 100 ||
    (message && message.length > 2000)
  ) {
    ResponseHandler.badRequest(res, 'Invalid report details');
    return;
  }
  if (targetType === 'user' && targetId === reporterId) {
    ResponseHandler.badRequest(res, 'You cannot report yourself');
    return;
  }

  try {
    const report = await new ReportRepository().create({
      reporterId,
      targetType: targetType as ReportTargetType,
      targetId,
      reason,
      message,
    });
    ResponseHandler.created(res, { report }, 'Report submitted');
  } catch (error) {
    if (sendListingSafetyError(res, error)) return;
    console.error('reports.create_failed');
    ResponseHandler.internalServerError(res, 'Failed to submit report');
  }
};

export const listAdminReports = async (
  req: Request,
  res: Response,
): Promise<void> => {
  const status = safeString(req.query.status);
  const targetType = safeString(req.query.targetType);
  const cursor = safeString(req.query.cursor) || undefined;
  const limit = req.query.limit === undefined ? 25 : Number(req.query.limit);

  if (
    (cursor && !isSafeTargetIdentifier(cursor)) ||
    (status && !REPORT_STATUSES.includes(status as ReportStatus)) ||
    (targetType &&
      !REPORT_TARGET_TYPES.includes(targetType as ReportTargetType)) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  ) {
    ResponseHandler.badRequest(res, 'Invalid report query');
    return;
  }

  try {
    const result = await new ReportRepository().list({
      status: status as ReportStatus | undefined,
      targetType: targetType as ReportTargetType | undefined,
      limit,
      cursor,
    });
    ResponseHandler.success(res, result, 'Reports fetched');
  } catch (error) {
    if (error instanceof Error && error.message === 'cursor_not_found') {
      ResponseHandler.badRequest(res, 'Report cursor was not found');
      return;
    }
    console.error('reports.list_failed');
    ResponseHandler.internalServerError(res, 'Failed to fetch reports');
  }
};

export const getAdminReport = async (
  req: Request,
  res: Response,
): Promise<void> => {
  const reportId = safeString(req.params.reportId);
  if (!reportId || !isSafeTargetIdentifier(reportId)) {
    ResponseHandler.badRequest(res, 'Report ID is required');
    return;
  }
  try {
    const detail = await new ReportRepository().detail(reportId);
    if (!detail) {
      ResponseHandler.notFound(res, 'Report not found');
      return;
    }
    res.set('Cache-Control', 'private, no-store');
    ResponseHandler.success(res, detail, 'Report fetched');
  } catch {
    console.error('reports.get_failed');
    ResponseHandler.internalServerError(res, 'Failed to fetch report');
  }
};

export const updateAdminReportStatus = async (
  req: Request,
  res: Response,
): Promise<void> => {
  const reportId = safeString(req.params.reportId);
  const status = safeString(req.body?.status);
  const note =
    typeof req.body?.note === 'string' ? req.body.note.trim() : undefined;
  const expected = req.body?.expected;
  const retain = req.body?.retainForAppeal;
  const adminId = (req as any).user?.uid;
  if (
    !reportId ||
    !isSafeTargetIdentifier(reportId) ||
    !adminId ||
    (expected !== undefined &&
      (typeof expected?.updatedAt !== 'string' ||
        typeof expected?.deleted !== 'boolean')) ||
    (retain !== undefined && typeof retain !== 'boolean') ||
    (retain && (!note || !['resolved', 'rejected'].includes(status ?? ''))) ||
    !status ||
    !REPORT_STATUSES.includes(status as ReportStatus) ||
    (note && note.length > 2000)
  ) {
    ResponseHandler.badRequest(res, 'Invalid report status update');
    return;
  }
  try {
    const report = await new ReportRepository().updateStatus(
      reportId,
      status as ReportStatus,
      adminId,
      note,
      retain === true,
      expected,
    );
    if (!report) {
      ResponseHandler.notFound(res, 'Report not found');
      return;
    }
    ResponseHandler.success(res, { report }, 'Report updated');
  } catch (error) {
    if (sendListingSafetyError(res, error)) return;
    console.error('reports.update_failed');
    ResponseHandler.internalServerError(res, 'Failed to update report');
  }
};

export const getAdminReportPhoto = async (
  req: Request,
  res: Response,
): Promise<void> => {
  const { reportId, index } = req.params;
  if (
    typeof reportId !== 'string' ||
    typeof index !== 'string' ||
    !isSafeTargetIdentifier(reportId) ||
    !/^\d+$/.test(index)
  ) {
    ResponseHandler.badRequest(res, 'Invalid report photo');
    return;
  }
  try {
    const photo = await new ReportRepository().photo(reportId, Number(index));
    if (!photo) {
      ResponseHandler.notFound(res, 'Photo unavailable');
      return;
    }
    res
      .set({
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Type': photo.type,
      })
      .send(photo.bytes);
  } catch {
    ResponseHandler.internalServerError(res, 'Unable to load photo');
  }
};
