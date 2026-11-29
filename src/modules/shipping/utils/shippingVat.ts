export interface ShippingVatBreakdown {
  netPricePence: number;
  vatAmountPence: number;
  grossPricePence: number;
  vatRate: number;
}

export const calculateShippingVat = (
  netPricePence: number,
  vatRate: number,
): ShippingVatBreakdown => {
  const grossPricePence = Math.round(netPricePence * (1 + vatRate));
  return {
    netPricePence,
    vatAmountPence: grossPricePence - netPricePence,
    grossPricePence,
    vatRate,
  };
};
