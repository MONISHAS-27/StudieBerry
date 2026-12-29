import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { TourDialog, type TourStep } from './tour-dialog';
import { setTourPreference, tourPreference, type TourRouteState } from './tour-state';

const steps: readonly (TourStep & { path: string })[] = [
  { title: 'My classrooms', description: 'Pick up where you left off and see what you’ve completed.', path: '/', anchor: 'classrooms' },
  { title: 'Courses', description: 'Browse an example course or generate one for something you want to learn.', path: '/courses', anchor: 'courses' },
  { title: 'Study Journal', description: 'Pick a date to write a note, revisit an entry, or set a reminder.', path: '/journal', anchor: 'journal-calendar' },
  { title: 'Start tracking', description: 'Track any activity. Set a recall break, then jot down what you remember when the timer goes off.', path: '/journal', anchor: 'tracking' },
  { title: 'BerryTrack', description: 'See what you tracked that day and flip through your saved recall notes.', path: '/journal', anchor: 'berrytrack' },
];

export function AppTour({ accountId }: { accountId: string }) {
  const location = useLocation();
  const navigate = useNavigate();
  const activeIndex = (location.state as TourRouteState | null)?.appTourStep;

  useEffect(() => {
    if (activeIndex === undefined && location.pathname === '/' && tourPreference(accountId, 'app-pending') && !tourPreference(accountId, 'app')) {
      navigate('/', { replace: true, state: { appTourStep: 0 } satisfies TourRouteState });
    }
  }, [accountId, activeIndex, location.pathname, navigate]);

  if (activeIndex === undefined || steps[activeIndex]?.path !== location.pathname) return null;

  function finish(tryTracking: boolean) {
    setTourPreference(accountId, 'app');
    setTourPreference(accountId, 'app-pending', false);
    const destination = tryTracking ? '/journal' : `${location.pathname}${location.search}${location.hash}`;
    navigate(destination, { replace: true, state: tryTracking ? { startTrackingFromTour: true } satisfies TourRouteState : null });
  }

  return <TourDialog label="StudieBerry app tour" steps={steps} index={activeIndex} finishLabel="Try tracking"
    onStep={(appTourStep) => navigate(steps[appTourStep].path, { replace: true, state: { appTourStep } satisfies TourRouteState })}
    onSkip={() => finish(false)} onFinish={() => finish(true)} />;
}
