const mockMarkRead = jest.fn();
const mockSendTestEmail = jest.fn();

jest.mock('../services/EmailService', () => ({
  EmailService: jest.fn().mockImplementation(() => ({
    sendTestEmail: mockSendTestEmail,
  })),
}));

jest.mock('../repositories/DeviceTokenRepository', () => ({
  DeviceTokenRepository: jest.fn().mockImplementation(() => ({
    register: jest.fn(),
    remove: jest.fn(),
  })),
}));

jest.mock('../repositories/NotificationRepository', () => ({
  NotificationRepository: jest.fn().mockImplementation(() => ({
    listForUser: jest.fn(),
    markRead: mockMarkRead,
    markAllRead: jest.fn(),
    unreadCount: jest.fn(),
  })),
}));

import { markNotificationRead, sendTestResendEmail } from '../controllers/notificationController';

const createResponse = () => {
  const res: any = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
};

describe('notificationController.sendTestResendEmail', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('sends a test email through the email service', async () => {
    mockSendTestEmail.mockResolvedValue({
      sent: true,
      skipped: false,
      emailId: 'email-1',
    });

    const req: any = {
      body: {
        to: 'delivered@resend.dev',
      },
    };
    const res = createResponse();

    await sendTestResendEmail(req, res);

    expect(mockSendTestEmail).toHaveBeenCalledWith({
      to: 'delivered@resend.dev',
    });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        message: 'Test email sent successfully',
        data: {
          sent: true,
          skipped: false,
          emailId: 'email-1',
        },
      }),
    );
  });

  it('returns 500 when Resend rejects the test email', async () => {
    mockSendTestEmail.mockRejectedValue(
      new Error('Resend email failed: validation_error - invalid sender'),
    );

    const req: any = {
      body: {
        to: 'milo@yopmail.com',
      },
    };
    const res = createResponse();

    await sendTestResendEmail(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        message: 'Failed to send Resend test email',
      }),
    );
  });
});

describe('markNotificationRead', () => {
  beforeEach(() => { jest.clearAllMocks(); });

  it('rejects an ambiguous notification ID', async () => {
    const res = createResponse();
    await markNotificationRead({ user: { uid: 'me' }, params: { id: ['a', 'b'] } } as any, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockMarkRead).not.toHaveBeenCalled();
  });

  it('marks a single notification for the authenticated user', async () => {
    mockMarkRead.mockResolvedValueOnce(true);
    const res = createResponse();
    await markNotificationRead({ user: { uid: 'me' }, params: { id: 'a' } } as any, res);
    expect(mockMarkRead).toHaveBeenCalledWith('me', 'a');
    expect(res.status).toHaveBeenCalledWith(200);
  });
});
