import { StrictMode, Suspense, lazy, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  Archive, ArrowLeft, ArrowRight, BookOpen, BookOpenCheck, Braces,
  Check, ChevronRight, CircleCheck, Clock3, CodeXml, ExternalLink, GraduationCap, LayoutDashboard,
  LibraryBig, ListChecks, Lock, NotebookPen, PanelLeftClose, PanelLeftOpen, Pencil, Plus, Search, Sparkles, Target, Terminal, Trash2, Trophy, UserRound, X,
} from 'lucide-react';
import { api, type Classroom, type Dashboard, type Detail, type DiaryToday, type LessonReference, type QuizResult, type StudyPlan, type Subject } from './api';
import { AccountPage, AuthProvider, ClassroomReminder, ForgotPasswordPage, ResetPasswordPage, SignInPage, useAuth, VerifyEmailPage } from './account';
import { AppTour } from './app-tour';
import Activity from './activity';
import CourseFlowchart from './course-flowchart';
import { indiaDay } from './india-date';
import type { TrackingStatus } from './journal-tracking';
import { invalidateStudyReads } from './read-cache';
import TopicFlowchart from './topic-flowchart';
import LessonHighlights from './lesson-highlights';
import LoadingIndicator from './loading-indicator';
import { StudyUnitSelect, type StudyTimeUnit } from './study-unit-select';
import { preloadStudyRead, useData, useStudyRead, type DataRead } from './use-data';
import './style.css';

const JournalTimesheet = lazy(() => import('./journal-tracking').then(({ JournalTimesheet }) => ({ default: JournalTimesheet })));
const QuizResults = lazy(() => import('./dashboard-analytics'));
const sidebarPreference = 'studieberry.sidebarCollapsed';

const courseIcons = {
  python: Terminal, java: Braces, html: CodeXml, css: Braces, javascript: CodeXml, dsa: Braces,
  aptitude: Target, 'tnpsc-4': GraduationCap, 'tnpsc-2': GraduationCap, 'tnpsc-2a': GraduationCap,
};

function CourseIcon({ id }: { id: string }) {
  const Icon = courseIcons[id as keyof typeof courseIcons] ?? BookOpen;
  return <span className={`course-icon icon-${id}`}><Icon size={21} aria-hidden="true" /></span>;
}

function Notice({ error, retry, loading }: { error?: string; retry?: () => void; loading?: string }) {
  if (!error) return <LoadingIndicator label={loading} />;
  return <div className="notice" role="alert"><p>{error}</p>{retry && <button className="button secondary" onClick={retry}>Try again</button>}</div>;
}

function Shell({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const { data } = useAuth();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try { return localStorage.getItem(sidebarPreference) === 'true'; }
    catch { return false; }
  });
  const account = data?.account;
  const accountPath = account ? '/account' : '/signin';
  const accountName = account ? account.displayName ?? account.email.split('@', 1)[0] : 'Sign in';
  const sidebarAction = sidebarCollapsed ? 'Open sidebar' : 'Close sidebar';
  const SidebarIcon = sidebarCollapsed ? PanelLeftOpen : PanelLeftClose;
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  useEffect(() => {
    try { localStorage.setItem(sidebarPreference, String(sidebarCollapsed)); }
    catch { /* The toggle still works when browser storage is unavailable. */ }
  }, [sidebarCollapsed]);
  return <div className={`app-shell${sidebarCollapsed ? ' sidebar-collapsed' : ''}`}>
    <a className="skip" href="#main-content">Skip to content</a>
    <header className="sidebar">
      <div className="sidebar-heading">
        <Link to="/" className="brand" aria-label="StudieBerry home">
          <span className="brand-icon"><BookOpen size={21} aria-hidden="true" /></span>
          <span>Studie<span className="brand-accent">Berry</span></span>
        </Link>
        <button type="button" className="sidebar-toggle" aria-label={sidebarAction} title={sidebarAction}
          aria-controls="main-navigation" aria-expanded={!sidebarCollapsed} onClick={() => setSidebarCollapsed((collapsed) => !collapsed)}>
          <SidebarIcon size={19} aria-hidden="true" />
        </button>
        {data && <NavLink to={accountPath} className="mobile-account-link" aria-label={account ? 'Account' : 'Sign in'}>
          <UserRound size={19} aria-hidden="true" />
        </NavLink>}
      </div>
      <nav id="main-navigation" aria-label="Main navigation">
        {account && <NavLink to="/" end><LayoutDashboard size={18} aria-hidden="true" /><span>Dashboard</span></NavLink>}
        <NavLink to="/courses" data-tour-anchor="courses"><LibraryBig size={18} aria-hidden="true" /><span>Courses</span></NavLink>
        {account && <NavLink to="/journal"><NotebookPen size={18} aria-hidden="true" />
          <span><span className="journal-nav-prefix">Study{' '}</span>Journal</span>
        </NavLink>}
        <Link className="button primary sidebar-action" to="/courses"><Plus size={17} aria-hidden="true" /> New classroom</Link>
        {data && <NavLink className="account-link" to={accountPath} title={accountName}>
          <span className="account-icon"><UserRound size={18} aria-hidden="true" /></span>
          <span className="sidebar-account-name">{accountName}</span>
        </NavLink>}
      </nav>
    </header>
    <div className="site-content">
      <main id="main-content" className="page">{children}</main>
      <footer className="footer"><BookOpen size={15} aria-hidden="true" /> StudieBerry</footer>
    </div>
  </div>;
}

function StudyBanner({ journal = false }: { journal?: boolean }) {
  return <section className={`hero ${journal ? 'journal-hero' : 'dashboard-hero'}`}>
    <div className="hero-art" aria-hidden="true" />
    <div className="hero-copy">
      {journal ? <><h1>Study Journal</h1><p>Small bites, Big shine</p></> : <>
        <h1>Small bites, <span>Big shine</span></h1>
        <p>Build a study plan that fits your day.<span className="dashboard-hero-note"> Note it and Make it !!!</span></p>
        <Link className="button primary" to="/courses">Explore courses <ArrowRight size={17} aria-hidden="true" /></Link>
      </>}
    </div>
  </section>;
}

function ClassroomCard({ classroom }: { classroom: Classroom }) {
  const href = `/classrooms/${classroom.id}`;
  const progress = classroom.completedIds.length;
  const review = classroom.archived || classroom.isComplete;
  const next = review || classroom.nextBatchReady ? href : classroom.nextLessonId ? `${href}/lessons/${classroom.nextLessonId}` : `${href}/quiz`;
  return <article className="panel classroom-card">
    <CourseIcon id={classroom.catalogSubjectId ?? classroom.subject.id} />
    <div className="classroom-info"><Link to={href} className="title-link">{classroom.subject.title}</Link><p>{progress} of {classroom.totalLessons} lessons{classroom.bestScore !== null && ` · Quiz ${classroom.bestScore}/3`}</p>
      <progress aria-label={`${classroom.subject.title} lessons completed`} value={progress} max={classroom.totalLessons} /></div>
    <Link className="button secondary" to={next}>{review ? 'Review' : 'Continue'} <ChevronRight size={16} /></Link>
  </article>;
}

function DashboardPage({ dashboard, journal }: { dashboard: DataRead<Dashboard>; journal: ReactNode }) {
  const { data, error, errorStatus, retry } = dashboard;
  const [showArchived, setShowArchived] = useState(false);
  if (!data) return <>
    <Notice loading="Loading classrooms and progress…" error={errorStatus === 401 ? undefined : error} retry={retry} />
    <div className="dashboard-sections">{journal}</div>
  </>;

  const classrooms = data.classrooms.filter(({ archived }) => archived === showArchived);
  const attemptedClassrooms = data.classrooms.filter(({ quizMarks }) => quizMarks.length > 0);
  const lessons = data.classrooms.reduce((total, item) => total + item.completedIds.length, 0);
  const quizzes = attemptedClassrooms.filter(({ bestScore }) => bestScore !== null && bestScore >= data.quizPassMark).length;
  const stats = [
    { kind: 'subjects', Icon: LibraryBig, value: data.classrooms.length, label: 'Subjects enrolled' },
    { kind: 'lessons', Icon: BookOpenCheck, value: lessons, label: 'Lessons completed' },
  ];
  if (attemptedClassrooms.length) stats.push({ kind: 'quizzes', Icon: Trophy, value: quizzes, label: 'Quizzes passed' });
  return <>
    <div className="stats">
      {stats.map(({ kind, Icon, value, label }) => <div className={`panel stat stat-${kind}`} key={kind}>
        <span className="stat-icon"><Icon size={20} aria-hidden="true" /></span>
        <div><strong>{value}</strong><span>{label}</span></div>
      </div>)}
    </div>
    <div className="dashboard-sections">
      {journal}
      <Activity days={data.days} classrooms={data.classrooms} />
      <section className="dashboard-classrooms" aria-labelledby="classrooms-heading">
        <div className="section-heading" data-tour-anchor="classrooms"><h2 id="classrooms-heading">My classrooms</h2><Link className="text-link" to="/courses">Browse courses <ArrowRight size={15} /></Link></div>
        {data.classrooms.length > 0 && <div className="filters" role="group" aria-label="Classroom status">
          <button className="filter" aria-pressed={!showArchived} onClick={() => setShowArchived(false)}>Current</button>
          <button className="filter" aria-pressed={showArchived} onClick={() => setShowArchived(true)}>Archived</button>
        </div>}
        {classrooms.length > 0 ? <div className="list">{classrooms.map((classroom) => <ClassroomCard key={classroom.id} classroom={classroom} />)}</div> :
          <div className="panel empty-classrooms"><span className="heading-icon"><BookOpen size={24} /></span>
            <h3>{showArchived ? 'No archived classrooms' : 'No current classrooms'}</h3>
            {!showArchived && <Link className="button secondary" to="/courses"><Plus size={16} /> Start a classroom</Link>}
          </div>}
      </section>
      {attemptedClassrooms.length > 0 && <Suspense fallback={<LoadingIndicator label="Loading quiz results…" />}>
        <QuizResults classrooms={attemptedClassrooms} quizPassMark={data.quizPassMark} />
      </Suspense>}
    </div>
  </>;
}

function DashboardRoute({ dashboard, journal }: { dashboard: DataRead<Dashboard>; journal: ReactNode }) {
  const { data, error, retry } = useAuth();
  if (!data) return <Notice error={error} retry={retry} />;
  if (!data.account) return <Navigate to="/signin" replace />;
  return <><StudyBanner /><DashboardPage dashboard={dashboard} journal={journal} /></>;
}

function JournalRoute({ journal }: { journal: ReactNode }) {
  const { data, error, retry } = useAuth();
  if (!data) return <Notice error={error} retry={retry} />;
  if (!data.account) return <Navigate to="/signin" replace />;
  return <>
    <StudyBanner journal />
    {journal}
  </>;
}

function TimesheetRoute() {
  const { data, error, retry } = useAuth();
  if (!data) return <Notice error={error} retry={retry} />;
  if (!data.account) return <Navigate to="/signin" replace />;
  return <Suspense fallback={<Notice />}><JournalTimesheet /></Suspense>;
}

type ClassroomSettings = Pick<Classroom, 'goal' | 'dailyMinutes'>;
const minutesPerHour = 60;
const hoursPerDay = 24;
const maxDailyStudyMinutes = hoursPerDay * minutesPerHour;

function ClassroomForm({ subject, settings, initialTitle, generateCatalog, save, cancel }: {
  subject?: Subject; settings?: ClassroomSettings; initialTitle?: string; generateCatalog?: boolean;
  save: (settings: ClassroomSettings, title: string) => Promise<void>; cancel: () => void;
}) {
  const formId = useId();
  const [title, setTitle] = useState(initialTitle ?? '');
  const [goal, setGoal] = useState(settings?.goal ?? '');
  const [studyTime, setStudyTime] = useState(String(settings?.dailyMinutes ?? 30));
  const [studyUnit, setStudyUnit] = useState<StudyTimeUnit>('minutes');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const hours = studyUnit === 'hours';

  function changeStudyUnit(next: StudyTimeUnit) {
    if (next === studyUnit) return;
    if (studyTime) {
      const amount = Number(studyTime);
      const converted = hours ? amount * minutesPerHour : amount / minutesPerHour;
      setStudyTime(String(Number(converted.toFixed(hours ? 6 : 8))));
    }
    setStudyUnit(next);
    setError('');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const chosenMinutes = Number(studyTime) * (hours ? minutesPerHour : 1);
    const dailyMinutes = Math.round(chosenMinutes);
    if (!Number.isFinite(chosenMinutes) || Math.abs(chosenMinutes - dailyMinutes) > 0.000001 || dailyMinutes < 1 || dailyMinutes > maxDailyStudyMinutes) {
      setError('Choose a study time from 1 minute to 24 hours in whole minutes. For example, 1.5 hours is 90 minutes.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await save({ goal, dailyMinutes }, title);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return <form className="panel classroom-form" onSubmit={submit} aria-labelledby={`${formId}-heading`}>
    <div className="section-heading">
      <h2 id={`${formId}-heading`}>{settings ? 'Classroom settings' : subject ? `Start ${subject.title}` : 'Add custom subject'}</h2>
      {!settings && <CourseIcon id={subject?.id ?? 'custom'} />}
    </div>
    {!subject && <>
      <label htmlFor={`${formId}-title`}>Subject name</label>
      <input id={`${formId}-title`} autoFocus required maxLength={80} value={title}
        onChange={(event) => setTitle(event.target.value)} placeholder="For example, Digital photography" disabled={busy} />
    </>}
    <label htmlFor={`${formId}-goal`}>What do you want to learn?</label>
    <textarea autoFocus={Boolean(subject)} required minLength={3} maxLength={240} id={`${formId}-goal`} value={goal} onChange={(event) => setGoal(event.target.value)} placeholder="For example, learn enough to solve beginner exercises" disabled={busy} />
    <div className="study-duration-fields">
      <div className="study-duration-control">
        <label htmlFor={`${formId}-study-time`}>Study time</label>
        <input id={`${formId}-study-time`} type="number" inputMode={hours ? 'decimal' : 'numeric'}
          min={hours ? 0 : 1} max={hours ? hoursPerDay : maxDailyStudyMinutes} step={hours ? 'any' : 1} required
          value={studyTime} onChange={(event) => { setStudyTime(event.target.value); setError(''); }} disabled={busy} />
      </div>
      <StudyUnitSelect value={studyUnit} disabled={busy} onChange={changeStudyUnit} />
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    {(!subject || generateCatalog) && busy && <p role="status">Building the topic roadmap…</p>}
    <div className="actions"><button type="button" className="button secondary" onClick={cancel} disabled={busy}>Cancel</button>
      <button className="button primary" disabled={busy}>{busy ? (generateCatalog ? 'Generating…' : subject ? 'Saving…' : 'Creating…')
        : settings ? 'Save settings' : generateCatalog ? 'Generate classroom' : subject ? 'Create classroom' : 'Generate course'}</button></div>
  </form>;
}

function CoursesPage() {
  const navigate = useNavigate();
  const isOpen = useRef(false);
  const auth = useAuth();
  const catalog = useData<(Subject & { aiAvailable: boolean })[]>('/subjects');
  const classrooms = useData<Classroom[]>('/classrooms');
  const [selected, setSelected] = useState<Subject | { initialTitle: string } | null>(null);
  const [category, setCategory] = useState('All courses');
  const [search, setSearch] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const searchId = useId();
  const searchButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    isOpen.current = true;
    return () => { isOpen.current = false; };
  }, []);
  const aiAvailable = Boolean(catalog.data?.[0]?.aiAvailable);
  const catalogById = new Map(catalog.data?.map((subject) => [subject.id, subject]));
  const generatedSubjects = new Set(classrooms.data?.map(({ catalogSubjectId }) => catalogSubjectId));
  const addedCourses = (classrooms.data ?? []).flatMap((classroom) => {
    const { subject, catalogSubjectId } = classroom;
    const example = !catalogSubjectId && catalogById.has(subject.id);
    if (example && (aiAvailable || generatedSubjects.has(subject.id))) return [];
    return [{ subject: catalogById.get(catalogSubjectId ?? subject.id) ?? subject, classroom }];
  });
  const addedSubjectIds = new Set(addedCourses.map(({ subject }) => subject.id));
  const categories = ['All courses', 'Programming', 'Web development', 'Quantitative skills', 'Exam preparation'];
  if (addedCourses.some(({ subject }) => subject.category === 'Custom subjects')) categories.push('Custom subjects');
  const query = search.trim().toLowerCase();
  const SearchIcon = searchOpen ? X : Search;
  const searchLabel = searchOpen ? 'Close course search' : 'Search courses';
  const otherCourses = (catalog.data ?? []).filter(({ id }) => !addedSubjectIds.has(id))
    .map((subject) => ({ subject, classroom: undefined }));
  const courses = [...addedCourses, ...otherCourses].filter(({ subject }) =>
    (category === 'All courses' || subject.category === category) &&
    `${subject.title} ${subject.description}`.toLowerCase().includes(query));

  async function create(subjectId: string, settings: ClassroomSettings) {
    const classroom = await api<Classroom>('/classrooms/catalog', { method: 'POST', body: { subjectId, ...settings } });
    if (isOpen.current) navigate(`/classrooms/${classroom.id}`, { state: { showFallback: aiAvailable && !classroom.catalogSubjectId } });
  }

  async function createCustom(settings: ClassroomSettings, title: string) {
    const classroom = await api<Detail>('/classrooms/custom', { method: 'POST', body: { ...settings, title } });
    if (isOpen.current) navigate(`/classrooms/${classroom.id}`);
  }

  return <>
    <div className="page-heading dashboard-heading">
      <div data-tour-anchor="courses"><h1>Explore courses</h1><p>{aiAvailable ? 'Choose a subject or build a custom roadmap.' : 'Choose an example course or build a custom roadmap.'}</p></div>
      <div className="catalog-actions">
        <button className="button secondary" disabled={Boolean(selected && 'initialTitle' in selected)}
          onClick={() => {
            setSelected({ initialTitle: search.trim().slice(0, 80) });
            setSearchOpen(false);
            window.scrollTo(0, 0);
          }}>
          <Plus size={16} aria-hidden="true" /> Add custom subject
        </button>
        <button className="button secondary catalog-search-toggle" type="button" ref={searchButton}
          aria-label={searchLabel} title={!searchOpen && query ? 'Search courses (filter active)' : searchLabel}
          aria-expanded={searchOpen} aria-controls={searchOpen ? searchId : undefined} data-filtered={Boolean(query)}
          onClick={() => setSearchOpen(!searchOpen)}>
          <SearchIcon size={19} aria-hidden="true" />
        </button>
        {searchOpen && <input className="catalog-search-input" type="search" id={searchId} aria-label="Search courses"
          value={search} placeholder="Search by subject or topic" autoFocus onChange={(event) => setSearch(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            setSearchOpen(false);
            searchButton.current?.focus();
          }} />}
      </div>
    </div>
    {selected && (('initialTitle' in selected || aiAvailable) && !auth.data?.account
      ? <div className="panel classroom-form">
        {!auth.data ? <Notice error={auth.error} retry={auth.retry} />
          : <p><Link className="text-link" to="/signin">Sign in</Link> to {'id' in selected ? 'generate a classroom' : 'add a custom subject'}.</p>}
      </div>
      : 'id' in selected
        ? <ClassroomForm key={selected.id} subject={selected} generateCatalog={aiAvailable}
          save={(settings) => create(selected.id, settings)} cancel={() => setSelected(null)} />
        : <ClassroomForm key="custom" initialTitle={selected.initialTitle} save={createCustom} cancel={() => setSelected(null)} />)}
    {!catalog.data || !classrooms.data ? <Notice error={catalog.error ?? classrooms.error} retry={() => { catalog.retry(); classrooms.retry(); }} /> : <>
      <div className="filters" role="group" aria-label="Course categories">{categories.map((value) => <button key={value} className="filter" aria-pressed={value === category} onClick={() => setCategory(value)}>{value}</button>)}</div>
      {courses.length === 0 && <div className="panel empty-classrooms">
        <h3>No matching courses</h3>
        {query && <p>Use Add custom subject to start a classroom for this topic.</p>}
        <button className="button secondary" onClick={() => { setSearch(''); setCategory('All courses'); }}>Clear filters</button>
      </div>}
      <div className="catalog">{courses.map(({ subject, classroom }) => {
        const custom = subject.category === 'Custom subjects';
        return <article className="panel course-card" key={subject.id}>
          <div className="course-top"><CourseIcon id={subject.id} /><span>{subject.category}</span></div>
          <h2>{subject.title}</h2><p>{subject.description}</p>
          <div className="course-footer">
            {custom ? classroom && <span><BookOpen size={15} aria-hidden="true" /> {classroom.totalLessons} lessons</span>
              : <span>{classroom?.catalogSubjectId ? 'AI-generated course' : aiAvailable ? 'AI classroom' : 'Example course'}</span>}
            {classroom ? <Link className="text-link" to={`/classrooms/${classroom.id}`}>{classroom.archived ? 'View archive' : 'Open classroom'} <ChevronRight size={16} /></Link> :
              <button className="text-link" onClick={() => { setSelected(subject); window.scrollTo(0, 0); }} aria-label={`Start ${subject.title}`}>Start course <ChevronRight size={16} /></button>}
          </div>
        </article>;
      })}</div>
    </>}
  </>;
}

function BackLink({ to, children }: { to: string; children: ReactNode }) {
  return <Link to={to} className="back-link"><ArrowLeft size={16} /> {children}</Link>;
}

function LessonRoadmap({ classroom, unlock, busy, unlocking, batchError }: {
  classroom: Detail; unlock: () => void; busy: boolean; unlocking: boolean; batchError: string;
}) {
  const visibleLessons = classroom.lessons.slice(classroom.batchStart);
  const modules = classroom.modules ?? [{ title: '', outcome: '', lessonIds: visibleLessons.map(({ id }) => id) }];
  const more = classroom.nextBatchSize;
  const awaitingFirstLesson = classroom.draft && !classroom.lessons.length;
  const hasFinalQuiz = classroom.modules || classroom.roadmap;
  return <section className="panel roadmap">
    <div className="section-heading">
      <div><h2>{classroom.draft ? 'Lesson preview' : classroom.roadmap ? 'Lessons' : 'Roadmap'}</h2>
        <p>{classroom.draft ? `${classroom.totalLessons} planned lessons` : `${classroom.completedIds.length} of ${classroom.totalLessons} lessons complete`}</p>
      </div>
      {classroom.roadmap ? <a className="text-link" href="#topic-flowchart-title">Topic flowchart</a>
        : <span className="heading-icon"><ListChecks size={21} /></span>}
    </div>
    {!classroom.source && !classroom.roadmap && <p className="plan-source">AI-generated lessons</p>}
    {modules.map(({ title, outcome, lessonIds }, moduleIndex) => <div className="roadmap-module" key={moduleIndex}>
      {title && <><h3>{title}</h3><p>{outcome}</p></>}
      <ol className="roadmap-list">{classroom.lessons.filter(({ id }) => lessonIds.includes(id)).map((lesson) => {
        const completed = classroom.completedIds.includes(lesson.id);
        const index = classroom.lessons.indexOf(lesson);
        const row = <>
          <span className={`roadmap-step ${completed ? 'done' : ''}`}>{completed ? <Check size={17} /> : index + 1}</span>
          <span><strong>{lesson.title}</strong><small>{classroom.draft ? 'Preview' : completed ? 'Completed' : lesson.locked ? 'Locked' : 'Up next'}</small></span>
          {lesson.locked ? <Lock size={16} aria-hidden="true" /> : <ChevronRight size={19} aria-hidden="true" />}
        </>;
        return <li key={lesson.id}>{lesson.locked ? <div className="roadmap-locked">{row}</div>
          : <Link to={`lessons/${lesson.id}`}>{row}</Link>}</li>;
      })}</ol>
    </div>)}
    {more > 0 && !classroom.archived && (!classroom.draft || awaitingFirstLesson) && <div className="lesson-batch">
      {classroom.nextBatchReady
        ? <button className="button primary" onClick={unlock} disabled={busy}>
          <Sparkles size={16} /> {unlocking ? 'Writing the lesson…' : awaitingFirstLesson ? 'Generate first lesson' : 'Unlock next lesson'}
        </button>
        : <p><Lock size={16} aria-hidden="true" /> Finish your available lessons to unlock the next one.</p>}
      {unlocking && <p role="status">Writing explanations, examples, and practice. This can take up to two minutes.</p>}
      {batchError && <p className="error" role="alert">{batchError}</p>}
    </div>}
    {!classroom.draft && <div className="quiz-line">
      <div><h3>{hasFinalQuiz ? 'Final quiz' : 'Course quiz'}</h3>
        <p>{classroom.quizLocked ? 'Finish all lessons to unlock' : classroom.bestScore === null || !classroom.quiz.length ? '3 questions' : `Best score: ${classroom.bestScore}/3`}</p>
      </div>
      {!classroom.archived && (classroom.quizLocked ? <Lock size={17} aria-hidden="true" />
        : <Link className="button secondary" to="quiz">{classroom.bestScore === null || !classroom.quiz.length ? 'Take quiz' : 'Retake quiz'} <ArrowRight size={15} /></Link>)}
    </div>}
  </section>;
}

function ClassroomPage() {
  const { id } = useParams();
  const detail = useData<Detail>(`/classrooms/${id}`);
  const [editing, setEditing] = useState(false);
  const navigate = useNavigate();
  const { state } = useLocation();
  const { data: auth } = useAuth();
  const [action, setAction] = useState<'plan' | 'archive' | 'expand' | 'unlock' | 'add' | 'delete' | 'generate-classroom' | 'example' | null>(null);
  const [error, setError] = useState('');
  const [batchError, setBatchError] = useState('');
  const [status, setStatus] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const deleteDialog = useRef<HTMLDialogElement>(null);
  if (!detail.data) return <><BackLink to="/">Dashboard</BackLink><Notice error={detail.error} retry={detail.retry} /></>;
  const classroom = detail.data;
  const busy = Boolean(action);
  const isCustom = !classroom.source;
  const deleteButton = isCustom && <button className="button secondary danger-text"
    onClick={() => { setDeleteError(''); deleteDialog.current?.showModal(); }} disabled={busy}>
    <Trash2 size={16} /> {classroom.draft ? 'Delete draft' : 'Delete course'}
  </button>;

  async function generateCatalogClassroom() {
    setAction('generate-classroom');
    setError('');
    setStatus('');
    try {
      const generated = await api<Classroom>('/classrooms/catalog', {
        method: 'POST', body: { subjectId: classroom.subject.id, goal: classroom.goal, dailyMinutes: classroom.dailyMinutes },
      });
      if (generated.catalogSubjectId) navigate(`/classrooms/${generated.id}`);
      else setStatus('AI couldn’t generate the classroom. The example lessons are available below.');
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setAction(null);
    }
  }

  async function addToClassroom() {
    setAction('add');
    setError('');
    try {
      detail.update(await api<Detail>(`/classrooms/${id}/add`, { method: 'POST' }));
      setStatus('Course added to your classrooms.');
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setAction(null);
    }
  }

  async function openExampleCourse(subjectId: string) {
    setAction('example');
    setError('');
    try {
      const example = await api<Classroom>('/classrooms', {
        method: 'POST', body: { subjectId, goal: classroom.goal, dailyMinutes: classroom.dailyMinutes },
      });
      setBatchError('');
      navigate(`/classrooms/${example.id}`);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setAction(null);
    }
  }

  async function deleteCourse() {
    setAction('delete');
    setDeleteError('');
    try {
      await api<void>(`/classrooms/${id}`, { method: 'DELETE' });
      deleteDialog.current?.close();
      navigate('/courses', { replace: true });
    } catch (failure) {
      setDeleteError((failure as Error).message);
    } finally {
      setAction(null);
    }
  }

  async function saveSettings(settings: ClassroomSettings) {
    const updated = await api<Detail>(`/classrooms/${id}/settings`, { method: 'PUT', body: settings });
    detail.update(updated);
    setEditing(false);
    setStatus('Classroom settings saved.');
  }

  async function toggleArchive() {
    setAction('archive');
    setError('');
    setStatus('');
    try {
      const updated = await api<Detail>(`/classrooms/${id}/archive`, { method: 'PUT', body: { archived: !classroom.archived } });
      detail.update(updated);
      if (!updated.archived) setStatus('Classroom restored.');
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setAction(null);
    }
  }

  async function generate() {
    setAction('plan');
    setError('');
    setStatus('');
    try {
      const plan = await api<StudyPlan>(`/classrooms/${id}/study-plan`, { method: 'POST' });
      detail.update({ ...classroom, plan });
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setAction(null);
    }
  }

  async function updateCourse(operation: 'expand' | 'unlock') {
    setAction(operation);
    setError('');
    setBatchError('');
    setStatus('');
    try {
      const path = operation === 'expand' ? 'expand' : 'lesson-batches';
      const updated = await api<Detail>(`/classrooms/${id}/${path}`, {
        method: 'POST', body: operation === 'unlock' ? { lessonId: classroom.nextLessonId } : undefined,
      });
      detail.update(updated);
      if (operation === 'expand') {
        setStatus('Your updated roadmap is ready. Saved lessons and progress are available.');
      } else if (updated.lessons.some((lesson) => lesson.id === classroom.nextLessonId && !lesson.locked)) {
        navigate(`lessons/${classroom.nextLessonId}`);
      } else {
        setBatchError('The next lesson changed. Try unlocking it again.');
      }
    } catch (failure) {
      if (operation === 'unlock') setBatchError((failure as Error).message);
      else setError((failure as Error).message);
    } finally {
      setAction(null);
    }
  }
  const exampleSubjectId = classroom.draft && batchError ? classroom.catalogSubjectId : null;
  return <>
    {classroom.draft ? <BackLink to="/courses">Courses</BackLink> : <BackLink to="/">Dashboard</BackLink>}
    <div className="page-heading course-heading"><CourseIcon id={classroom.catalogSubjectId ?? classroom.subject.id} /><div><h1>{classroom.subject.title}</h1><p>{classroom.goal}</p></div></div>
    {classroom.draft ? <div className="panel archive-notice">
      <div><h2>{classroom.starterRoadmap ? 'Starter roadmap' : 'Course draft'}</h2>
        <p>{classroom.starterRoadmap ? 'Full roadmap generation took too long. You can start with this outline or try again.'
          : 'Review the roadmap and first lesson before adding this course to your classroom.'}</p></div>
      <div className="classroom-actions">
        {classroom.starterRoadmap && <button className="button secondary" disabled={busy} onClick={() => updateCourse('expand')}>
          <Sparkles size={16} aria-hidden="true" /> {action === 'expand' ? 'Generating…' : 'Generate full roadmap'}
        </button>}
        <button className="button primary" onClick={addToClassroom} disabled={busy || !classroom.lessons.length}>
          <Plus size={16} /> {action === 'add' ? 'Adding…' : 'Add to classroom'}
        </button>
        {exampleSubjectId && <button className="button secondary" onClick={() => openExampleCourse(exampleSubjectId)} disabled={busy}>
          {action === 'example' ? 'Opening example…' : 'Use example course'}
        </button>}
        {deleteButton}
      </div>
    </div> : classroom.archived ? <div className="panel archive-notice">
      <div><h2>Classroom archived</h2><p>Restore it to continue studying. Your progress is saved.</p></div>
      <div className="classroom-actions">
        <button className="button primary" onClick={toggleArchive} disabled={busy}>{action === 'archive' ? 'Restoring…' : 'Restore classroom'}</button>
        {deleteButton}
      </div>
    </div> : !editing && <div className="classroom-toolbar">
      <button className="button secondary" disabled={busy} onClick={() => { setError(''); setStatus(''); setEditing(true); }}>
        <Pencil size={15} /> Edit settings
      </button>
      <button className="button secondary" onClick={toggleArchive} disabled={busy}>
        <Archive size={16} /> {action === 'archive' ? 'Archiving…' : 'Archive classroom'}
      </button>
      {classroom.source && classroom.aiAvailable && auth?.account && <button className="button primary" onClick={generateCatalogClassroom} disabled={busy}>
        <Sparkles size={16} /> {action === 'generate-classroom' ? 'Generating…' : 'Generate AI classroom'}
      </button>}
      {!classroom.source && (!classroom.roadmap || classroom.canReplan) && <button className="button primary" onClick={() => updateCourse('expand')} disabled={busy}>
        <Sparkles size={16} /> {action === 'expand' ? 'Updating roadmap…' : classroom.roadmap ? 'Improve remaining roadmap' : 'Expand roadmap'}
      </button>}
      {deleteButton}
    </div>}
    {isCustom && <dialog ref={deleteDialog} className="panel delete-course-dialog"
      aria-labelledby="delete-course-title" aria-describedby="delete-course-description"
      onCancel={(event) => { if (action === 'delete') event.preventDefault(); }}>
      <h2 id="delete-course-title">Delete {classroom.subject.title}?</h2>
      <p id="delete-course-description">{classroom.draft
        ? 'This permanently deletes the draft roadmap and lesson preview.'
        : 'This permanently deletes the course, its lessons, progress, quiz results, and reminders.'}</p>
      {deleteError && <p className="error" role="alert">{deleteError}</p>}
      <div className="actions">
        <button className="button secondary" disabled={busy} onClick={() => deleteDialog.current?.close()}>Cancel</button>
        <button className="button danger" disabled={busy} onClick={deleteCourse}>
          {action === 'delete' ? 'Deleting…' : classroom.draft ? 'Delete draft' : 'Delete course'}
        </button>
      </div>
    </dialog>}
    {state?.showFallback && classroom.source && !status && !action &&
      <p className="classroom-status" role="status">AI couldn’t generate the classroom. The example lessons are available below.</p>}
    {action === 'generate-classroom' && <p className="classroom-status" role="status">Building the topic roadmap…</p>}
    {action === 'expand' && <p className="classroom-status" role="status">Building the topic roadmap…</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {status && <p className="classroom-status" role="status">{status}</p>}
    {editing && <ClassroomForm subject={classroom.subject} settings={classroom} save={saveSettings} cancel={() => setEditing(false)} />}
    <div className={classroom.draft ? 'classroom-preview' : 'classroom-grid'}>
      <LessonRoadmap classroom={classroom} unlock={() => updateCourse('unlock')} busy={busy || editing}
        unlocking={action === 'unlock'} batchError={batchError} />
      {!classroom.draft && <div className="classroom-plan-column">
      {!classroom.archived && <section className="panel planner">
        <div className="section-heading"><div><h2>Current study session</h2><p><Clock3 size={15} /> {classroom.dailyMinutes} minutes per day</p></div><span className="heading-icon"><Sparkles size={22} /></span></div>
        {classroom.isComplete ? <div className="success" role="status"><CircleCheck size={20} /> You’ve completed this course.</div> :
          classroom.nextBatchReady ? <p>Unlock the next lesson to start a new study session.</p> : <>
          {classroom.plan ? <>
            <p className="plan-source" role="status">{classroom.plan.source === 'ai' ? 'AI-generated plan' : 'Built-in plan'}</p>
            <ol className="plan-list">{classroom.plan.steps.map((step, index) => <li key={index}><span>{step.minutes} min</span><div><p>{step.task}</p><Link className="text-link" to={classroom.nextLessonId ? `lessons/${step.lessonId}` : 'quiz'}>{classroom.nextLessonId ? 'Open lesson' : 'Open quiz'} <ChevronRight size={14} /></Link></div></li>)}</ol>
          </> : <p className="planner-description">Get a short study session based on your goal and progress.</p>}
          <button className="button primary" disabled={busy || editing} onClick={generate}><Sparkles size={17} /> {action === 'plan' ? 'Generating…' : classroom.plan ? 'Refresh study plan' : 'Generate study plan'}</button>
        </>}
      </section>}
      {!classroom.roadmap && <CourseFlowchart classroom={classroom} />}
      </div>}
    </div>
    {classroom.roadmap && <TopicFlowchart classroom={classroom} topics={classroom.roadmap} />}
    {!classroom.draft && <ClassroomReminder id={classroom.id} active={!classroom.archived && !classroom.isComplete} />}
  </>;
}

function LessonReferences({ path }: { path: string }) {
  const { data } = useData<LessonReference[]>(path);
  if (!data?.length) return null;
  return <section className="lesson-references" aria-labelledby="lesson-references-title">
    <h2 id="lesson-references-title">Study more on GeeksforGeeks</h2>
    <ul>{data.map(({ title, url }) => <li key={url}>
      <a className="text-link" href={url} target="_blank" rel="noreferrer">{title} <ExternalLink size={15} aria-hidden="true" /></a>
    </li>)}</ul>
  </section>;
}

function LessonPage() {
  const { id, lessonId } = useParams();
  const detail = useData<Detail>(`/classrooms/${id}`);
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [improving, setImproving] = useState(false);
  const [error, setError] = useState('');
  const root = `/classrooms/${id}`;
  const canPrepareNext = Boolean(detail.data?.roadmap && !detail.data.draft && !detail.data.archived &&
    detail.data.nextLessonId === lessonId && detail.data.lessons.at(-1)?.id === lessonId && detail.data.nextBatchSize);
  useEffect(() => {
    if (canPrepareNext) {
      void api<void>(`/classrooms/${id}/lessons/${lessonId}/prepare-next`, { method: 'POST' }).catch(() => undefined);
    }
  }, [canPrepareNext, id, lessonId]);
  if (!detail.data) return <><BackLink to={root}>Classroom</BackLink><Notice error={detail.error} retry={detail.retry} /></>;
  const classroom = detail.data;
  const lesson = classroom.lessons.find((item) => item.id === lessonId);
  const topic = classroom.roadmap?.find((item) => item.id === lessonId);
  if (!lesson && !topic) return <><BackLink to={root}>Classroom</BackLink><Notice error="Lesson not found." /></>;
  if (!lesson || lesson.locked) return <div className="reading-page">
    <BackLink to={root}>{classroom.subject.title} roadmap</BackLink>
    <h1>{lesson?.title ?? topic?.title}</h1><p className="notice">{lesson ? 'Finish the previous lessons to unlock this lesson.' : 'Finish the previous lessons, then unlock this lesson from the classroom.'}</p>
  </div>;
  const completed = classroom.completedIds.includes(lesson.id);
  const next = classroom.lessons[classroom.lessons.indexOf(lesson) + 1];
  const nextId = next && !next.locked ? next.id : classroom.nextLessonId;
  const unlockNext = classroom.nextBatchReady && nextId === classroom.nextLessonId;
  const nextPath = unlockNext ? root : nextId ? `${root}/lessons/${nextId}` : `${root}/quiz`;
  async function addToClassroom() {
    setBusy(true);
    setError('');
    try {
      detail.update(await api<Detail>(`${root}/add`, { method: 'POST' }));
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function complete() {
    setBusy(true);
    setError('');
    try {
      const progress = await api<Classroom>(`/classrooms/${id}/lessons/${lessonId}/completion`, { method: 'PUT' });
      detail.retry();
      navigate(progress.nextBatchReady ? root : progress.nextLessonId ? `${root}/lessons/${progress.nextLessonId}` : `${root}/quiz`);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function improve() {
    setImproving(true);
    setError('');
    try {
      detail.update(await api<Detail>(`/classrooms/${id}/lessons/${lessonId}/improve`, { method: 'POST' }));
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setImproving(false);
    }
  }
  return <div className="reading-page">
    <BackLink to={root}>{classroom.subject.title} roadmap</BackLink>
    <div className="page-heading"><h1>{lesson.title}</h1><p>Lesson {classroom.lessons.indexOf(lesson) + 1} of {classroom.totalLessons}{completed && ' · Completed'}</p></div>
    <article className="panel lesson">
      {classroom.draft && error && <p className="error" role="alert">{error}</p>}
      <LessonHighlights lesson={lesson} path={classroom.draft ? undefined : `${root}/lessons/${lesson.id}/highlights`}
        previewAction={classroom.draft && <button type="button" className="button primary" onClick={addToClassroom} disabled={busy}>
          <Plus size={16} aria-hidden="true" /> {busy ? 'Adding…' : 'Add to classroom'}
        </button>} />
      {!lesson.guide && !classroom.source && !classroom.archived && !classroom.draft &&
        <button className="button secondary lesson-improve" onClick={improve} disabled={busy || improving}>
          <Sparkles size={16} /> {improving ? 'Expanding the lesson…' : 'Generate a detailed lesson'}
        </button>}
      {improving && <p role="status">Writing explanations, examples, and practice…</p>}
      {classroom.source ? <a className="text-link" href={classroom.source.url} target="_blank" rel="noreferrer">{classroom.source.label} <ExternalLink size={15} /></a>
        : <p className="plan-source">AI-generated lesson</p>}
      {classroom.reference && <a className="text-link" href={classroom.reference.url} target="_blank" rel="noreferrer">
        {classroom.reference.label} <ExternalLink size={15} />
      </a>}
      {lesson.hasReferences && <LessonReferences path={`${root}/lessons/${lesson.id}/references`} />}
      {!classroom.draft && error && <p className="error" role="alert">{error}</p>}
      {classroom.draft ? <p className="notice">Add this course to your classroom to start tracking progress. <Link className="text-link" to={root}>Back to draft</Link></p> :
        classroom.archived ? <p className="notice">This classroom is archived. <Link className="text-link" to={root}>Go to classroom</Link></p> :
        <div className="actions">{completed ? <Link className="button primary" to={nextPath}>{unlockNext ? 'Unlock next lesson' : nextId ? 'Next lesson' : 'Go to quiz'} <ArrowRight size={16} /></Link> :
          <button className="button primary" onClick={complete} disabled={busy || improving}>{busy ? 'Saving…' : 'Mark complete and continue'} <ArrowRight size={16} /></button>}</div>}
    </article>
  </div>;
}

function QuizPage() {
  const { id } = useParams();
  const detail = useData<Detail>(`/classrooms/${id}`);
  const [answers, setAnswers] = useState<number[]>([-1, -1, -1]);
  const [result, setResult] = useState<QuizResult>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const root = `/classrooms/${id}`;
  if (!detail.data) return <><BackLink to={root}>Classroom</BackLink><Notice error={detail.error} retry={detail.retry} /></>;
  if (detail.data.archived || detail.data.quizLocked) return <div className="reading-page">
    <BackLink to={root}>{detail.data.subject.title} roadmap</BackLink>
    <h1>{detail.data.subject.title} quiz</h1>
    <p className="notice">{detail.data.archived ? 'Restore this classroom to take the quiz.' : 'Complete all lessons to unlock the final quiz.'}</p>
  </div>;
  async function prepareQuiz() {
    setBusy(true);
    setError('');
    try {
      detail.update(await api<Detail>(`/classrooms/${id}/final-quiz`, { method: 'POST' }));
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      setResult(await api<QuizResult>(`/classrooms/${id}/quiz-attempts`, { method: 'POST', body: { answers } }));
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return <div className="reading-page">
    <BackLink to={root}>{detail.data.subject.title} roadmap</BackLink>
    <div className="page-heading"><h1>{detail.data.subject.title} quiz</h1><p>Answer at least two questions correctly to pass.</p></div>
    {detail.data.reference && detail.data.subject.category === 'Exam preparation' &&
      <p className="plan-source">Original practice questions</p>}
    {detail.data.roadmap && !detail.data.quiz.length ? <section className="panel quiz-form">
      <p>Generate three questions from the lessons you completed.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="button primary" onClick={prepareQuiz} disabled={busy}>{busy ? 'Writing the quiz…' : 'Generate final quiz'}</button>
    </section> : <form onSubmit={submit} className="panel quiz-form">
      {result && <div className={`result ${result.passed ? 'success' : ''}`} role="status"><strong>{result.score}/3 correct · {result.passed ? 'Passed' : 'Keep practicing'}</strong></div>}
      {detail.data.quiz.map(({ lessonId, title, question }, index) => <fieldset key={index} disabled={busy || Boolean(result)}>
        <legend>{index + 1}. {question.text}</legend>
        {question.choices.map((choice, choiceIndex) => <label className="choice" key={choice}><input type="radio" name={`question-${index}`} required
          checked={answers[index] === choiceIndex} onChange={() => setAnswers((current) => current.map((answer, position) => position === index ? choiceIndex : answer))} />{choice}</label>)}
        {result && <p className="feedback"><strong>{result.feedback[index].correct ? 'Correct' : `Correct answer: ${result.feedback[index].correctChoice}`}</strong> · {result.feedback[index].explanation}</p>}
        {result && !result.feedback[index].correct && detail.data?.lessons.some((lesson) => lesson.id === lessonId && !lesson.locked) &&
          <Link className="text-link" to={`${root}/lessons/${lessonId}`}>Review {title} <ChevronRight size={15} /></Link>}
      </fieldset>)}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">{result ? <>
        <button className="button secondary" type="button" onClick={() => { setResult(undefined); setAnswers([-1, -1, -1]); }}>Try again</button>
        <Link className="button primary" to="/">View dashboard <ArrowRight size={16} /></Link>
      </> : <button className="button primary" disabled={busy}>{busy ? 'Grading…' : 'Submit quiz'} <ArrowRight size={16} /></button>}</div>
    </form>}
  </div>;
}

function App() {
  const { data, update: updateAuth, retry: retryAuth } = useAuth();
  const accountId = data?.account?.id;
  const { pathname } = useLocation();
  const home = pathname === '/';
  const journalRoute = pathname === '/journal' || pathname === '/journal/';
  const showJournal = (home || journalRoute) && Boolean(accountId);
  const [today, setToday] = useState(indiaDay);
  const [diary, setDiary] = useState<typeof import('./study-diary')>();
  const [diaryError, setDiaryError] = useState('');
  const dashboard = useStudyRead<Dashboard>(home && data?.account !== null ? '/dashboard' : null, today);
  const diaryToday = useStudyRead<DiaryToday>(home && accountId ? '/diary/today' : null, `${accountId}:${today}`, accountId);
  const tracking = useData<TrackingStatus>(home && accountId ? '/tracking/active' : null, 15_000, accountId);
  const wrongAccount = Boolean(accountId && dashboard.data && dashboard.data.accountId !== accountId);
  const recovered = useRef(false);

  useEffect(() => {
    const refresh = () => setToday(indiaDay());
    const midnight = Date.parse(`${today}T00:00:00+05:30`) + 86_400_000;
    const timer = window.setTimeout(refresh, Math.max(1, midnight - Date.now() + 10));
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [today]);

  useEffect(() => {
    if (!showJournal || diary || diaryError) return;
    let active = true;
    void import('./study-diary').then(
      (module) => { if (active) setDiary(module); },
      () => { if (active) setDiaryError('The journal could not load.'); },
    );
    return () => { active = false; };
  }, [showJournal, diary, diaryError]);

  useEffect(() => {
    if (!data?.account) return;
    if (dashboard.errorStatus === 401 || tracking.errorStatus === 401) {
      invalidateStudyReads();
      updateAuth({ ...data, account: null });
    } else if (wrongAccount && !recovered.current) {
      recovered.current = true;
      invalidateStudyReads();
      retryAuth();
    } else if (dashboard.data && !wrongAccount) {
      recovered.current = false;
    }
  }, [dashboard.data, dashboard.errorStatus, tracking.errorStatus, data, wrongAccount, retryAuth, updateAuth]);

  const StudyDiary = diary?.default;
  const journal = StudyDiary ? <StudyDiary today={today} standalone={journalRoute}
    initial={home ? diaryToday : undefined} tracking={home ? tracking : undefined} />
    : <Notice loading="Loading journal…" error={diaryError || undefined} retry={() => setDiaryError('')} />;
  const progress = dashboard.data?.accountId === accountId ? dashboard.data : undefined;
  return <><Shell><Routes key={accountId ?? 'guest'}>
    <Route path="/" element={<DashboardRoute dashboard={{ ...dashboard, data: progress,
      error: wrongAccount ? 'Your sign-in changed. Reload and try again.' : dashboard.error }} journal={journal} />} />
    <Route path="/journal" element={<JournalRoute journal={journal} />} />
    <Route path="/journal/timesheet/:day" element={<TimesheetRoute />} />
    <Route path="/courses" element={<CoursesPage />} />
    <Route path="/classrooms/:id" element={<ClassroomPage />} />
    <Route path="/classrooms/:id/lessons/:lessonId" element={<LessonPage />} />
    <Route path="/classrooms/:id/quiz" element={<QuizPage />} />
    <Route path="/signin" element={<SignInPage key="signin" />} />
    <Route path="/signup" element={<SignInPage key="signup" signup />} />
    <Route path="/forgot-password" element={<ForgotPasswordPage />} />
    <Route path="/reset-password" element={<ResetPasswordPage />} />
    <Route path="/account" element={<AccountPage />} />
    <Route path="/verify-email" element={<VerifyEmailPage />} />
    <Route path="*" element={<><h1>Page not found</h1><BackLink to="/">Dashboard</BackLink></>} />
  </Routes></Shell>{accountId && <AppTour key={accountId} accountId={accountId} />}</>;
}

preloadStudyRead('/auth/me', 'session');
if (window.location.pathname === '/') preloadStudyRead('/dashboard', indiaDay());
createRoot(document.getElementById('root')!).render(<StrictMode><BrowserRouter><AuthProvider><App /></AuthProvider></BrowserRouter></StrictMode>);
