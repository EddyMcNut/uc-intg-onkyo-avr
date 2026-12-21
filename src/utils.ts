// Helper to create a delay promise
export const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// Wait until `condition` holds, checking every 50 ms for at most `timeoutMs`. Returns whether it holds.
export async function waitUntil(condition: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    await delay(Math.min(50, remaining));
  }
  return true;
}

// Format a non-negative integer as uppercase hexadecimal with a fixed character width.
export function toHex(n: number, width: number): string {
  return n.toString(16).toUpperCase().padStart(width, "0");
}
