import { expect, test, type Page } from '@playwright/test';

async function createLearner(page: Page, email: string) {
  const response = await page.request.post('/api/auth/signup', { data: { email, password: 'test-password-2026' } });
  expect(response.status()).toBe(201);
}

test('shows the dashboard banner while progress loads and lets the learner retry a stalled request', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.clock.install({ time: new Date('2026-12-29T12:00:00Z') });
  let releaseAuth!: () => void;
  const authGate = new Promise<void>((resolve) => { releaseAuth = resolve; });
  await page.route('**/api/auth/me', async (route) => {
    await authGate;
    await route.fulfill({ json: {
      account: { id: 'slow-dashboard', email: 'dashboard-delay@example.test', displayName: null, emailVerified: true },
      mailConfigured: false,
    } });
  });
  await page.route('**/api/tracking/active', (route) => route.fulfill({ json: {
    round: null, serverNow: Date.now(), pushAvailable: false, notificationScheduled: false,
  } }));
  await page.route('**/api/dashboard', (route) => route.fulfill({ json: {
    accountId: 'slow-dashboard', classrooms: [], quizPassMark: 2,
    days: Array.from({ length: 7 }, (_, day) => ({ date: `2026-12-${day + 23}`, lessons: 0, quizzes: 0 })),
  } }));
  let releaseFirstRequest!: () => void;
  const firstRequest = new Promise<void>((resolve) => { releaseFirstRequest = resolve; });
  await page.route('**/api/dashboard', async (route) => {
    await firstRequest;
    await route.abort().catch(() => undefined);
  }, { times: 1 });

  try {
    const dashboardRequest = page.waitForRequest('**/api/dashboard', { timeout: 3000 });
    const journalRequest = page.waitForRequest('**/api/diary/today', { timeout: 5000 });
    await page.goto('/');
    await dashboardRequest;
    const spinner = page.getByRole('status').filter({ hasText: /^Loading…$/ }).locator('.loading-spinner');
    await expect(spinner).toBeVisible();
    await expect(spinner).toHaveCSS('border-radius', '50%');
    await expect(spinner).toHaveCSS('animation-name', 'loading-spin');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    releaseAuth();
    await journalRequest;
    await expect(page.getByRole('heading', { name: 'Small bites, Big shine' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Explore courses', exact: true })).toBeVisible();
    const loader = page.getByRole('status').filter({ hasText: 'Loading classrooms and progress…' });
    await expect(loader.locator('.loading-spinner')).toBeVisible();
    await expect(loader.getByText('Loading classrooms and progress…')).toHaveCSS('clip-path', 'inset(50%)');
    await expect(loader.locator('.loading-spinner')).toHaveCSS('animation-name', 'none');

    await page.clock.fastForward(15_000);
    const alert = page.getByRole('alert').filter({ hasText: 'This request took too long.' });
    await expect(alert).toBeVisible();
    await alert.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('heading', { name: 'My classrooms' })).toBeVisible();
  } finally {
    releaseAuth();
    releaseFirstRequest();
  }
});

test('discards progress from the previous account when the dashboard opens during an account change', async ({ page }) => {
  const today = '2026-12-29';
  const accountId = 'current-account';
  await page.route('**/api/auth/me', (route) => route.fulfill({ json: {
    account: { id: accountId, email: 'current@example.test', displayName: null, emailVerified: true }, mailConfigured: false,
  } }));
  await page.route('**/api/diary/today', (route) => route.fulfill({ json: { accountId, today, counts: [], entries: [] } }));
  await page.route('**/api/tracking/active', (route) => route.fulfill({ json: {
    round: null, serverNow: Date.now(), pushAvailable: false, notificationScheduled: false,
  } }));
  const days = [{ date: today, lessons: 0, quizzes: 0 }];
  let reads = 0;
  await page.route('**/api/dashboard', (route) => {
    reads++;
    return route.fulfill({ json: reads === 1 ? {
      accountId: 'previous-account', quizPassMark: 2, days,
      classrooms: [{ id: 'private-class', subject: { id: 'python', title: 'Previous learner classroom' },
        completedIds: [], totalLessons: 3, bestScore: null, archived: false, lessonProgress: [], quizMarks: [] }],
    } : { accountId, classrooms: [], quizPassMark: 2, days } });
  });
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      if (document.querySelector('.classroom-card')?.textContent?.includes('Previous learner classroom')) {
        document.documentElement.dataset.previousClassroomShown = 'true';
      }
    });
    observer.observe(document, { childList: true, subtree: true });
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'No current classrooms' })).toBeVisible();
  await expect(page.locator('html')).not.toHaveAttribute('data-previous-classroom-shown', 'true');
  expect(reads).toBe(2);
});

test('prefills a custom subject from search and preserves the form when AI is unavailable', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 812 });
  await createLearner(page, 'custom-course@example.test');
  await page.goto('/courses');
  await expect(page.getByRole('banner').getByRole('link', { name: 'Account', exact: true })).toHaveAttribute('href', '/account');
  const searchToggle = page.getByRole('button', { name: 'Search courses', exact: true });
  const search = page.getByRole('searchbox', { name: 'Search courses' });
  await expect(search).toHaveCount(0);
  await searchToggle.click();
  await expect(search).toBeFocused();
  await search.fill('Digital photography');
  await expect(page.getByRole('heading', { name: 'No matching courses' })).toBeVisible();
  await search.press('Escape');
  await expect(search).toHaveCount(0);
  await expect(searchToggle).toBeFocused();
  await searchToggle.click();
  await expect(search).toHaveValue('Digital photography');
  await page.getByRole('button', { name: 'Add custom subject' }).click();
  const form = page.getByRole('form', { name: 'Add custom subject' });
  await expect(form.getByLabel('Subject name')).toHaveValue('Digital photography');
  await form.getByLabel('What do you want to learn?').fill('Learn to photograph moving subjects');
  const unit = form.getByRole('combobox', { name: 'Unit' });
  const studyTime = form.getByLabel('Study time', { exact: true });
  await expect(unit).toHaveText('Minutes');
  await unit.click();
  const units = form.getByRole('listbox', { name: 'Unit' });
  await expect(units.getByRole('option', { name: 'Minutes', selected: true })).toBeVisible();
  const menuBounds = (await units.boundingBox())!;
  const cancelBounds = (await form.getByRole('button', { name: 'Cancel' }).boundingBox())!;
  expect(cancelBounds.y).toBeGreaterThanOrEqual(menuBounds.y + menuBounds.height);
  await studyTime.click();
  await expect(unit).toHaveAttribute('aria-expanded', 'false');
  await studyTime.fill('27');
  await form.getByRole('button', { name: 'Generate course' }).click();
  await expect(form.getByRole('alert')).toContainText('Study generation is temporarily unavailable');
  await expect(studyTime).toHaveValue('27');
  await expect(unit).toHaveText('Minutes');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('shows the Highlight tour in a preview and enables Highlighter when the course is added from the lesson', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 812 });
  const created = await page.request.post('/api/classrooms', {
    data: { subjectId: 'python', goal: 'Learn Python variables', dailyMinutes: 15 },
  });
  expect(created.ok()).toBe(true);
  const { id } = await created.json();
  const coursePath = `/classrooms/${id}`;
  const detail = await (await page.request.get(`/api${coursePath}`)).json();
  let draft = true;
  // Use the draft and add-to-classroom responses with a fixture lesson so this test requires no live AI.
  await page.route(`**/api${coursePath}`, (route) => route.fulfill({ json: { ...detail, source: null, draft } }));
  await page.route(`**/api${coursePath}/add`, (route) => {
    expect(route.request().method()).toBe('POST');
    draft = false;
    return route.fulfill({ json: { ...detail, source: null, draft } });
  });
  const highlightRequests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.endsWith('/highlights')) highlightRequests.push(request.method());
  });

  await page.goto(`${coursePath}/lessons/python-1`);
  const highlight = page.getByRole('button', { name: 'Highlighter', exact: true });
  await expect(highlight).toBeVisible();
  await expect(highlight).toBeDisabled();
  const lockedControl = page.getByRole('group', { name: 'Highlighter' });
  const lockedHint = lockedControl.getByText('Add to classroom to use Highlighter');
  await expect(lockedHint).toBeHidden();
  await lockedControl.hover();
  await expect(lockedHint).toBeVisible();
  await expect(highlight).toHaveAccessibleDescription('Add to classroom to use Highlighter');

  const tourButton = page.getByRole('button', { name: 'Highlight tour', exact: true });
  const add = page.getByRole('button', { name: 'Add to classroom', exact: true });
  const [addBox, highlighterBox, tourBox] = await Promise.all([add.boundingBox(), highlight.boundingBox(), tourButton.boundingBox()]);
  const rowCenter = addBox!.y + addBox!.height / 2;
  expect(Math.abs(highlighterBox!.y + highlighterBox!.height / 2 - rowCenter)).toBeLessThan(1);
  expect(Math.abs(tourBox!.y + tourBox!.height / 2 - rowCenter)).toBeLessThan(1);
  await expect(highlight.locator('svg')).toBeVisible();
  await expect(highlight).toHaveCSS('white-space', 'nowrap');
  await expect(tourButton).toHaveCSS('border-top-width', '0px');
  await expect(tourButton).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  const tourHint = tourButton.getByText('Highlight tour', { exact: true });
  await expect(tourHint).toBeHidden();
  await tourButton.hover();
  await expect(tourHint).toBeVisible();
  await tourButton.click();
  const tour = page.getByRole('dialog', { name: 'Highlight tour' });
  await expect(tour.getByRole('heading', { name: 'Turn on Highlighter' })).toBeVisible();
  await tour.getByRole('button', { name: 'Next', exact: true }).click();
  await tour.getByRole('button', { name: 'Next', exact: true }).click();
  await tour.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(tour).toBeHidden();
  await expect(highlight).toBeDisabled();
  await expect(page.getByRole('heading', { name: 'Worked example' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(highlightRequests).toEqual([]);

  await add.click();
  await expect(highlight).toBeEnabled();
  await expect(page).toHaveURL(`${coursePath}/lessons/python-1`);
  await expect(add).toHaveCount(0);
  await highlight.click();
  const explanation = page.locator('[data-highlight-block="explanation"]');
  const selected = await explanation.evaluate((block) => {
    window.getSelection()?.selectAllChildren(block);
    return block.textContent ?? '';
  });
  await page.getByRole('button', { name: 'Save highlights' }).click();
  await expect(explanation.locator('mark')).toHaveText(selected);
  expect(highlightRequests).toEqual(['GET', 'POST']);
});

test('retries a failed highlights request without leaving the Highlight tour', async ({ page }) => {
  const classroom = await page.request.post('/api/classrooms', {
    data: { subjectId: 'python', goal: 'Review Python variables', dailyMinutes: 15 },
  });
  expect(classroom.ok()).toBe(true);
  const { id } = await classroom.json();
  const lessonPath = `/classrooms/${id}/lessons/python-1`;
  let highlightLoads = 0;
  await page.route(`**/api${lessonPath}/highlights`, (route) => {
    highlightLoads++;
    if (highlightLoads === 1) {
      return route.fulfill({ status: 503, json: { message: 'Highlights temporarily unavailable.' } });
    }
    return route.fulfill({ json: [] });
  });

  await page.goto(lessonPath);
  await expect(page.getByText('Couldn’t load highlights.')).toBeVisible();
  await page.getByRole('button', { name: 'Highlight tour', exact: true }).click();
  const tour = page.getByRole('dialog', { name: 'Highlight tour' });
  await tour.getByRole('button', { name: 'Next', exact: true }).click();
  await tour.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(tour.getByRole('heading', { name: 'Save your highlights' })).toBeVisible();

  const retry = tour.getByRole('button', { name: 'Retry', exact: true });
  await expect(retry).toBeVisible();
  await retry.click();
  const tryHighlighting = tour.getByRole('button', { name: 'Try highlighting', exact: true });
  await expect(tryHighlighting).toBeEnabled();
  expect(highlightLoads).toBe(2);
  await tryHighlighting.click();
  await expect(page.getByRole('button', { name: 'Highlighter', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('studies Python and sees persisted activity on the dashboard', async ({ page }) => {
  await createLearner(page, 'python@example.com');
  const dashboardReads: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (['/api/dashboard', '/api/diary/today'].includes(pathname)) dashboardReads.push(pathname);
  });
  const journalRead = page.waitForResponse('**/api/diary/today');
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Small bites, Big shine' })).toBeVisible();
  const quizResults = page.getByRole('region', { name: 'Quiz results' });
  await expect(quizResults).toHaveCount(0);
  await expect(page.getByText('Quizzes passed', { exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'Explore courses' }).click();
  await journalRead;
  await page.getByRole('link', { name: 'StudieBerry home' }).click();
  await expect(page.getByRole('heading', { name: 'No current classrooms' })).toBeVisible();
  expect(dashboardReads.filter((path) => path === '/api/dashboard')).toHaveLength(1);
  expect(dashboardReads.filter((path) => path === '/api/diary/today')).toHaveLength(1);
  await page.getByRole('link', { name: 'Explore courses' }).click();
  await expect(page.getByRole('heading', { name: 'Explore courses' })).toBeVisible();
  await expect(page.locator('.course-card')).toHaveCount(10);
  await expect(page.locator('.course-card').getByText('Example course', { exact: true })).toHaveCount(10);
  await expect(page.locator('.course-card').getByText('3 lessons', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Start Python' }).click();
  await page.getByLabel('What do you want to learn?').fill('Write a short automation script');
  await page.getByRole('button', { name: 'Create classroom' }).click();
  await expect(page.getByRole('region', { name: 'Complete study plan' })).toBeVisible();
  await page.getByRole('link', { name: 'StudieBerry home' }).click();
  const python = page.locator('.classroom-card').getByRole('link', { name: 'Python', exact: true });
  await expect(python).toBeVisible();
  expect(dashboardReads.filter((path) => path === '/api/dashboard')).toHaveLength(2);
  await python.click();
  const course = page.getByRole('region', { name: 'Complete study plan' });
  await expect(course.getByText(/Day 2/)).toContainText('Locked');
  const classroomUrl = page.url();
  await page.goto(classroomUrl + '/lessons/python-2');
  await expect(page.getByText('Finish the previous lessons to unlock this lesson.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Worked example' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Python roadmap' }).click();
  await page.getByRole('button', { name: 'Generate study plan' }).click();
  await expect(page.getByText('Built-in plan', { exact: true })).toBeVisible();
  await page.locator('.roadmap').getByRole('link', { name: /Variables and types/ }).click();
  await expect(page.getByRole('heading', { name: 'Worked example' })).toBeVisible();
  await page.getByRole('button', { name: 'Highlight tour', exact: true }).click();
  const highlightTour = page.getByRole('dialog', { name: 'Highlight tour' });
  await expect(highlightTour.getByRole('heading', { name: 'Turn on Highlighter' })).toBeVisible();
  await expect(highlightTour).toHaveAttribute('data-anchored', '');
  await highlightTour.getByRole('button', { name: 'Next' }).click();
  await expect(highlightTour.getByRole('heading', { name: 'Select lesson text' })).toBeFocused();
  await highlightTour.getByRole('button', { name: 'Next' }).click();
  await expect(highlightTour.getByRole('heading', { name: 'Save your highlights' })).toBeVisible();
  await highlightTour.getByRole('button', { name: 'Try highlighting' }).click();
  await expect(highlightTour).toHaveCount(0);
  await page.locator('[data-highlight-block="explanation"]').evaluate((block) => {
    const node = block.firstChild!;
    const range = document.createRange();
    range.setStart(node, 2);
    range.setEnd(node, 10);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.getByRole('button', { name: 'Save highlights', exact: true }).click();
  await expect(page.locator('mark.lesson-highlight')).toHaveText('variable');
  await page.getByRole('button', { name: 'Highlighter', exact: true }).click();
  await page.locator('[data-highlight-block="explanation"]').evaluate((block) => {
    const tail = block.lastChild as Text;
    const range = document.createRange();
    range.setStart(block, 0);
    range.setEnd(tail, tail.data.indexOf('.') + 1);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('lesson-highlight-draft')?.size)).toBe(1);
  const example = page.locator('[data-highlight-block="example"]');
  await example.scrollIntoViewIfNeeded();
  const word = await example.evaluate((block) => {
    const node = block.firstChild!;
    const range = document.createRange();
    range.setStart(node, 1);
    range.setEnd(node, 2);
    const rect = range.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  await page.mouse.dblclick(word.x, word.y);
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('lesson-highlight-draft')?.size)).toBe(2);
  await page.getByRole('button', { name: 'Save highlights', exact: true }).click();
  const highlightedSentence = 'A variable is a name bound to a value.';
  await expect(page.locator('mark.lesson-highlight')).toHaveText([highlightedSentence, 'minutes']);
  await page.reload();
  await expect(page.locator('mark.lesson-highlight')).toHaveText([highlightedSentence, 'minutes']);
  await page.getByRole('button', { name: 'Mark complete and continue' }).click();
  await expect(page.getByRole('heading', { name: 'Conditions and loops' })).toBeVisible();
  await page.getByRole('link', { name: 'Python roadmap' }).click();
  await page.getByRole('link', { name: 'Take quiz' }).click();
  await page.getByRole('radio', { name: '"123"', exact: true }).check();
  await page.getByRole('radio', { name: '1, 2, 3', exact: true }).check();
  await page.getByRole('radio', { name: 'result = 0', exact: true }).check();
  await page.getByRole('button', { name: 'Submit quiz' }).click();
  await expect(page.getByText('1/3 correct · Keep practicing')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Review Variables and types' })).toHaveAttribute('href', /\/lessons\/python-1$/);
  await expect(page.getByRole('link', { name: 'Review Conditions and loops' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByRole('radio', { name: '15', exact: true }).check();
  await page.getByRole('radio', { name: '1, 2, 3', exact: true }).check();
  await page.getByRole('radio', { name: 'return result', exact: true }).check();
  await page.getByRole('button', { name: 'Submit quiz' }).click();
  await expect(page.getByText('3/3 correct · Passed')).toBeVisible();
  await page.getByRole('link', { name: 'View dashboard' }).click();
  await page.reload();
  await expect(page.getByText('1 of 3 lessons · Quiz 3/3')).toBeVisible();
  await page.getByText('View activity counts').click();
  const latest = page.getByRole('table', { name: 'Weekly activity' }).locator('tbody tr').last();
  await expect(latest.getByRole('cell')).toHaveText(['1', 'Python 1']);
  await expect(page.getByRole('heading', { name: 'Classrooms by status' })).toHaveCount(0);
  await quizResults.getByText('Python', { exact: true }).click();
  const marks = quizResults.getByRole('table', { name: 'Python quiz marks' }).locator('tbody tr');
  await expect(marks).toHaveCount(2);
  await expect(marks.first().getByRole('cell').last()).toHaveText('Below pass');
  await expect(marks.last().getByRole('cell')).toHaveText([/\S/, '3/3', 'Passed']);

  await page.getByRole('link', { name: 'Explore courses' }).click();
  await page.getByRole('button', { name: 'Start Java', exact: true }).click();
  await page.getByLabel('What do you want to learn?').fill('Learn Java classes');
  await page.getByRole('button', { name: 'Create classroom' }).click();
  await expect(page).toHaveURL(/\/classrooms\/[^/]+$/);
  await expect(page.getByRole('heading', { name: 'Java', exact: true })).toBeVisible();
  const javaPath = new URL(page.url()).pathname;
  const completion = await page.request.put(`/api${javaPath}/lessons/java-1/completion`, { data: {} });
  await expect(completion).toBeOK();
  await page.getByRole('link', { name: 'Courses', exact: true }).click();
  const courseNames = page.locator('.course-card h2');
  await expect(courseNames.nth(0)).toHaveText('Java');
  await expect(courseNames.nth(1)).toHaveText('Python');
  await page.goto('/');
  await expect(page.locator('.stat').filter({ hasText: 'Subjects enrolled' }).locator('strong')).toHaveText('2');
  await expect(quizResults.getByText('Python', { exact: true })).toBeVisible();
  await expect(quizResults.getByText('Java', { exact: true })).toHaveCount(0);
  const activity = page.getByRole('region', { name: 'Weekly activity' });
  await expect(activity.locator('.activity-segment')).toHaveCount(2);
  await activity.getByText('View activity counts').click();
  await expect(latest.getByRole('cell').first()).toHaveText('2');
  await expect(latest.getByRole('cell').last()).toContainText('Java 1');
  await expect(latest.getByRole('cell').last()).toContainText('Python 1');
  await page.setViewportSize({ width: 320, height: 844 });
  await expect(page.locator('.stat-quizzes').getByText('Quizzes passed')).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('keeps the mobile tabs and account accessible with a collapsed desktop sidebar', async ({ page }) => {
  await createLearner(page, 'sidebar-toggle@example.com');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const navigation = page.locator('#main-navigation');
  const content = page.getByRole('main');
  const close = page.getByRole('button', { name: 'Close sidebar', exact: true });
  const open = page.getByRole('button', { name: 'Open sidebar', exact: true });
  await expect(close).toHaveAttribute('aria-expanded', 'true');
  await expect(navigation).toBeVisible();
  const expandedWidth = await content.evaluate((element) => element.getBoundingClientRect().width);

  await close.focus();
  await close.press('Enter');
  await expect(open).toBeFocused();
  await expect(open).toHaveAttribute('aria-expanded', 'false');
  await expect(navigation).toBeHidden();
  await expect.poll(() => content.evaluate((element) => element.getBoundingClientRect().width)).toBeGreaterThan(expandedWidth);

  await page.getByRole('link', { name: 'Explore courses' }).click();
  await expect(page.getByRole('heading', { name: 'Explore courses' })).toBeVisible();
  await expect(navigation).toBeHidden();
  await page.reload();
  await expect(open).toBeVisible();
  await expect.poll(() => content.evaluate((element) => element.getBoundingClientRect().width)).toBe(1440);

  await page.setViewportSize({ width: 320, height: 800 });
  await expect(close).toHaveCount(0);
  await expect(open).toHaveCount(0);
  await expect(navigation).toBeVisible();
  for (const name of ['Dashboard', 'Courses', 'Journal']) {
    const tab = navigation.getByRole('link', { name, exact: true });
    const icon = tab.locator('svg');
    await expect(icon).toBeVisible();
    const iconBox = (await icon.boundingBox())!;
    const labelBox = (await tab.locator(':scope > span').boundingBox())!;
    expect(iconBox.x + iconBox.width).toBeLessThan(labelBox.x);
    expect(Math.abs(iconBox.y + iconBox.height / 2 - (labelBox.y + labelBox.height / 2))).toBeLessThan(1);
  }
  await expect(navigation.getByRole('link', { name: 'sidebar-toggle', exact: true })).toHaveCount(0);
  const mobileAccount = page.getByRole('banner').getByRole('link', { name: 'Account', exact: true });
  await mobileAccount.click();
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible();
  await expect(mobileAccount).toHaveAttribute('aria-current', 'page');
  await navigation.getByRole('link', { name: 'Courses', exact: true }).click();
  await expect(navigation.getByRole('link', { name: 'Courses', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(navigation).toBeHidden();
  await expect(mobileAccount).toHaveCount(0);
  await open.click();
  await expect(navigation.getByRole('link', { name: 'sidebar-toggle', exact: true })).toBeVisible();
  await expect(navigation.getByRole('link', { name: 'Study Journal', exact: true })).toBeVisible();
  await expect.poll(() => content.evaluate((element) => element.getBoundingClientRect().width)).toBe(expandedWidth);
});

test('finds a course and updates, archives, and restores a classroom on mobile', async ({ page }) => {
  await createLearner(page, 'classroom@example.com');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/courses');
  await page.getByRole('button', { name: 'Programming' }).click();
  await page.getByRole('button', { name: 'Search courses', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search courses' }).fill('TNPSC');
  await expect(page.getByText('No matching courses')).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.locator('.course-card')).toHaveCount(10);
  await page.getByRole('searchbox', { name: 'Search courses' }).fill('python');
  await expect(page.locator('.course-card')).toHaveCount(1);

  await page.getByRole('button', { name: 'Start Python' }).click();
  await page.getByLabel('What do you want to learn?').fill('Learn simple automation');
  await page.getByRole('button', { name: 'Create classroom' }).click();
  await page.getByRole('button', { name: 'Generate study plan' }).click();
  await expect(page.getByText('Built-in plan', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Edit settings' }).click();
  await expect(page.getByLabel('What do you want to learn?')).toHaveValue('Learn simple automation');
  await page.getByLabel('What do you want to learn?').fill('Practice Python loops');
  const studyTime = page.getByLabel('Study time', { exact: true });
  const unit = page.getByRole('combobox', { name: 'Unit' });
  await expect(studyTime).toHaveValue('30');
  await unit.press('Enter');
  await unit.press('ArrowDown');
  await unit.press('Escape');
  await expect(unit).toHaveText('Minutes');
  await expect(unit).toHaveAttribute('aria-expanded', 'false');
  await expect(unit).toBeFocused();
  await unit.press('ArrowDown');
  await unit.press('End');
  await unit.press('Enter');
  await expect(unit).toHaveText('Hours');
  await expect(studyTime).toHaveValue('0.5');
  await studyTime.fill('1.001');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByRole('alert')).toContainText('Choose a study time from 1 minute to 24 hours in whole minutes.');
  await studyTime.fill('1.5');
  await unit.click();
  await page.getByRole('option', { name: 'Minutes' }).click();
  await expect(studyTime).toHaveValue('90');
  await unit.click();
  await page.getByRole('option', { name: 'Hours' }).click();
  await expect(studyTime).toHaveValue('1.5');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Classroom settings saved.')).toBeVisible();
  await expect(page.getByText('90 minutes per day')).toBeVisible();
  await expect(page.getByText('Built-in plan', { exact: true })).toHaveCount(0);
  await page.locator('.roadmap').getByRole('link', { name: /Variables and types/ }).click();
  await page.getByRole('button', { name: 'Mark complete and continue' }).click();
  await expect(page.getByRole('heading', { name: 'Conditions and loops' })).toBeVisible();
  await page.getByRole('link', { name: 'Python roadmap' }).click();
  await page.getByRole('button', { name: 'Generate study plan' }).click();
  await expect(page.getByRole('link', { name: 'Open lesson' }).first()).toHaveAttribute('href', /\/lessons\/python-2$/);

  await page.getByRole('button', { name: 'Archive classroom' }).click();
  await expect(page.getByRole('heading', { name: 'Classroom archived' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('link', { name: 'Dashboard', exact: true }).last().click();
  await expect(page.getByText('No current classrooms')).toBeVisible();
  await page.getByRole('button', { name: 'Archived', exact: true }).click();
  await page.getByRole('link', { name: 'Python', exact: true }).click();
  await page.getByRole('button', { name: 'Restore classroom' }).click();
  await expect(page.getByText('Classroom restored.')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Practice Python loops')).toBeVisible();
  await expect(page.getByText('90 minutes per day')).toBeVisible();
  await expect(page.getByText('1 of 3 lessons complete')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open lesson' }).first()).toHaveAttribute('href', /\/lessons\/python-2$/);
});

test('opens an exam lesson on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/courses');
  await page.getByRole('button', { name: 'Exam preparation' }).click();
  await expect(page.locator('.course-card')).toHaveCount(3);
  await page.getByRole('button', { name: 'Start TNPSC Group IV', exact: true }).click();
  await page.getByLabel('What do you want to learn?').fill('Review General Studies basics');
  await page.getByLabel('Study time', { exact: true }).fill('27');
  await page.getByRole('button', { name: 'Create classroom' }).click();
  await page.locator('.roadmap').getByRole('link', { name: /General Studies orientation/ }).click();
  await expect(page.getByRole('link', { name: 'TNPSC official syllabus index' }))
    .toHaveAttribute('href', 'https://www.tnpsc.gov.in/English/syllabus.html');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('pages through saved notebook notes and keeps editing and reminders available', async ({ page }) => {
  await createLearner(page, 'diary@example.com');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const diary = page.getByRole('region', { name: 'Study Journal' });
  const savedNote = diary.getByRole('article', { name: 'Saved note' });
  const previousPage = diary.getByRole('button', { name: 'Previous page' });
  const nextPage = diary.getByRole('button', { name: 'Next page' });
  const current = diary.locator('button[aria-current="date"]');
  const selected = diary.locator('.diary-day[aria-pressed="true"]');
  const month = diary.locator('#diary-month-heading');
  const originalMonth = await month.textContent();
  const first = 'Today I completed the first chapter in Java.\nNext, I will practise loops.';
  const notebookEditor = diary.getByRole('textbox', { name: 'Add a note' });
  await expect(notebookEditor).toHaveCount(0);
  await diary.getByRole('button', { name: 'Add note' }).click();
  await expect(page).toHaveURL(/\/journal\?day=\d{4}-\d{2}-\d{2}$/);
  await expect(notebookEditor).toBeVisible();
  await expect(notebookEditor).toBeFocused();
  const editorSheet = await notebookEditor.evaluate((element) => ({
    lines: element.scrollHeight / parseFloat(getComputedStyle(element).lineHeight),
    scrollable: element.scrollHeight > element.clientHeight,
  }));
  expect(editorSheet.lines).toBeGreaterThanOrEqual(30);
  expect(editorSheet.scrollable).toBe(true);
  await notebookEditor.fill(first);
  await diary.getByRole('button', { name: 'Save entry' }).click();
  await expect(savedNote).toHaveText(first);
  await page.goto('/');
  await expect(current).toHaveAttribute('data-level', '1');
  await expect(savedNote).toHaveText(first);
  const timeLabel = diary.locator('.diary-date-heading p');
  const timeOnly = /^\d{1,2}:\d{2}\s[ap]m$/i;
  await expect(timeLabel).toHaveText(timeOnly);
  await expect(timeLabel.locator('time')).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T.*Z$/);
  await expect(diary.locator('.diary-date-heading').getByRole('status')).toHaveText('Page 1 of 1');
  const paper = diary.getByRole('region', { name: 'Notebook paper' });
  await paper.press('End');
  await expect.poll(() => paper.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await paper.press('Home');
  await expect(diary.getByRole('group', { name: 'Notebook pages' }).getByRole('button')).toHaveCount(0);
  const entryActions = diary.locator('.diary-entry-actions');
  await expect(entryActions.getByRole('button')).toHaveText(['Add note', 'Edit note', 'Set reminder']);
  await page.setViewportSize({ width: 320, height: 844 });
  expect((await paper.boundingBox())!.width).toBeGreaterThanOrEqual(272);
  const actionPositions = await entryActions.getByRole('button').evaluateAll((buttons) =>
    buttons.map((button) => button.getBoundingClientRect().top));
  expect(new Set(actionPositions).size).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.setViewportSize({ width: 390, height: 844 });
  await entryActions.getByRole('button', { name: 'Add note' }).click();
  await expect(page).toHaveURL(/\/journal\?day=/);
  await diary.getByRole('textbox', { name: 'Add a note' }).fill('I also reviewed variables.');
  await diary.getByRole('button', { name: 'Save entry' }).click();
  await expect(savedNote).toHaveText('I also reviewed variables.');
  await page.goto('/');
  await nextPage.click();
  await expect(current).toHaveAccessibleName(/2 notes$/);
  await expect(current).toHaveAttribute('data-level', '2');
  await expect(timeLabel).toHaveText(timeOnly);
  await expect(diary.locator('.diary-date-heading')).not.toContainText('2 notes');
  await expect(diary.getByText('Page 2 of 2', { exact: true })).toBeVisible();
  await expect(savedNote).toHaveText('I also reviewed variables.');
  await expect(nextPage).toHaveCount(0);
  await expect(diary.getByRole('button', { name: 'Set reminder' })).toBeVisible();
  await paper.press('End');
  await expect.poll(() => paper.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await previousPage.click();
  await expect(diary.getByText('Page 1 of 2', { exact: true })).toBeVisible();
  await expect(savedNote).toHaveText(first);
  expect(await paper.evaluate((element) => element.scrollTop)).toBe(0);
  await expect(previousPage).toHaveCount(0);
  await expect(nextPage).toBeFocused();
  await nextPage.press('Enter');
  await expect(savedNote).toHaveText('I also reviewed variables.');
  await expect(previousPage).toBeFocused();

  const touch = await page.context().newCDPSession(page);
  async function swipe(x: number, y: number) {
    await paper.scrollIntoViewIfNeeded();
    const bounds = (await paper.boundingBox())!;
    const centre = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [centre] });
    for (const fraction of [0.25, 0.5, 0.75, 1]) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove',
        touchPoints: [{ x: centre.x + x * fraction, y: centre.y + y * fraction }] });
    }
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  try {
    await swipe(-100, 0);
    await expect(savedNote).toHaveText('I also reviewed variables.');
    await swipe(0, -130);
    await expect.poll(() => paper.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await expect(savedNote).toHaveText('I also reviewed variables.');
    await swipe(100, 0);
    await expect(savedNote).toHaveText(first);
    expect(await paper.evaluate((element) => element.scrollTop)).toBe(0);
    await swipe(-100, 0);
    await expect(savedNote).toHaveText('I also reviewed variables.');
  } finally {
    await touch.detach();
  }

  await current.focus();
  await current.press('ArrowLeft');
  const yesterday = await diary.locator('#diary-day-heading time').getAttribute('datetime');
  await diary.getByRole('button', { name: 'Add note' }).click();
  await expect(page).toHaveURL(new RegExp(`/journal\\?day=${yesterday}$`));
  await diary.getByRole('textbox', { name: 'Add a note' }).fill('Reviewed Java yesterday.');
  await diary.getByRole('button', { name: 'Save entry' }).click();
  await expect(savedNote).toHaveText('Reviewed Java yesterday.');
  await expect(diary.getByRole('button', { name: 'Set reminder' })).toHaveCount(0);
  await page.goto('/');
  await current.press('ArrowRight');
  await expect(selected).toBeFocused();
  await expect(savedNote).toHaveCount(0);
  await diary.getByRole('button', { name: 'Add note' }).click();
  await diary.getByRole('textbox', { name: 'Add a note' }).fill('Review the Java chapter tomorrow.');
  await diary.getByRole('button', { name: 'Save entry' }).click();
  await expect(savedNote).toHaveText('Review the Java chapter tomorrow.');
  await page.goto('/');
  await current.press('ArrowRight');
  const journalDate = await diary.locator('#diary-day-heading').innerText();
  const reminderButton = diary.getByRole('button', { name: 'Set reminder' });
  const reminderDialog = page.getByRole('dialog', { name: 'Set reminder' });
  await reminderButton.click();
  await expect(reminderDialog).toBeVisible();
  await expect(reminderDialog.locator('time')).toHaveText(journalDate);
  await expect(reminderDialog.getByText('Email delivery is unavailable until SMTP is configured.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(reminderDialog).toHaveCount(0);
  await expect(reminderButton).toBeFocused();
  await expect(savedNote).toHaveText('Review the Java chapter tomorrow.');

  await diary.getByRole('button', { name: 'Today', exact: true }).click();
  await expect(savedNote).toHaveText(first);
  await nextPage.click();
  await diary.getByRole('button', { name: 'Edit note' }).click();
  await expect(page).toHaveURL(/\/journal\?day=/);
  const edit = diary.getByRole('textbox', { name: 'Edit note' });
  await expect(edit).toBeFocused();
  await expect(edit).toHaveText('I also reviewed variables.');
  await edit.fill('I reviewed variables and ran the example.');
  await diary.getByRole('button', { name: 'Save entry' }).click();
  await expect(diary.getByText('Note updated.')).toBeVisible();

  await page.reload();
  await expect(current).toHaveAttribute('data-level', '2');
  await expect(savedNote).toHaveText(first);
  await nextPage.click();
  await expect(savedNote).toHaveText('I reviewed variables and ran the example.');
  await diary.getByRole('button', { name: 'Previous month' }).click();
  await expect(month).not.toHaveText(originalMonth ?? '');
  await diary.getByRole('button', { name: 'Next month' }).click();
  await expect(month).toHaveText(originalMonth ?? '');
  await expect(current).toHaveAccessibleName(/2 notes$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('unlocks journal reminders after verifying email in another tab', async ({ page, context }) => {
  await createLearner(page, 'verify-journal@example.test');
  let emailVerified = false;
  await page.route('**/api/auth/me', async (route) => {
    const response = await route.fetch();
    const status = await response.json();
    await route.fulfill({ response, json: {
      ...status, mailConfigured: true, account: { ...status.account, emailVerified },
    } });
  });
  await page.goto('/journal');
  const diary = page.getByRole('region', { name: 'Study Journal' });
  await diary.locator('button[aria-current="date"]').press('ArrowRight');
  await diary.getByRole('textbox', { name: 'Add a note' }).fill('Review my Java exercises.');
  await diary.getByRole('button', { name: 'Save entry' }).click();
  const journalDate = await diary.locator('#diary-day-heading').innerText();
  await diary.getByRole('button', { name: 'Set reminder' }).click();
  const reminderDialog = page.getByRole('dialog', { name: 'Set reminder' });
  const verifyPrompt = reminderDialog.getByRole('link', { name: 'Verify your email to set a reminder' });
  await expect(verifyPrompt).toBeVisible();

  const verification = await context.newPage();
  await verification.route('**/api/auth/verify-email', async (route) => {
    emailVerified = true;
    await route.fulfill({ json: { verified: true } });
  });
  await verification.goto('/verify-email#test-token');
  await verification.getByRole('button', { name: 'Confirm email' }).click();
  await expect(verification.getByText('Your email is verified.')).toBeVisible();

  await expect(verifyPrompt).toHaveCount(0);
  await expect(reminderDialog.locator('time')).toHaveText(journalDate);
  const hours = reminderDialog.getByRole('listbox', { name: 'Hour' });
  await expect(hours.getByRole('option', { selected: true })).toHaveText('6');
  await hours.press('ArrowDown');
  await expect(hours.getByRole('option', { selected: true })).toHaveText('7');
  await expect(reminderDialog.getByRole('button', { name: 'Save reminder' })).toBeEnabled();
  await reminderDialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(reminderDialog).toHaveCount(0);
  const reminderTip = diary.getByText('Use Set reminder to get this note by email at a time you choose.');
  await expect(reminderTip).toBeVisible();
  await diary.getByRole('button', { name: 'Dismiss tip' }).click();
  await expect(reminderTip).toHaveCount(0);
  await expect(diary.getByRole('article', { name: 'Saved note' })).toHaveText('Review my Java exercises.');
});

test('sets another reminder for the same journal note after delivery', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.clock.setFixedTime(new Date('2026-12-27T13:30:00Z')); // 7:00 PM in India.
  await page.route('**/api/auth/me', (route) => route.fulfill({ json: {
    account: { id: 'repeat-account', email: 'repeat-reminder@example.test', displayName: null, emailVerified: true },
    mailConfigured: true,
  } }));
  const entry = { id: 'repeat-note', note: 'Review my Java exercises.', reminderTime: '18:40', reminderSent: true };
  await page.route('**/api/diary/2026-12-27', (route) => route.fulfill({ json: [entry] }));
  await page.route('**/api/diary/2026-12-27/repeat-note/reminder', (route) => {
    expect(route.request().postDataJSON()).toEqual({ time: '19:30' });
    return route.fulfill({ json: [{ ...entry, reminderTime: '19:30', reminderSent: false }] });
  });

  await page.goto('/journal');
  await expect(page.getByText('Email reminder sent')).toBeVisible();
  await page.getByRole('button', { name: 'Set another reminder' }).click();
  const dialog = page.getByRole('dialog', { name: 'Set another reminder' });
  await expect(dialog.getByRole('button', { name: 'Remove reminder' })).toHaveCount(0);
  const hours = dialog.getByRole('listbox', { name: 'Hour' });
  const minutes = dialog.getByRole('listbox', { name: 'Minute' });
  await expect(dialog.locator('input')).toHaveCount(0);
  await expect(hours.getByRole('option', { selected: true })).toHaveText('7');
  await expect(minutes.getByRole('option', { selected: true })).toHaveText('01');
  await expect(dialog.getByRole('button', { name: 'PM', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await hours.getByRole('option', { name: '8', exact: true }).click();
  await expect(hours.getByRole('option', { selected: true })).toHaveText('8');
  await hours.press('ArrowUp');
  await minutes.hover();
  await page.mouse.wheel(0, 44);
  await expect(minutes.getByRole('option', { selected: true })).toHaveText('02');
  await minutes.press('Home');
  for (let step = 0; step < 6; step++) await minutes.press('PageDown');
  await expect(minutes.getByRole('option', { selected: true })).toHaveText('30');
  expect(await dialog.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(320);
  await dialog.getByRole('button', { name: 'Save reminder' }).click();
  await expect(page.getByText('Email reminder at 19:30 India time')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit reminder' })).toBeVisible();
});

test('shows tracked sessions and pages through the BerryTrack recall notebook', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  const startAt = Date.parse('2026-12-28T00:00:00+05:30');
  const endAt = startAt + 24 * 60 * 60_000;
  const serverNow = endAt - 60_000;
  const hour = 60 * 60_000;
  const reading = { id: 'reading', day: '2026-12-28', activity: 'Reading', intervalMinutes: 60,
    startedAt: startAt + 9 * hour, dueAt: startAt + 10 * hour, finishedAt: startAt + 10 * hour,
    recallNote: 'Remember the first chapter.', recallFormat: [{ insert: 'Remember the first chapter.', attributes: { bold: true } }, { insert: '\n' }] };
  const midnight = { ...reading, id: 'midnight', activity: 'Planning', startedAt: startAt,
    dueAt: startAt + hour, finishedAt: startAt + 60_000, recallNote: null, recallFormat: undefined };
  const lunch = { ...reading, id: 'lunch', activity: 'Lunch', startedAt: startAt + 12 * hour,
    dueAt: startAt + 13 * hour, finishedAt: startAt + 13 * hour, recallNote: '  ', recallFormat: undefined };
  const practice = { ...reading, id: 'practice', activity: 'Practice', startedAt: startAt + 15 * hour,
    dueAt: startAt + 16 * hour, finishedAt: startAt + 15 * hour + 6_000,
    recallNote: 'Try the exercise again tomorrow.', recallFormat: undefined };
  await page.route('**/api/auth/me', (route) => route.fulfill({ json: {
    account: { id: 'timesheet-account', email: 'timesheet@example.test', displayName: null, emailVerified: true }, mailConfigured: true,
  } }));
  await page.route('**/api/tracking/days/2026-12-28', (route) => route.fulfill({ json: {
    rounds: [midnight, reading, lunch, practice], startAt, endAt, serverNow,
  } }));
  await page.route('**/api/tracking/days/2026-12-29', (route) => route.fulfill({ json: {
    rounds: [], startAt: endAt, endAt: endAt + 24 * hour, serverNow,
  } }));

  await page.goto('/journal?day=2026-12-28');
  await page.getByRole('link', { name: 'BerryTrack' }).click();
  await expect(page).toHaveURL(/\/journal\/timesheet\/2026-12-28$/);
  await expect(page.getByRole('heading', { name: 'BerryTrack' })).toBeVisible();
  const sessions = page.getByRole('list', { name: 'Tracked sessions' }).getByRole('listitem');
  await expect(sessions).toHaveText(['12:00 AMPlanning1 min', '9:00 AMReading1 h 0 min', '12:00 PMLunch1 h 0 min', '3:00 PMPractice6 sec']);
  const notebook = page.getByRole('region', { name: 'Recall notes' });
  const previousPage = notebook.getByRole('button', { name: 'Previous page' });
  const nextPage = notebook.getByRole('button', { name: 'Next page' });
  await expect(notebook.getByRole('article', { name: 'Recall notes for Reading' }).locator('strong')).toHaveText('Remember the first chapter.');
  await expect(notebook.getByText('10:00 AM')).toBeVisible();
  await expect(notebook.getByRole('status')).toHaveText('Page 1 of 2');
  await expect(previousPage).toBeDisabled();
  await nextPage.click();
  await expect(notebook.getByRole('article')).toHaveCount(1);
  await expect(notebook.getByRole('article', { name: 'Recall notes for Practice' })).toHaveText('Try the exercise again tomorrow.');
  await expect(notebook.getByText('3:00 PM')).toBeVisible();
  await expect(notebook.getByRole('status')).toHaveText('Page 2 of 2');
  await expect(nextPage).toBeDisabled();
  await previousPage.press('Enter');
  await expect(notebook.getByRole('status')).toHaveText('Page 1 of 2');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.goto('/journal/timesheet/2026-12-29');
  await expect(page.getByText('No sessions tracked on this date.')).toBeVisible();
  await expect(sessions).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Recall notes' })).toHaveCount(0);

  const active = { ...reading, finishedAt: null, recallNote: null, recallFormat: undefined };
  await page.route('**/api/tracking/active', (route) => route.fulfill({ json: {
    round: active, serverNow, pushAvailable: false, notificationScheduled: false,
  } }));
  await page.route('**/api/tracking/rounds/reading/finish', (route) => {
    expect(route.request().postDataJSON()).toMatchObject({
      note: 'New recall', format: [{ insert: 'New recall', attributes: { bold: true } }, { insert: '\n' }],
    });
    return route.fulfill({ json: { round: null, serverNow, pushAvailable: false, notificationScheduled: false } });
  });
  await page.goto('/journal');
  const dialog = page.getByRole('dialog', { name: 'Time to recall' });
  const editor = dialog.getByRole('textbox', { name: 'Recall notes (optional)' });
  await editor.click();
  await dialog.getByRole('button', { name: 'Bold', exact: true }).click();
  await editor.pressSequentially('New recall');
  await expect(editor.locator('strong')).toHaveText('New recall');
  await dialog.getByRole('button', { name: 'Finish session' }).click();
  await expect(page.getByText('Tracking saved to BerryTrack.')).toBeVisible();
});

test('prompts twice for an unanswered recall and keeps the draft', async ({ page }) => {
  const dueAt = Date.parse('2026-12-28T13:30:00Z');
  const fiveMinutes = 5 * 60_000;
  const round = { id: 'reading', day: '2026-12-28', activity: 'Reading', intervalMinutes: 5,
    startedAt: dueAt - fiveMinutes, dueAt, finishedAt: null, recallNote: null };
  let activeRequests = 0;
  await page.clock.install({ time: dueAt });
  await page.route('**/api/auth/me', (route) => route.fulfill({ json: {
    account: { id: 'recall-account', email: 'recall@example.test', displayName: null, emailVerified: true }, mailConfigured: true,
  } }));
  await page.route('**/api/tracking/active', (route) => {
    activeRequests++;
    return route.fulfill({ json: { round, serverNow: dueAt, recallFollowUps: [dueAt + fiveMinutes, dueAt + 2 * fiveMinutes],
      pushAvailable: false, notificationScheduled: false } });
  });

  await page.goto('/journal');
  const dialog = page.getByRole('dialog', { name: 'Time to recall' });
  const editor = dialog.getByRole('textbox', { name: 'Recall notes (optional)' });
  await expect(dialog).toBeVisible();
  await editor.fill('Remember the first paragraph');
  await page.clock.fastForward(fiveMinutes);
  await expect(dialog.getByText('Recall reminder 1 of 2')).toBeVisible();
  await expect(editor).toHaveText('Remember the first paragraph');
  await dialog.getByRole('button', { name: 'Close tracking dialog' }).click();
  await expect(dialog).toBeHidden();

  await page.clock.fastForward(fiveMinutes);
  await expect(dialog.getByText('Recall reminder 2 of 2')).toBeVisible();
  await expect(editor).toHaveText('Remember the first paragraph');
  await dialog.getByRole('button', { name: 'Close tracking dialog' }).click();
  await page.clock.fastForward(fiveMinutes);
  await expect(dialog).toBeHidden();
  expect(activeRequests).toBe(3);
});

test('lays out the journal, filters dates, and protects formatted entries with a profile PIN', async ({ page }) => {
  await createLearner(page, 'journal@example.com');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Small bites, Big shine' })).toBeVisible();
  const calendar = page.locator('.diary-calendar');
  const notebook = page.locator('.diary-notes');
  await expect(notebook.getByRole('button', { name: 'Add note' })).toBeVisible();
  expect((await calendar.boundingBox())!.height).toBeCloseTo((await notebook.boundingBox())!.height, 0);
  const navigation = page.getByRole('navigation', { name: 'Main navigation' });
  await expect(navigation.getByRole('link').last()).toHaveAttribute('href', '/account');
  await navigation.getByRole('link', { name: 'Study Journal' }).click();
  await expect(page).toHaveURL(/\/journal$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Study Journal' })).toBeVisible();
  await expect(navigation.getByRole('link', { name: 'Study Journal' })).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.diary-day[aria-current="date"]')).toContainText('Today');
  const index = page.getByRole('region', { name: 'Entries' });
  const calendarBox = (await calendar.boundingBox())!;
  const indexBox = (await index.boundingBox())!;
  const notebookBox = (await notebook.boundingBox())!;
  expect(indexBox.y).toBeCloseTo(calendarBox.y, 0);
  expect(indexBox.x).toBeGreaterThan(calendarBox.x + calendarBox.width);
  expect(notebookBox.y).toBeGreaterThan(indexBox.y + indexBox.height);
  expect(notebookBox.width).toBeCloseTo(indexBox.x + indexBox.width - calendarBox.x, 0);

  await page.getByLabel('Entry title').fill('Revision notes');
  const editor = page.getByRole('textbox', { name: 'Add a note' });
  const bold = page.getByRole('button', { name: 'Bold', exact: true });
  const italic = page.getByRole('button', { name: 'Italic', exact: true });
  await bold.click();
  await editor.pressSequentially('Key idea');
  await bold.click();
  await editor.press('Enter');
  await italic.click();
  await editor.pressSequentially('Review tomorrow');
  await italic.click();
  await editor.press('Enter');
  await page.getByRole('button', { name: 'Bullet list', exact: true }).click();
  await editor.pressSequentially('Try an example');
  await editor.press('Enter');
  await page.getByRole('button', { name: 'Numbered list', exact: true }).click();
  await editor.pressSequentially('Identify the inputs');
  await editor.press('Enter');
  await editor.pressSequentially('Check the result');
  await expect(editor.locator('strong')).toHaveText('Key idea');
  await expect(editor.locator('em')).toHaveText('Review tomorrow');
  await expect(editor.locator('[data-list="bullet"]')).toContainText('Try an example');
  await expect(editor.locator('[data-list="ordered"]')).toHaveText(['Identify the inputs', 'Check the result']);
  await page.getByRole('button', { name: 'Save entry' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Note saved.' })).toBeVisible();
  await page.getByRole('button', { name: 'Add note' }).click();
  const secondNote = ['Second note for the same day', ...Array.from({ length: 34 }, (_, i) => `Practice line ${i + 1}`)].join('\n');
  await page.getByRole('textbox', { name: 'Add a note' }).fill(secondNote);
  await page.getByRole('button', { name: 'Save entry' }).click();
  await expect(page.getByText('Page 2 of 2', { exact: true })).toBeVisible();
  await page.goto('/');
  await notebook.getByRole('button', { name: 'Next page' }).click();
  const dashboardPaper = notebook.getByRole('region', { name: 'Notebook paper' });
  const actionRow = notebook.locator('.diary-entry-actions');
  await expect(actionRow.getByRole('button')).toHaveText(['Add note', 'Edit note', 'Set reminder']);
  const pageNumber = notebook.locator('.diary-date-heading').getByRole('status');
  await expect(pageNumber).toHaveText('Page 2 of 2');
  const pageNumberBox = (await pageNumber.boundingBox())!;
  const paperBox = (await dashboardPaper.boundingBox())!;
  const actionBox = (await actionRow.boundingBox())!;
  const panelBox = (await notebook.boundingBox())!;
  expect(pageNumberBox.y + pageNumberBox.height).toBeLessThan(paperBox.y);
  expect(paperBox.height).toBeGreaterThanOrEqual(320);
  expect(panelBox.height).toBeCloseTo((await calendar.boundingBox())!.height, 0);
  expect(actionBox.y + actionBox.height).toBeLessThan(panelBox.y + panelBox.height);
  await expect(dashboardPaper).toHaveCSS('overflow-y', 'auto');
  await dashboardPaper.press('End');
  await expect.poll(() => dashboardPaper.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect((await actionRow.boundingBox())!.y - (await notebook.boundingBox())!.y).toBeCloseTo(actionBox.y - panelBox.y, 0);
  await navigation.getByRole('link', { name: 'Study Journal' }).click();
  await index.getByRole('button', { name: /Second note/ }).click();
  await expect(page.getByText('Page 2 of 2', { exact: true })).toBeVisible();
  await index.getByRole('button', { name: /Revision notes/ }).click();
  const savedNote = page.getByRole('article', { name: 'Saved note' });
  await expect(savedNote.locator('strong')).toHaveText('Key idea');
  await expect(savedNote.locator('ul > li')).toContainText('Try an example');
  await expect(savedNote.locator('ol > li')).toHaveText(['Identify the inputs', 'Check the result']);
  await page.getByRole('button', { name: 'Edit note' }).click();
  const reopened = page.getByRole('textbox', { name: 'Edit note' });
  await expect(page.getByLabel('Entry title')).toHaveValue('Revision notes');
  await expect(reopened.locator('strong')).toHaveText('Key idea');
  await expect(reopened.locator('em')).toHaveText('Review tomorrow');
  await expect(reopened.locator('[data-list="bullet"]')).toContainText('Try an example');
  await expect(reopened.locator('[data-list="ordered"]')).toHaveText(['Identify the inputs', 'Check the result']);
  await page.getByRole('button', { name: 'Cancel edit' }).click();

  const revision = index.getByRole('listitem').filter({ hasText: 'Revision notes' });
  const createdAt = await revision.locator('time').getAttribute('datetime');
  await expect(revision.getByRole('button', { name: 'Lock note', exact: true }).locator('.lucide-lock-open')).toBeVisible();
  await revision.getByRole('button', { name: 'Lock note', exact: true }).click();
  const setup = page.getByRole('dialog', { name: 'Set journal PIN' });
  await setup.getByLabel('New PIN', { exact: true }).fill('0426');
  await setup.getByLabel('Confirm PIN', { exact: true }).fill('0426');
  await setup.getByRole('button', { name: 'Save PIN' }).click();
  const lockedRow = index.getByRole('listitem').filter({ hasText: 'Locked note' });
  await expect(lockedRow.getByRole('button', { name: 'Unlock note', exact: true }).locator('.lucide-lock')).toBeVisible();
  await expect(savedNote.getByRole('heading', { name: 'Locked note' })).toBeVisible();
  await expect(savedNote).not.toContainText('Key idea');
  await page.reload();
  await expect(index.getByText('Revision notes')).toHaveCount(0);
  await index.getByRole('button', { name: /Locked note/ }).click();
  const unlock = page.getByRole('dialog', { name: 'Unlock note' });
  await unlock.getByLabel('Journal PIN', { exact: true }).fill('0000');
  await unlock.getByRole('button', { name: 'View note' }).click();
  await expect(unlock.getByRole('alert')).toHaveText('The journal PIN is incorrect.');
  await unlock.getByLabel('Journal PIN', { exact: true }).fill('0426');
  await unlock.getByRole('button', { name: 'View note' }).click();
  await expect(savedNote.locator('strong').first()).toHaveText('Key idea');
  await expect(revision.getByRole('button', { name: 'Lock note', exact: true }).locator('.lucide-lock-open')).toBeVisible();
  await page.getByRole('button', { name: 'Edit note' }).click();
  await page.getByLabel('Entry title').fill('Updated revision notes');
  await page.getByRole('button', { name: 'Save entry' }).click();
  const saveLocked = page.getByRole('dialog', { name: 'Save locked note' });
  await saveLocked.getByLabel('Journal PIN', { exact: true }).fill('0426');
  await saveLocked.getByRole('button', { name: 'Save changes' }).click();
  await expect(savedNote.getByRole('heading', { name: 'Updated revision notes' })).toBeVisible();
  const editedRow = index.getByRole('listitem').filter({ hasText: 'Updated revision notes' });
  const editedAt = await editedRow.locator('time').getAttribute('datetime');
  expect(Date.parse(editedAt!)).toBeGreaterThan(Date.parse(createdAt!));
  await expect(notebook.locator('.diary-date-heading p time')).toHaveAttribute('datetime', editedAt!);

  const temporaryTab = await page.context().newPage();
  await temporaryTab.goto('/journal');
  const temporaryNote = temporaryTab.getByRole('article', { name: 'Saved note' });
  await temporaryNote.getByRole('button', { name: 'Unlock note' }).click();
  const temporaryPin = temporaryTab.getByRole('dialog', { name: 'Unlock note' });
  await temporaryPin.getByLabel('Journal PIN', { exact: true }).fill('0426');
  await temporaryPin.getByRole('button', { name: 'View note' }).click();
  await expect(temporaryNote.getByText('Updated revision notes')).toBeVisible();
  await temporaryTab.close();
  const reopenedTab = await page.context().newPage();
  await reopenedTab.goto('/journal');
  const reopenedNote = reopenedTab.getByRole('article', { name: 'Saved note' });
  await expect(reopenedNote.getByRole('heading', { name: 'Locked note' })).toBeVisible();
  await expect(reopenedNote.getByText('Updated revision notes')).toHaveCount(0);
  await reopenedNote.getByRole('button', { name: 'Unlock note' }).click();
  await expect(reopenedTab.getByRole('dialog', { name: 'Unlock note' })).toBeVisible();
  await reopenedTab.close();

  const today = await notebook.locator('h3 time').getAttribute('datetime');
  const previousDate = new Date(`${today}T00:00:00Z`);
  previousDate.setUTCDate(previousDate.getUTCDate() - 1);
  const previousDay = previousDate.toISOString().slice(0, 10);
  const earlierNote = Array.from({ length: 34 }, (_, i) => `Revision line ${i + 1}`).join('\n');
  const earlier = await page.request.post(`/api/diary/${previousDay}`, { data: { title: 'Earlier date', note: earlierNote } });
  expect(earlier.status()).toBe(201);
  await page.locator('.diary-day[aria-current="date"]').press('ArrowLeft');
  await expect(index.getByRole('button', { name: /Earlier date/ })).toBeVisible();
  await expect(index.getByText('Revision notes')).toHaveCount(0);
  const paper = page.getByRole('region', { name: 'Notebook paper' });
  await expect(paper).toHaveCSS('overflow-y', 'auto');
  const paperSize = await paper.evaluate((element) => ({
    height: element.clientHeight,
    ruling: Number.parseFloat(getComputedStyle(element).getPropertyValue('--ruling')),
    total: element.scrollHeight,
  }));
  expect(paperSize.height).toBe(30 * paperSize.ruling);
  expect(paperSize.total).toBeGreaterThan(paperSize.height);
  await paper.press('End');
  await expect.poll(() => paper.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await calendar.getByRole('button', { name: 'Today', exact: true }).click();
  await expect(index.getByRole('button', { name: /Locked note/ })).toBeVisible();
  await expect(lockedRow.locator('time')).toHaveAttribute('datetime', editedAt!);
  await expect(index.getByText('Earlier date')).toHaveCount(0);

  await page.goto('/account');
  await page.getByRole('button', { name: 'Change journal PIN' }).click();
  const change = page.getByRole('dialog', { name: 'Change journal PIN' });
  await change.getByLabel('Current PIN', { exact: true }).fill('0426');
  await change.getByLabel('New PIN', { exact: true }).fill('9120');
  await change.getByLabel('Confirm PIN', { exact: true }).fill('9120');
  await change.getByRole('button', { name: 'Save PIN' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Journal PIN saved.' })).toBeVisible();
});

test('requires sign-in for the dashboard and preserves guest notes on sign-up', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const day = new Intl.DateTimeFormat('en-CA', { dateStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date());
  const note = 'Practised Java before creating my account.';
  const saved = await page.request.post(`/api/diary/${day}`, { data: { note } });
  expect(saved.status()).toBe(201);
  await page.goto('/');
  await expect(page).toHaveURL(/\/signin$/);
  await expect(page.getByRole('link', { name: 'Dashboard', exact: true })).toHaveCount(0);
  const diary = page.getByRole('region', { name: 'Study Journal' });
  await expect(diary).toHaveCount(0);

  await page.getByRole('link', { name: 'Create an account' }).click();
  const signup = page.getByRole('region', { name: 'Create your account' });
  const header = page.getByRole('banner');
  const navigation = page.getByRole('navigation', { name: 'Main navigation' });
  await signup.getByLabel('Display name (optional)').fill('Java Learner');
  await signup.getByLabel('Email address').fill('learner@example.com');
  await signup.getByLabel('Password', { exact: true }).fill('test-password-2026');
  await signup.getByLabel('Confirm password', { exact: true }).fill('different-password');
  await signup.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(signup.getByRole('alert')).toHaveText('The passwords do not match.');
  await signup.getByLabel('Confirm password', { exact: true }).fill('test-password-2026');
  await signup.getByRole('button', { name: 'Create account', exact: true }).click();
  const account = page.getByRole('region', { name: 'Your account' });
  await expect(account.getByText('learner@example.com', { exact: true })).toBeVisible();
  await expect(account.getByText('Verified', { exact: true })).toHaveCount(0);
  const accountLink = header.getByRole('link', { name: 'Account', exact: true });
  await expect(accountLink).toHaveAttribute('href', '/account');
  await expect(navigation.getByRole('link', { name: 'Java Learner', exact: true })).toHaveCount(0);
  const editName = account.getByRole('button', { name: 'Edit display name' });
  const displayName = account.getByRole('textbox', { name: 'Display name', exact: true });
  await expect(displayName).toHaveCount(0);
  await editName.click();
  await expect(displayName).toBeFocused();
  await displayName.fill('Unsaved name');
  await displayName.press('Escape');
  await expect(account.getByText('Java Learner', { exact: true })).toBeVisible();
  await expect(editName).toBeFocused();
  await editName.click();
  await displayName.fill('தமிழ் Learner');
  await account.getByRole('button', { name: 'Save display name' }).click();
  await expect(account.getByText('Display name saved.', { exact: true })).toBeVisible();
  await expect(displayName).toHaveCount(0);
  await page.getByRole('button', { name: 'Sign out' }).click();

  const signin = page.getByRole('region', { name: 'Sign in to StudieBerry' });
  await expect(signin).toBeVisible();
  await expect(header.getByRole('link', { name: 'Sign in', exact: true })).toHaveAttribute('href', '/signin');
  await page.goto('/');
  await expect(page).toHaveURL(/\/signin$/);
  await expect(diary).toHaveCount(0);
  await signin.getByLabel('Email address').fill('unregistered@example.test');
  await signin.getByLabel('Password', { exact: true }).fill('wrong-password');
  await signin.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(signin.getByRole('alert')).toHaveText('No account was found for this email on this StudieBerry server. Check your email or select Create an account.');
  await signin.getByLabel('Email address').fill('learner@example.com');
  await signin.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(signin.getByRole('alert')).toHaveText('The email or password is incorrect.');
  await signin.getByLabel('Password', { exact: true }).fill('test-password-2026');
  await signin.getByRole('button', { name: 'Sign in', exact: true }).click();
  const tour = page.getByRole('dialog', { name: 'StudieBerry app tour' });
  await expect(tour.getByRole('heading', { name: 'My classrooms' })).toBeVisible();
  const bottom = await tour.evaluate((element) => window.innerHeight - element.getBoundingClientRect().bottom);
  expect(bottom).toBeLessThanOrEqual(16);
  await tour.getByRole('button', { name: 'Skip tour' }).click();
  await expect(tour).toHaveCount(0);
  await page.reload();
  await expect(diary.getByText(note)).toBeVisible();
  await expect(tour).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await page.getByRole('link', { name: 'Courses', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Explore courses' })).toBeVisible();
  await page.reload();
  await accountLink.click();
  await expect(page).toHaveURL(/\/account$/);
  await expect(account.getByText('தமிழ் Learner', { exact: true })).toBeVisible();
  await account.getByRole('link', { name: 'Replay app tour' }).click();
  await expect(tour.getByRole('heading', { name: 'My classrooms' })).toBeVisible();
  await tour.getByRole('button', { name: 'Next' }).click();
  await expect(tour.getByRole('heading', { name: 'Courses' })).toBeVisible();
  await expect(page).toHaveURL(/\/courses$/);
  await tour.getByRole('button', { name: 'Back' }).click();
  await expect(tour.getByRole('heading', { name: 'My classrooms' })).toBeVisible();
  for (const title of ['Courses', 'Study Journal', 'Start tracking', 'BerryTrack']) {
    await tour.getByRole('button', { name: 'Next' }).click();
    await expect(tour.getByRole('heading', { name: title, exact: true })).toBeVisible();
  }
  await expect(tour.getByRole('status')).toHaveText('Step 5 of 5');
  await tour.getByRole('button', { name: 'Try tracking' }).click();
  const trackingSetup = page.getByRole('dialog', { name: 'Start tracking' });
  await expect(trackingSetup.getByLabel('Recall break time')).toHaveValue('30');
  await expect(page.getByRole('timer', { name: 'Time until recall' })).toHaveCount(0);
  await trackingSetup.getByRole('button', { name: 'Cancel' }).click();
  expect((await page.request.post('/api/auth/signout', { data: {} })).status()).toBe(200);
  await page.getByRole('link', { name: 'Dashboard', exact: true }).click();
  await expect(signin).toBeVisible();
  await expect(diary).toHaveCount(0);
});

test('toggles password visibility and opens password recovery on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 812 });
  await page.goto('/signin');
  const signin = page.getByRole('region', { name: 'Sign in to StudieBerry' });
  const password = signin.getByLabel('Password', { exact: true });
  await password.fill('example-password');
  await expect(password).toHaveAttribute('type', 'password');
  await signin.getByRole('button', { name: 'Show password' }).press('Enter');
  await expect(password).toHaveAttribute('type', 'text');
  await signin.getByRole('button', { name: 'Hide password' }).click();
  await expect(password).toHaveAttribute('type', 'password');
  await expect(password).toHaveValue('example-password');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  await signin.getByRole('link', { name: 'Create an account' }).click();
  const signup = page.getByRole('region', { name: 'Create your account' });
  const confirmation = signup.getByLabel('Confirm password', { exact: true });
  await signup.getByRole('button', { name: 'Show confirm password' }).click();
  await expect(confirmation).toHaveAttribute('type', 'text');
  await expect(signup.getByLabel('Password', { exact: true })).toHaveAttribute('type', 'password');
  await signup.getByRole('link', { name: 'Sign in', exact: true }).click();

  await signin.getByRole('link', { name: 'Forgot password?' }).click();
  const forgot = page.getByRole('region', { name: 'Forgot your password?' });
  await expect(forgot.getByRole('alert')).toContainText('Password reset by email is unavailable');
  await expect(forgot.getByRole('button', { name: 'Send reset link' })).toBeDisabled();
  await forgot.getByRole('link', { name: 'Back to sign in' }).click();
  await expect(signin).toBeVisible();

  await page.goto('/reset-password');
  const reset = page.getByRole('region', { name: 'Reset your password' });
  await expect(reset.getByText('Open the reset link from your email, or request a new one.')).toBeVisible();
  await reset.getByRole('link', { name: 'Request a new link' }).click();
  await expect(forgot).toBeVisible();
});

test('disables password recovery for an unknown email until it is edited', async ({ page }) => {
  await page.route('**/api/auth/me', (route) => route.fulfill({ json: { account: null, mailConfigured: true } }));
  const requests: string[] = [];
  const missingAccountMessage = 'No account was found for this email on this StudieBerry server. Check your email address and try again.';
  await page.route('**/api/auth/forgot-password', async (route) => {
    const { email } = route.request().postDataJSON();
    requests.push(email);
    if (email === 'unknown@example.test') {
      await route.fulfill({ status: 404, json: { message: missingAccountMessage } });
    } else if (requests.length === 2) {
      await route.fulfill({ status: 503, json: { message: 'Password reset email is unavailable.' } });
    } else {
      await route.fulfill({ status: 200, json: {} });
    }
  });

  await page.goto('/forgot-password');
  const forgot = page.getByRole('region', { name: 'Forgot your password?' });
  const email = forgot.getByLabel('Email address');
  const send = forgot.getByRole('button', { name: 'Send reset link' });
  await email.fill('unknown@example.test');
  await send.click();
  await expect(forgot.getByRole('alert')).toHaveText(missingAccountMessage);
  await expect(send).toBeDisabled();
  await expect(email).toBeEditable();
  await email.press('Enter');
  expect(requests).toEqual(['unknown@example.test']);

  await email.fill('learner@example.test');
  await expect(forgot.getByRole('alert')).toHaveCount(0);
  await expect(send).toBeEnabled();
  await send.click();
  await expect(forgot.getByRole('alert')).toHaveText('Password reset email is unavailable.');
  await expect(send).toBeEnabled();
  await send.click();
  await expect(forgot.getByRole('status')).toContainText('Password reset requested.');
  expect(requests).toEqual(['unknown@example.test', 'learner@example.test', 'learner@example.test']);
});
