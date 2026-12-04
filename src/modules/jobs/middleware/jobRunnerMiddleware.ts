import { timingSafeEqual } from 'crypto';
import { Request, Response, NextFunction } from 'express';

export const jobRunnerMiddleware = (
  req: Request,
  res: Response,
  next: NextFunction,
): void => {
  const expected = process.env.SCHEDULED_JOBS_RUNNER_TOKEN;
  const received = req.header('x-job-runner-token');
  if (!expected || !received) {
    res.status(401).json({ success: false, message: 'Job runner authentication required' });
    return;
  }

  const expectedBuffer = Buffer.from(expected);
  const receivedBuffer = Buffer.from(received);
  if (
    expectedBuffer.length !== receivedBuffer.length ||
    !timingSafeEqual(expectedBuffer, receivedBuffer)
  ) {
    res.status(401).json({ success: false, message: 'Invalid job runner token' });
    return;
  }

  next();
};
