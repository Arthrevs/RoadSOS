// 'ip' is a guess from the mobile network, often many kilometres off; 'last' is
// an older GPS position. Neither may be presented as where the person is now.
export const isApproximate = (location) => location?.source === 'ip' || location?.source === 'last';
