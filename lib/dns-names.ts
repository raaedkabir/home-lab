export function normalizeName(name: string): string {
  return name.toLowerCase().replace(/\.$/, '');
}

export function isInZone(name: string, zoneName: string): boolean {
  return name === zoneName || name.endsWith(`.${zoneName}`);
}
