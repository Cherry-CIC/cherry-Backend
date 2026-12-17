import { addCharityNames, ImpactSummary } from '../services/calculateImpact';

describe('addCharityNames', () => {
  it('adds names, and uses "Unknown charity" when a name is missing', () => {
    const summary: ImpactSummary = {
      bought: { total: 2500, byCharity: [{ charityId: 'wateraid', amount: 2500 }] },
      sold: { total: 1000, byCharity: [{ charityId: 'deleted-charity', amount: 1000 }] },
      total: {
        total: 3500,
        byCharity: [
          { charityId: 'wateraid', amount: 2500 },
          { charityId: 'deleted-charity', amount: 1000 },
        ],
      },
    };
    const names = new Map([['wateraid', 'WaterAid']]);

    const result = addCharityNames(summary, names);

    expect(result.bought.byCharity[0]).toEqual({ charityId: 'wateraid', amount: 2500, name: 'WaterAid' });
    expect(result.sold.byCharity[0].name).toBe('Unknown charity');
    expect(result.total.total).toBe(3500);
  });
});