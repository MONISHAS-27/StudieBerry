import '@fontsource-variable/caveat';
import { Fragment, useEffect, useState, type ReactNode, type RefObject } from 'react';
import type { DiaryFormat } from './api';
import LoadingIndicator from './loading-indicator';

export interface JournalContent {
  note: string;
  format?: DiaryFormat;
}

export interface JournalEditorProps {
  content: JournalContent;
  onChange: (content: JournalContent) => void;
  editorRef: RefObject<HTMLDivElement | null>;
  label: string;
  disabled: boolean;
  placeholder?: string;
  onReady?: () => void;
}

let loadedEditor: typeof import('./quill-editor') | undefined;

export function JournalEditor(props: JournalEditorProps) {
  const [editor, setEditor] = useState(loadedEditor);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (editor || failed) return;
    let active = true;
    void import('./quill-editor').then((module) => {
      loadedEditor = module;
      if (active) setEditor(module);
    }, () => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [editor, failed]);
  if (!editor) return failed
    ? <p className="error" role="alert">The note editor could not load. <button type="button" className="text-link" onClick={() => setFailed(false)}>Retry editor</button></p>
    : <LoadingIndicator label="Loading editor…" />;
  return <editor.default {...props} />;
}

type Line = { content: ReactNode[]; list?: 'bullet' | 'ordered' };

export function FormattedEntry({ format }: { format: DiaryFormat }) {
  const lines: Line[] = [];
  let content: ReactNode[] = [];
  for (const { insert, attributes } of format) {
    const parts = insert.split('\n');
    for (const [index, part] of parts.entries()) {
      if (index > 0) {
        lines.push({ content, list: attributes?.list });
        content = [];
      }
      if (!part) continue;
      const text = attributes?.italic ? <em>{part}</em> : part;
      const marked = attributes?.bold ? <strong>{text}</strong> : text;
      content.push(<Fragment key={content.length}>{marked}</Fragment>);
    }
  }
  if (content.length) lines.push({ content });

  const blocks: ReactNode[] = [];
  for (let index = 0; index < lines.length;) {
    const line = lines[index];
    if (!line.list) {
      blocks.push(<p dir="auto" key={index}>{line.content.length ? line.content : <br />}</p>);
      index++;
      continue;
    }
    const start = index;
    const items: ReactNode[] = [];
    while (lines[index]?.list === line.list) {
      items.push(<li dir="auto" key={index}>{lines[index].content}</li>);
      index++;
    }
    const List = line.list === 'ordered' ? 'ol' : 'ul';
    blocks.push(<List key={start}>{items}</List>);
  }
  return <div className="journal-entry-body">{blocks}</div>;
}
