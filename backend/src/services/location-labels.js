import { readFileSync } from 'node:fs';

const sites = JSON.parse(readFileSync(new URL('../config/attendance-sites.json', import.meta.url), 'utf8'));
export const officeSite = sites.find(site => site.defaultOffice);
const radians = degrees => degrees * Math.PI / 180;

export function distanceMetres(point, site) {
  const latitudeDelta = radians(site.latitude - point.latitude);
  const longitudeDelta = radians(site.longitude - point.longitude);
  const haversine = Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(radians(point.latitude)) * Math.cos(radians(site.latitude)) *
    Math.sin(longitudeDelta / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(Math.min(1, haversine)));
}

export function labelLocation(location, workMode) {
  if (!location) return location;
  if (workMode === 'home') return location;
  if (workMode === 'office' && officeSite) {
    const metres = distanceMetres(location, officeSite);
    return { ...location, officeDistance: Math.round(metres), withinOfficeRadius: metres <= officeSite.radiusMetres };
  }
  let closest;
  for (const site of sites) {
    const metres = distanceMetres(location, site);
    if (metres <= site.radiusMetres && (!closest || metres < closest.metres)) {
      closest = { name: site.name, address: site.address, metres };
    }
  }
  if (!closest) return location;
  return {
    ...location,
    nearbySite: { name: closest.name, address: closest.address, distanceMetres: Math.round(closest.metres) }
  };
}
