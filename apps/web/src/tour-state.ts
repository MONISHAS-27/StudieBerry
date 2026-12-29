type TourPreference = 'app' | 'app-pending' | 'highlight' | 'reminder';
const sessionPreferences = new Map<string, boolean>();

export function tourPreference(accountId: string, preference: TourPreference) {
  const key = `studieberry.tour.${preference}.${accountId}`;
  if (sessionPreferences.has(key)) return sessionPreferences.get(key) === true;
  try {
    const storage = preference === 'app-pending' ? sessionStorage : localStorage;
    return storage.getItem(key) === '1';
  } catch {
    return false;
  }
}

export function setTourPreference(accountId: string, preference: TourPreference, enabled = true) {
  const key = `studieberry.tour.${preference}.${accountId}`;
  try {
    const storage = preference === 'app-pending' ? sessionStorage : localStorage;
    if (enabled) storage.setItem(key, '1');
    else storage.removeItem(key);
  } catch {
    sessionPreferences.set(key, enabled);
  }
}

export type TourRouteState = { appTourStep?: number; startTrackingFromTour?: true };
