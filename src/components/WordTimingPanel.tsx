import { useEffect, useMemo, useRef, useState } from 'react';
import type { Cue, WordSegment, WordTiming, WordTimingIssue } from '../core/types';
import { segmentGraphemes } from '../core/grapheme';
import { getBoundaryArray, validateWordTiming } from '../core/wordTiming';

export interface WordTimingHandlers {
  onInit: (cueId: string) => void;
  onSetRange: (cueId: string, segmentId: string, patch: { startMs?: number; endMs?: number }) => string | null;
  onApplyBoundaries: (cueId: string, boundaries: number[]) => string | null;
  onMoveBoundary: (cueId: string, boundaryIndex: number, ms: number) => string | null;
  onSplitWord: (cueId: string, segmentId: string, graphemeOffset: number, splitMs: number) => string | null;
  onMergeWords: (cueId: string, firstId: string, secondId: string) => string | null;
  onEdgeFromPlayer: (cueId: string, segmentId: string, edge: 'start' | 'end') => void;
}

interface PanelProps extends WordTimingHandlers {
  cue: Cue;
  timeMs: number;
  /** 当前媒体时刻命中的词片 id（与画布卡拉OK同源） */
  activeSegmentId: string | null;
}

function MsField({
  value,
  min,
  max,
  testId,
  onCommit,
}: {
  value: number;
  min: number;
  max: number;
  testId: string;
  onCommit: (n: number) => string | null;
}) {
  const [draft, setDraft] = useState(String(value));
  const [error, setError] = useState<string | null>(null);
  const commit = () => {
    const n = Number(draft);
    if (!/^-?\d+$/.test(draft.trim()) || !Number.isInteger(n)) {
      setError('必须是整数毫秒');
      setDraft(String(value));
      return;
    }
    if (n < min || n > max) {
      setError(`必须位于 [${min}, ${max}]`);
      setDraft(String(value));
      return;
    }
    const err = onCommit(n);
    if (err) {
      setError(err);
      setDraft(String(value));
    } else setError(null);
  };
  return (
    <span className="wt-ms-field">
      <input
        type="number"
        step={1}
        className={error ? 'invalid' : ''}
        value={draft}
        data-testid={testId}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') {
            setDraft(String(value));
            setError(null);
          }
        }}
      />
      {error && <span className="field-error" data-testid={`${testId}-error`}>{error}</span>}
    </span>
  );
}

/** 单个词片行：显式区间编辑、拆分、与下一词合并。 */
function SegmentRow({
  cue,
  seg,
  index,
  timing,
  active,
  handlers,
  timeMs,
}: {
  cue: Cue;
  seg: WordSegment;
  index: number;
  timing: WordTiming;
  active: boolean;
  handlers: WordTimingHandlers;
  timeMs: number;
}) {
  const [splitOpen, setSplitOpen] = useState(false);
  const [offsetDraft, setOffsetDraft] = useState('1');
  const [msDraft, setMsDraft] = useState(String(Math.floor((seg.startMs + seg.endMs) / 2)));
  const [splitError, setSplitError] = useState<string | null>(null);

  const graphemes = useMemo(() => segmentGraphemes(seg.text), [seg.text]);
  const len = graphemes.length;

  // 下一个可合并词：紧邻，或中间恰好隔一个空白段
  const nextWordIndex = useMemo(() => {
    const segs = timing.segments;
    if (index + 1 < segs.length && segs[index + 1].kind === 'word') return index + 1;
    if (index + 2 < segs.length && segs[index + 1].kind === 'space' && segs[index + 2].kind === 'word') return index + 2;
    return -1;
  }, [timing.segments, index]);

  const isPendingWord = seg.kind === 'word' && !seg.timed;

  return (
    <div
      className={[
        'wt-seg-row',
        seg.kind === 'space' ? 'wt-space' : 'wt-word',
        active ? 'wt-active' : '',
        isPendingWord ? 'wt-pending' : '',
      ].join(' ')}
      data-testid="wt-seg-row"
      data-seg-id={seg.id}
      data-seg-kind={seg.kind}
    >
      <div className="wt-seg-head">
        <span className="wt-seg-kind" title={seg.kind === 'space' ? '显式空白段：带独立身份，永不高亮' : '词片：命中其区间时高亮'}>
          {seg.kind === 'space' ? '␣ 空白段' : '词'}
        </span>
        <span className="wt-seg-text" data-testid="wt-seg-text">
          {seg.text === ' ' ? '␠' : seg.text === '\n' ? '⏎' : seg.text}
        </span>
        <span className="wt-seg-meta mono">
          字素 {seg.graphemeStart}..{seg.graphemeEnd}
          {seg.kind === 'word' && seg.timed ? ` · 时长 ${seg.endMs - seg.startMs}ms` : ''}
          {isPendingWord ? ' · 待计时' : ''}
        </span>
      </div>

      <div className="wt-seg-times">
        <MsField
          value={seg.startMs}
          min={cue.startMs}
          max={cue.endMs}
          testId={`wt-start-${seg.id}`}
          onCommit={(n) => handlers.onSetRange(cue.id, seg.id, { startMs: n })}
        />
        <span className="wt-range-arrow">→</span>
        <MsField
          value={seg.endMs}
          min={cue.startMs}
          max={cue.endMs}
          testId={`wt-end-${seg.id}`}
          onCommit={(n) => handlers.onSetRange(cue.id, seg.id, { endMs: n })}
        />
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          data-testid={`wt-now-${seg.id}`}
          title={`把入点/出点设为当前播放时刻 ${timeMs}ms`}
          onClick={() => handlers.onEdgeFromPlayer(cue.id, seg.id, timeMs <= (seg.startMs + seg.endMs) / 2 ? 'start' : 'end')}
        >
          取当前 {timeMs}
        </button>
      </div>

      {seg.pauses && seg.pauses.length > 0 && (
        <div className="wt-pauses" data-testid={`wt-pauses-${seg.id}`}>
          {seg.pauses.map((p, i) => (
            <span key={i} className="wt-pause-tag" title="词内部静默停顿：命中此区间该词不高亮">
              静默停顿 [{p.startMs},{p.endMs})（{p.endMs - p.startMs}ms）
            </span>
          ))}
        </div>
      )}

      <div className="wt-seg-actions">
        {seg.kind === 'word' && seg.timed && len >= 2 && (
          <button type="button" className="btn btn-ghost btn-sm" data-testid={`wt-split-open-${seg.id}`} onClick={() => setSplitOpen((v) => !v)}>
            ✂ 拆词（需给内部时刻）
          </button>
        )}
        {seg.kind === 'word' && nextWordIndex >= 0 && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid={`wt-merge-${seg.id}`}
            title={timing.segments[nextWordIndex].id !== timing.segments[index + 1]?.id ? '中间静默会保留为词内部停顿标记' : '相邻词合并'}
            onClick={() => handlers.onMergeWords(cue.id, seg.id, timing.segments[nextWordIndex].id)}
          >
            ⇲ 与下一词合并
          </button>
        )}
      </div>

      {splitOpen && (
        <div className="wt-split-form" data-testid={`wt-split-form-${seg.id}`}>
          <label className="wt-inline-label">
            字素边界（1..{len - 1}）
            <input type="number" min={1} max={Math.max(1, len - 1)} step={1} value={offsetDraft} data-testid={`wt-split-offset-${seg.id}`} onChange={(e) => setOffsetDraft(e.target.value)} />
          </label>
          <label className="wt-inline-label">
            拆分时刻（严格位于 {seg.startMs}..{seg.endMs}）
            <input type="number" step={1} value={msDraft} data-testid={`wt-split-ms-${seg.id}`} onChange={(e) => setMsDraft(e.target.value)} />
          </label>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            data-testid={`wt-split-confirm-${seg.id}`}
            onClick={() => {
              const offset = Number(offsetDraft);
              const splitMs = Number(msDraft);
              const err = handlers.onSplitWord(cue.id, seg.id, offset, splitMs);
              if (err) setSplitError(err);
              else {
                setSplitError(null);
                setSplitOpen(false);
              }
            }}
          >
            确认拆词
          </button>
          {splitError && <span className="field-error" data-testid={`wt-split-error-${seg.id}`}>{splitError}</span>}
        </div>
      )}
    </div>
  );
}

/** 词片条：按父句时间比例渲染词与空白，共享边界可拖动；静默空档清晰可见。 */
function SegmentStrip({
  cue,
  timing,
  activeSegmentId,
  onMoveBoundary,
}: {
  cue: Cue;
  timing: WordTiming;
  activeSegmentId: string | null;
  onMoveBoundary: PanelProps['onMoveBoundary'];
}) {
  const stripRef = useRef<HTMLDivElement | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const dragIndexRef = useRef<number | null>(null);
  dragIndexRef.current = dragIndex;
  const [hint, setHint] = useState<string | null>(null);

  const span = cue.endMs - cue.startMs;
  const pct = (ms: number) => `${((ms - cue.startMs) / span) * 100}%`;

  const msFromClientX = (clientX: number): number => {
    const el = stripRef.current;
    if (!el) return cue.startMs;
    const rect = el.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return cue.startMs + Math.round(ratio * span);
  };

  // 拖动期间把 move/up 挂到 window：指针滑过 Toast 等浮层也不会中断边界拖动
  useEffect(() => {
    if (dragIndex === null) return;
    const handleMove = (e: PointerEvent) => {
      setHint(`拖动第 ${dragIndexRef.current} 条共享边界 → ${msFromClientX(e.clientX)}ms（松开提交）`);
    };
    const handleUp = (e: PointerEvent) => {
      const index = dragIndexRef.current;
      if (index === null) return;
      const err = onMoveBoundary(cue.id, index, msFromClientX(e.clientX));
      if (err) setHint(err);
      else setHint(null);
      setDragIndex(null);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragIndex]);

  // 共享边界位置（连续段才有真正的共享边界；含空档处边界仍可拖，只改相邻片）
  const boundaries: number[] = [cue.startMs, ...timing.segments.map((s) => s.endMs)];

  return (
    <div className="wt-strip-wrap" data-testid="wt-strip">
      <div className="wt-strip" ref={stripRef}>
        {timing.segments.map((seg) => (
          <div
            key={seg.id}
            className={['wt-strip-seg', seg.kind === 'space' ? 'is-space' : 'is-word', activeSegmentId === seg.id ? 'is-active' : '', seg.kind === 'word' && !seg.timed ? 'is-untimed' : ''].join(' ')}
            style={{ left: pct(seg.startMs), width: `calc(${pct(seg.endMs)} - ${pct(seg.startMs)})` }}
            title={`${seg.kind === 'space' ? '空白段' : '词'}「${seg.text}」[${seg.startMs},${seg.endMs})`}
            data-testid="wt-strip-seg"
            data-seg-id={seg.id}
          >
            <span className="wt-strip-label">{seg.text === ' ' ? '␠' : seg.text === '\n' ? '⏎' : seg.text}</span>
          </div>
        ))}
        {boundaries.map((b, i) => (
          <div
            key={i}
            className="wt-boundary-handle"
            style={{ left: pct(b) }}
            data-testid="wt-boundary"
            data-boundary-index={i}
            title={`共享边界 ${i} = ${b}ms（拖动调整；词保持严格正时长，沉默由空白段承担）`}
            onPointerDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
              setDragIndex(i);
              setHint(`开始拖动第 ${i} 条共享边界…`);
            }}
          />
        ))}
      </div>
      <div className="wt-strip-axis mono">
        <span>{cue.startMs}ms</span>
        <span>{cue.endMs}ms（父句范围，半开区间）</span>
      </div>
      {hint && <div className="wt-strip-hint" data-testid="wt-strip-hint">{hint}</div>}
    </div>
  );
}

export function WordTimingPanel({ cue, timeMs, activeSegmentId, ...handlers }: PanelProps) {
  const timing = cue.wordTiming;
  const [boundaryDraft, setBoundaryDraft] = useState('');
  const [boundaryError, setBoundaryError] = useState<string | null>(null);

  const issues: WordTimingIssue[] = useMemo(
    () => (timing ? validateWordTiming(timing, cue.startMs, cue.endMs) : []),
    [timing, cue.startMs, cue.endMs],
  );
  const boundaryArray = useMemo(() => (timing ? getBoundaryArray(timing) : null), [timing]);

  if (!timing) {
    return (
      <div className="panel wt-panel" data-testid="wt-panel">
        <h3>逐词计时（卡拉OK）</h3>
        <p className="muted">
          本句尚未分词。按完整字素边界把原文划为带稳定身份的词片与显式空白段（空格也属于某片或独立成段），
          全部原文恰好覆盖一次；<strong>不做语音识别、不按字符长度平均分配时长</strong>。
        </p>
        <button type="button" className="btn btn-secondary" data-testid="wt-init" onClick={() => handlers.onInit(cue.id)}>
          按字素边界分词（之后手工逐词对准）
        </button>
      </div>
    );
  }

  const allTimed = timing.segments.filter((s) => s.kind === 'word').every((s) => s.timed);

  const applyBoundaryDraft = () => {
    const arr = boundaryDraft
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map(Number);
    const err = handlers.onApplyBoundaries(cue.id, arr);
    if (err) setBoundaryError(err);
    else {
      setBoundaryError(null);
      setBoundaryDraft('');
    }
  };

  return (
    <div className="panel wt-panel" data-testid="wt-panel" data-cue-id={cue.id}>
      <h3>
        逐词计时（卡拉OK）
        <span className={`wt-status ${timing.status === 'pending' ? 'is-pending' : 'is-resolved'}`} data-testid="wt-status">
          {timing.status === 'pending' ? '待重新计时' : '已解决'}
        </span>
      </h3>

      <SegmentStrip cue={cue} timing={timing} activeSegmentId={activeSegmentId} onMoveBoundary={handlers.onMoveBoundary} />

      <div className="wt-boundary-editor">
        <label className="field-label">
          递增边界数组（长度须为词片数 {timing.segments.length} + 1；共享边界表示，空档必须由空白段承担）
        </label>
        <div className="wt-boundary-row">
          <input
            type="text"
            placeholder={boundaryArray ? boundaryArray.join(', ') : '当前含静默空档，无法表示为连续边界数组'}
            value={boundaryDraft}
            disabled={boundaryArray === null}
            data-testid="wt-boundary-input"
            onChange={(e) => setBoundaryDraft(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            data-testid="wt-boundary-apply"
            disabled={boundaryArray === null || boundaryDraft.trim() === ''}
            onClick={applyBoundaryDraft}
          >
            派生区间
          </button>
        </div>
        {boundaryArray === null && <span className="muted">提示：先在词片行用显式区间留出静默，或拖动共享边界；连续后可再用边界数组。</span>}
        {boundaryError && <span className="field-error" data-testid="wt-boundary-error">{boundaryError}</span>}
      </div>

      <div className="wt-seg-list" data-testid="wt-seg-list">
        {timing.segments.map((seg, i) => (
          <SegmentRow
            key={seg.id}
            cue={cue}
            seg={seg}
            index={i}
            timing={timing}
            active={activeSegmentId === seg.id}
            handlers={handlers}
            timeMs={timeMs}
          />
        ))}
      </div>

      <div className="wt-issues" data-testid="wt-issues">
        {issues.length === 0 ? (
          <span className="wt-ok">✓ 词片覆盖原文一次；词区间严格正时长、按序不交叠、全部位于父句 [{cue.startMs},{cue.endMs})；静默间隙不高亮。</span>
        ) : (
          issues.map((iss, i) => (
            <span key={i} className="wt-issue" data-testid="wt-issue">
              {iss.message}
            </span>
          ))
        )}
        {!allTimed && <span className="wt-issue">仍有词片未计时；未解决映射不会发布（导出被阻止）。</span>}
      </div>
    </div>
  );
}
