/**
 * The computer's power source, told to the editor's server
 * (POST /api/background {onBattery}): the work the app does on its own (the
 * background lane, server/background-lane.ts) waits while on battery unless
 * the person allows it in Settings.
 *
 * Told once when a server starts (`report`) and at every change. Electron's
 * `powerMonitor` gives the events on Windows and macOS; on Linux only the
 * value read at start is known.
 */

/** What is used of Electron's `powerMonitor` (tests give a fake one). */
export interface PowerSource {
  isOnBatteryPower(): boolean;
  on(event: "on-battery" | "on-ac", fn: () => void): unknown;
}

export interface PowerWatch {
  /** Tells the server the power source as it is now (call it when a server starts). */
  report(): Promise<void>;
}

export function watchPower(power: PowerSource, serverUrl: () => string | undefined, fetchFn: typeof fetch = fetch): PowerWatch {
  const send = async (onBattery: boolean): Promise<void> => {
    const url = serverUrl();
    if (!url) return;
    await fetchFn(`${url}/api/background`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ onBattery }) }).catch(() => {
      /* the server is closing: it is told again when the next one starts */
    });
  };
  power.on("on-battery", () => void send(true));
  power.on("on-ac", () => void send(false));
  return { report: () => send(power.isOnBatteryPower()) };
}
