import { calculateShippingVat } from '../utils/shippingVat';

describe('shipping VAT', () => {
  it('calculates 20% VAT in pence with rounded gross pricing', () => {
    expect(calculateShippingVat(249, 0.2)).toEqual({
      netPricePence: 249,
      vatAmountPence: 50,
      grossPricePence: 299,
      vatRate: 0.2,
    });
  });

  it('rounds a half-penny gross amount up', () => {
    expect(calculateShippingVat(90, 0.15)).toEqual({
      netPricePence: 90,
      vatAmountPence: 14,
      grossPricePence: 104,
      vatRate: 0.15,
    });
  });
});
