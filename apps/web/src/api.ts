import { invalidateStudyReads } from './read-cache';

export const sessionChannel = 'studieberry:session';
export const journalSecurityChannel = 'studieberry:journal-security';

export interface Subject {
  id: string;
  title: string;
  category: string;
  description: string;
}
export interface Classroom {
  id: string;
  subject: Subject;
  catalogSubjectId: string | null;
  goal: string;
  dailyMinutes: number;
  archived: boolean;
  draft: boolean;
  completedIds: string[];
  totalLessons: number;
  bestScore: number | null;
  nextLessonId: string | null;
  nextBatchReady: boolean;
  isComplete: boolean;
}
interface LessonTitle {
  id: string;
  title: string;
}
export type Lesson = LessonTitle & ({ locked: true } | {
  locked: false; explanation: string; example: string; practice: string;
  hasReferences: boolean;
  guide?: {
    sections: { heading: string; explanation: string; points: { label: string; detail: string }[] }[];
    exampleSteps: string[];
    practiceSteps: string[];
    check: string;
  };
});
export interface LessonReference { title: string; url: string }
export interface CourseModule { title: string; outcome: string; lessonIds: string[] }
export interface CourseTopic { id: string; title: string; parentId: string | null }
export interface StudyPlan {
  source: 'ai' | 'built-in';
  steps: { lessonId: string; task: string; minutes: number }[];
}
export interface Detail extends Classroom {
  source: { label: string; url: string } | null;
  reference: { label: string; url: string } | null;
  aiAvailable: boolean;
  lessons: Lesson[];
  modules: CourseModule[] | null;
  roadmap: CourseTopic[] | null;
  starterRoadmap?: boolean;
  batchStart: number;
  nextBatchSize: number;
  canReplan: boolean;
  quizLocked: boolean;
  quiz: { lessonId: string; title: string; question: { text: string; choices: string[] } }[];
  plan: StudyPlan | null;
}
export interface QuizResult {
  score: number;
  passed: boolean;
  feedback: { correct: boolean; correctChoice: string; explanation: string }[];
}
export interface ActivityDay { date: string; lessons: number; quizzes: number }
export interface DashboardClassroom extends Classroom {
  lessonProgress: { date: string; completed: number; completedOnDay: number }[];
  quizMarks: { date: string; attempt: number; score: number }[];
}
export interface Dashboard { accountId: string; classrooms: DashboardClassroom[]; days: ActivityDay[]; quizPassMark: number }
export interface DiaryDayCount { day: string; count: number }
export type DiaryFormat = { insert: string; attributes?: { bold?: true; italic?: true; list?: 'bullet' | 'ordered' } }[];
export interface DiaryEntry {
  id: string;
  locked?: boolean;
  title?: string;
  note: string;
  format?: DiaryFormat;
  createdAt?: string;
  updatedAt?: string;
  reminderTime: string | null;
  reminderSent: boolean;
}
export interface DiaryToday { accountId: string; today: string; counts: DiaryDayCount[]; entries: DiaryEntry[] }

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function api<T>(path: string, options?: {
  method?: 'POST' | 'PUT' | 'DELETE'; body?: object; signal?: AbortSignal; accountId?: string;
}): Promise<T> {
  const headers = new Headers();
  if (options?.method) headers.set('Content-Type', 'application/json');
  if (options?.accountId) headers.set('X-StudieBerry-Account', options.accountId);
  const response = await fetch(`/api${path}`, {
    method: options?.method,
    headers,
    body: options?.method && options.method !== 'DELETE' ? JSON.stringify(options.body ?? {}) : undefined,
    signal: options?.signal,
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { message?: string } | null;
    throw new ApiError(body?.message ?? 'Something went wrong. Try again.', response.status);
  }
  if (options?.method) {
    if (/^\/auth\/(signup|signin|signout|reset-password)$/.test(path)) {
      invalidateStudyReads();
      if (typeof BroadcastChannel !== 'undefined') {
        const channel = new BroadcastChannel(sessionChannel);
        channel.postMessage(null);
        channel.close();
      }
    }
    if (path.startsWith('/classrooms') && !/\/(prepare-next|highlights|study-plan)$/.test(path)) {
      invalidateStudyReads((readPath) => readPath === '/dashboard');
    }
    const diaryDay = /^\/diary\/(\d{4}-\d{2}-\d{2})(?:\/|$)/.exec(path)?.[1];
    if (diaryDay && !(options.method === 'POST' && path.endsWith('/protected'))) {
      const month = diaryDay.slice(0, 7);
      invalidateStudyReads((readPath) => readPath === '/diary/today' || readPath === `/diary/${diaryDay}`
        || readPath === `/diary?month=${month}` || readPath === `/diary/entries?month=${month}`);
    }
    if ((path === '/auth/journal-pin' || (diaryDay && path.endsWith('/lock'))) && typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel(journalSecurityChannel);
      channel.postMessage(null);
      channel.close();
    }
  }
  return response.status === 204 ? undefined as T : response.json() as Promise<T>;
}
