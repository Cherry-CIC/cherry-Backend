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
  // Work in ten-thousandths of a pound so positive half-pence round up
  // deterministically without relying on floating-point multiplication.
  const rateScale = 10_000;
  const rateBasisPoints = Math.round(vatRate * rateScale);
  const grossPricePence = Math.floor(
    (netPricePence * (rateScale + rateBasisPoints) + rateScale / 2) / rateScale,
  );
  return {
    netPricePence,
    vatAmountPence: grossPricePence - netPricePence,
    grossPricePence,
    vatRate,
  };
};
