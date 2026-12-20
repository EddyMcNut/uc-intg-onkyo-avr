// What the firmware of the connected Remote supports, from the version it reports ("2.15.0", "2.15.0-beta").

// First firmware that shows a toggle item (a switch) on a user interface page.
const TOGGLE_ITEM_FIRMWARE = [2, 15] as const;

export function supportsToggleItem(firmware: string | undefined): boolean {
  const match = firmware?.match(/^v?(\d+)\.(\d+)/);
  if (!match) return false;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major > TOGGLE_ITEM_FIRMWARE[0] || (major === TOGGLE_ITEM_FIRMWARE[0] && minor >= TOGGLE_ITEM_FIRMWARE[1]);
}
