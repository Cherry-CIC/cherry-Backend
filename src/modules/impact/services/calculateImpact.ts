import { Order } from '../../order/model/Order';

// How much was raised for ONE charity, in pence.
export interface CharityAmount {
  charityId: string;
  amount: number;
}

// One slice of the tracker, e.g. "everything raised by buying".
export interface ImpactBreakdown {
  total: number;              // all charities added together, in pence
  byCharity: CharityAmount[]; // the amount for each charity
}

// The full answer the impact tracker needs.
export interface ImpactSummary {
  bought: ImpactBreakdown; // raised through things the user BOUGHT
  sold: ImpactBreakdown;   // raised through things the user SOLD
  total: ImpactBreakdown;  // bought + sold together
}

// Rule 1: should this order count towards someone's impact?
// An order counts once the buyer has confirmed they received the item and
// are happy with it, because that is when the funds are released to the charity.
export const countsTowardsImpact = (order: Order): boolean => {
  return (
    order.paymentStatus === 'succeeded' &&
    order.buyerConfirmedReceived === true &&
    !order.buyerDisputeStatus
  );
};

// Rule 2: how much did this order raise for charity, in pence?
export const amountRaised = (order: Order): number => {
  return order.charityProceeds ?? order.productAmount;
};

// Adds up a list of orders into a total and a per-charity breakdown.
const summarise = (orders: Order[]): ImpactBreakdown => {
  const amounts = new Map<string, number>();

  for (const order of orders) {
    const previous = amounts.get(order.charityId) ?? 0;
    amounts.set(order.charityId, previous + amountRaised(order));
  }

  const byCharity: CharityAmount[] = [];
  let total = 0;
  for (const [charityId, amount] of amounts) {
    byCharity.push({ charityId, amount });
    total += amount;
  }

  // Biggest charity first, so the chart and legend read nicely.
  byCharity.sort((a, b) => b.amount - a.amount);

  return { total, byCharity };
};

// The main calculator: works out one user's impact from a list of orders.
export const calculateImpact = (
  orders: Order[],
  userId: string,
): ImpactSummary => {
  const counted = orders.filter(countsTowardsImpact);

  const boughtOrders = counted.filter((order) => order.userId === userId);
  const soldOrders = counted.filter((order) => order.sellerId === userId);

  return {
    bought: summarise(boughtOrders),
    sold: summarise(soldOrders),
    total: summarise([...boughtOrders, ...soldOrders]),
  };
};

export interface NamedCharityAmount extends CharityAmount {
  name: string;
}

export interface NamedImpactBreakdown {
  total: number;
  byCharity: NamedCharityAmount[];
}

export interface NamedImpactSummary {
  bought: NamedImpactBreakdown;
  sold: NamedImpactBreakdown;
  total: NamedImpactBreakdown;
}

export const addCharityNames = (
  summary: ImpactSummary,
  charityNames: Map<string, string>,
): NamedImpactSummary => {
  const nameBreakdown = (breakdown: ImpactBreakdown): NamedImpactBreakdown => ({
    total: breakdown.total,
    byCharity: breakdown.byCharity.map((item) => ({
      ...item,
      name: charityNames.get(item.charityId) ?? 'Unknown charity',
    })),
  });

  return {
    bought: nameBreakdown(summary.bought),
    sold: nameBreakdown(summary.sold),
    total: nameBreakdown(summary.total),
  };
};