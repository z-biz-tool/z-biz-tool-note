import { useState, useEffect, useCallback, useRef } from 'react';
import { X, ChevronUp, ChevronDown, ArrowRight, Replace } from 'lucide-react';
import { readSearchState } from '../lib/SearchEnhancedExtension';
import { findSourceMatches, sourceMatchIndex, replaceSourceMatches, type TextRange } from '../lib/sourceSearch';

interface FindReplaceProps {
  onClose: () => void;
  editor: any;
  noteId: string;
  source?: {
    textareaRef: React.RefObject<HTMLTextAreaElement | null>;
    content: string;
    onChange: (content: string) => void;
  };
}

// 富文本以 SearchEnhanced 为真源；源码只读写当前 textarea，不碰隐藏的 doc。
export const FindReplace = ({ onClose, editor, noteId, source }: FindReplaceProps) => {
  const [findTerm, setFindTerm] = useState('');
  const [replaceTerm, setReplaceTerm] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [total, setTotal] = useState(0);
  const [index, setIndex] = useState(-1);
  const findInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    findInputRef.current?.focus();
  }, []);

  const textareaRef = source?.textareaRef;
  const sourceContent = source?.content;
  const selectionOf = (el: HTMLTextAreaElement): TextRange => ({ from: el.selectionStart, to: el.selectionEnd });
  const options = { caseSensitive: matchCase, wholeWord };

  const sync = useCallback(() => {
    const el = textareaRef?.current;
    if (el) {
      const matches = findSourceMatches(el.value, findTerm, { caseSensitive: matchCase, wholeWord });
      setTotal(matches.length);
      setIndex(sourceMatchIndex(matches, selectionOf(el)));
    } else if (editor) {
      const s = readSearchState(editor.state);
      setTotal(s.total);
      setIndex(s.index);
    }
  }, [editor, textareaRef, findTerm, matchCase, wholeWord]);

  // 包括正常编辑、切笔记和用户手动移动 textarea 选区。
  useEffect(() => {
    const el = textareaRef?.current;
    el?.addEventListener('select', sync);
    editor?.on('transaction', sync);
    return () => {
      el?.removeEventListener('select', sync);
      editor?.off('transaction', sync);
    };
  }, [editor, textareaRef, noteId, sync]);

  useEffect(() => () => { editor?.commands.clearSearch(); }, [editor]);

  useEffect(() => {
    const el = textareaRef?.current;
    if (el) {
      const matches = findSourceMatches(el.value, findTerm, { caseSensitive: matchCase, wholeWord });
      const at = sourceMatchIndex(matches, selectionOf(el));
      if (at >= 0) el.setSelectionRange(matches[at].from, matches[at].to);
      sync();
      return;
    }
    if (!editor) return;
    if (!findTerm) editor.commands.clearSearch();
    else editor.commands.search(findTerm, { caseSensitive: matchCase, wholeWord });
    sync();
  }, [editor, textareaRef, noteId, findTerm, matchCase, wholeWord, sync]);

  // Recount after typing without moving the user's caret.
  useEffect(() => { sync(); }, [sourceContent, sync]);

  const selectSource = (el: HTMLTextAreaElement, range: TextRange) => {
    const keepFindFocus = document.activeElement === findInputRef.current;
    el.focus({ preventScroll: true });
    el.setSelectionRange(range.from, range.to);
    if (keepFindFocus) findInputRef.current?.focus({ preventScroll: true });
    // Native textarea selection does not reliably scroll when changed by script.
    const lineHeight = parseFloat(getComputedStyle(el).lineHeight) || 24;
    el.scrollTop = Math.max(0, (el.value.slice(0, range.from).split('\n').length - 1) * lineHeight - el.clientHeight / 2);
    sync();
  };

  const navigate = (direction: -1 | 1) => {
    const el = textareaRef?.current;
    if (el) {
      const matches = findSourceMatches(el.value, findTerm, options);
      const at = sourceMatchIndex(matches, selectionOf(el), direction);
      if (at >= 0) selectSource(el, matches[at]);
    } else {
      if (direction === 1) editor?.commands.nextMatch();
      else editor?.commands.prevMatch();
      sync();
    }
  };
  const goNext = () => navigate(1);
  const goPrev = () => navigate(-1);

  const replace = (all: boolean) => {
    const el = textareaRef?.current;
    if (el && source) {
      const result = replaceSourceMatches(el.value, findTerm, replaceTerm, options, selectionOf(el), all);
      if (result.text !== el.value) {
        el.value = result.text;
        source.onChange(result.text);
      }
      selectSource(el, result.selection);
    } else if (editor && total > 0) {
      if (all) editor.commands.replaceAll(replaceTerm);
      else editor.commands.replaceCurrent(replaceTerm);
      if (findTerm) editor.commands.search(findTerm, options);
      sync();
    }
  };
  const replaceOne = () => replace(false);
  const replaceAll = () => replace(true);

  const close = () => {
    editor?.commands.clearSearch();
    onClose();
  };

  const handleFindKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.shiftKey) goPrev();
      else goNext();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  };

  const infoText = findTerm ? `${index < 0 ? 0 : index + 1}/${total}` : '';

  return (
    <div className="find-replace-bar">
      <div className="find-replace-row">
        <input
          ref={findInputRef}
          className="find-replace-input"
          type="text"
          placeholder="查找"
          aria-label="查找内容"
          value={findTerm}
          onChange={(e) => setFindTerm(e.target.value)}
          onKeyDown={handleFindKeyDown}
        />
        <button
          className="find-replace-btn"
          onClick={() => setMatchCase((v) => !v)}
          title="区分大小写"
          aria-label="区分大小写"
          aria-pressed={matchCase}
        >
          {/* 按下态只有这个勾能看见（样式表里没有 [aria-pressed] 规则），所以文案留着 */}
          {matchCase ? '✓ Aa' : 'Aa'}
        </button>
        <button
          className="find-replace-btn"
          onClick={() => setWholeWord((v) => !v)}
          title="全词匹配"
          aria-label="全词匹配"
          aria-pressed={wholeWord}
        >
          {wholeWord ? '✓ W' : 'W'}
        </button>
        <span className="find-replace-info" role="status" aria-live="polite">{infoText}</span>
        <button className="find-replace-btn" onClick={goPrev} title="上一个匹配" aria-label="上一个匹配" disabled={total === 0}>
          <ChevronUp size={14} />
        </button>
        <button className="find-replace-btn" onClick={goNext} title="下一个匹配" aria-label="下一个匹配" disabled={total === 0}>
          <ChevronDown size={14} />
        </button>
        <button className="find-replace-btn" onClick={close} title="关闭查找替换" aria-label="关闭查找替换">
          <X size={14} />
        </button>
      </div>
      <div className="find-replace-row">
        <input
          className="find-replace-input"
          type="text"
          placeholder="替换为"
          aria-label="替换为"
          value={replaceTerm}
          onChange={(e) => setReplaceTerm(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              close();
            }
          }}
        />
        <button className="find-replace-btn" onClick={replaceOne} title="替换当前" aria-label="替换当前" disabled={total === 0}>
          <ArrowRight size={14} />
        </button>
        <button className="find-replace-btn" onClick={replaceAll} title="全部替换" aria-label="全部替换" disabled={total === 0}>
          <Replace size={14} />
        </button>
      </div>
    </div>
  );
};
