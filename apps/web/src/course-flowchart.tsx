import { ArrowDown } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { Detail } from './api';

export default function CourseFlowchart({ classroom }: { classroom: Detail }) {
  const { lessons, completedIds, dailyMinutes, quizLocked, isComplete, archived, modules } = classroom;
  const completed = new Set(completedIds);
  const assessment = isComplete ? 'Completed' : quizLocked ? 'Locked' : 'Up next';
  const quizTitle = modules ? 'Final quiz' : 'Course quiz';

  return <section className="panel planner" aria-labelledby="course-flowchart-title">
    <div className="section-heading">
      <div>
        <h2 id="course-flowchart-title">Complete study plan</h2>
        <p>{lessons.length} daily sessions · {dailyMinutes} minutes each · {lessons.length * dailyMinutes} minutes total</p>
      </div>
    </div>
    <ol className="course-flowchart">
      {lessons.map(({ id, title, locked }, index) => {
        const state = completed.has(id) ? 'Completed' : locked ? 'Locked' : 'Up next';
        const content = <><small>Day {index + 1} · {dailyMinutes} min · {state}</small><strong>{title}</strong></>;
        return <li key={id} data-state={state}>
          {locked ? <div className="course-flow-node">{content}</div> : <Link className="course-flow-node" to={`lessons/${id}`}>{content}</Link>}
          <ArrowDown size={15} aria-hidden="true" />
        </li>;
      })}
      <li data-state={assessment}>
        {quizLocked || archived
          ? <div className="course-flow-node"><small>Assessment · {assessment}</small><strong>{quizTitle}</strong></div>
          : <Link className="course-flow-node" to="quiz"><small>Assessment · {assessment}</small><strong>{quizTitle}</strong></Link>}
      </li>
    </ol>
  </section>;
}
