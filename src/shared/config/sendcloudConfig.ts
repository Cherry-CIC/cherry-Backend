import dotenv from 'dotenv';

dotenv.config();

export const DEFAULT_SHIPPING_VAT_RATE = 0.2;

type SendcloudLabelMode = 'off' | 'test' | 'live';

const parseLabelMode = (): SendcloudLabelMode => {
  const value = (process.env.SENDCLOUD_LABEL_MODE || 'test').toLowerCase();

  if (value === 'off' || value === 'test' || value === 'live') {
    return value;
  }

  console.warn(
    `Invalid SENDCLOUD_LABEL_MODE "${value}". Falling back to test labels.`,
  );
  return 'test';
};

const parseVatRate = (): number => {
  const rawValue = process.env.SENDCLOUD_VAT_RATE?.trim();
  if (!rawValue) return DEFAULT_SHIPPING_VAT_RATE;

  const value = Number(rawValue);
  return Number.isFinite(value) && value >= 0 && value <= 1
    ? value
    : DEFAULT_SHIPPING_VAT_RATE;
};

const parsePositiveInteger = (
  value: string | undefined,
  fallback: number,
): number => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

export const sendcloudConfig = {
  mode: (process.env.SENDCLOUD_MODE || 'live').toLowerCase(),
  labelMode: parseLabelMode(),
  publicKey: process.env.SENDCLOUD_PUBLIC_KEY || '',
  secretKey: process.env.SENDCLOUD_SECRET_KEY || '',
  webhookSignatureKey:
    process.env.SENDCLOUD_WEBHOOK_SIGNATURE_KEY ||
    process.env.SENDCLOUD_SECRET_KEY ||
    '',
  apiUrl: process.env.SENDCLOUD_API_URL || 'https://panel.sendcloud.sc/api/v2',
  servicePointsApiUrl:
    process.env.SENDCLOUD_SERVICE_POINTS_API_URL ||
    'https://servicepoints.sendcloud.sc/api/v2',
  enforcedCarrier: (
    process.env.SENDCLOUD_ENFORCED_CARRIER || 'inpost_gb'
  ).toLowerCase(),
  vatRate: parseVatRate(),
  pickupCollectionWindowHours: parsePositiveInteger(
    process.env.PICKUP_COLLECTION_WINDOW_HOURS,
    72,
  ),
};

// Validate configuration
if (
  sendcloudConfig.mode !== 'mock' &&
  (!sendcloudConfig.publicKey || !sendcloudConfig.secretKey)
) {
  console.warn(
    '⚠️  Sendcloud credentials are not configured. Please set SENDCLOUD_PUBLIC_KEY and SENDCLOUD_SECRET_KEY in your .env file.',
  );
}
