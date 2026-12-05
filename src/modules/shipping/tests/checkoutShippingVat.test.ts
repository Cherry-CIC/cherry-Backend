import { CheckoutShippingService } from '../services/CheckoutShippingService';
import { sendcloudConfig } from '../../../shared/config/sendcloudConfig';

describe('CheckoutShippingService VAT pricing', () => {
  const originalVatRate = sendcloudConfig.vatRate;

  beforeEach(() => {
    sendcloudConfig.vatRate = 0.2;
  });

  afterAll(() => {
    sendcloudConfig.vatRate = originalVatRate;
  });

  it('returns gross customer pricing and preserves the net breakdown', async () => {
    const sendcloudService = {
      getCheckoutDeliveryOptions: jest.fn().mockResolvedValue([
        {
          id: 3747,
          title: 'InPost locker',
          service_point_input: 'required',
          shipping_rate: { value: 2.49, currency: 'GBP' },
        },
      ]),
    };
    const service = new CheckoutShippingService(sendcloudService as any);

    const [option] = await service.getDeliveryOptions({
      servicePointId: 'locker-1',
      country: 'GB',
      postalCode: 'SE18 4QH',
    });

    expect(option).toEqual(
      expect.objectContaining({
        pricePence: 299,
        netPricePence: 249,
        vatAmountPence: 50,
        vatRate: 0.2,
      }),
    );
  });

  it('applies VAT to every Sendcloud quote because quotes are treated as net', async () => {
    const sendcloudService = {
      getCheckoutDeliveryOptions: jest.fn().mockResolvedValue([
        {
          id: 3747,
          title: 'InPost locker',
          service_point_input: 'required',
          price: { amount: 2.49, currency: 'GBP' },
        },
      ]),
    };
    const service = new CheckoutShippingService(sendcloudService as any);

    const [option] = await service.getDeliveryOptions({
      servicePointId: 'locker-1',
      country: 'GB',
      postalCode: 'SE18 4QH',
    });

    expect(option).toEqual(
      expect.objectContaining({
        pricePence: 299,
        netPricePence: 249,
        vatAmountPence: 50,
        vatRate: 0.2,
      }),
    );
  });
});
