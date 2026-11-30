export const productionGroups = [
  { id: 'conversion-port-klang', label: 'Conversion · Port Klang', division: 'Conversion', site: 'Port Klang' },
  { id: 'conversion-sendayan', label: 'Conversion · Sendayan', division: 'Conversion', site: 'Sendayan' },
  { id: 'roll-making-port-klang', label: 'Roll Making · Port Klang', division: 'Roll Making', site: 'Port Klang' }
];
export const productionGroup = id => productionGroups.find(group => group.id === id);
// Shift teams differ by site: Port Klang works A/B, Sendayan C/D; N is normal hours at both.
export const siteTeams = site => site === 'Sendayan' ? ['C', 'D', 'N'] : ['A', 'B', 'N'];
// The two rotating teams (Day/Night) of a division and site.
export const rotationTeams = groupId => siteTeams(productionGroup(groupId)?.site).slice(0, 2);
