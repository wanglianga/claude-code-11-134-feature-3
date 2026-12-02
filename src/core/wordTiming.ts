/**
 * 逐词计时（卡拉OK）领域逻辑（纯函数，与 React/DOM 解耦）。
 *
 * 设计要点（严格对应题目）：
 *  - 原文按完整字素边界切成有序词片：word（可高亮）与 space（显式空白段，永不高亮）；
 *    空格也可以并入某条词片（合并相邻词时吸收中间空白）。所有词片字素区间首尾相接，
 *    拼接后与原文逐字素相等——原文恰好被覆盖一次。
 *  - 每个词有严格正时长的整数毫秒半开区间，按词序互不交叠，允许静默间隙，
 *    全部位于父字幕 [startMs, endMs) 内；媒体时刻只高亮实际命中的词，间隙不亮任何词。
 *  - 两种等价表示：逐片显式区间（可留空档，拖动需核相邻关系）与递增边界数组
 *    （共享边界，派生区间；空档必须是带身份的独立无高亮空白段，不能伸长相邻词填沉默）。
 *  - 词拆分要求用户给新的严格内部时刻；合并相邻词若中间有静默，保留为词内部停顿标记，
 *    不伪造全程连续高亮。
 *  - 文字变更后只复用「身份与文本均未变」且位置一致的词片；变化范围重新分词并计时，
 *    状态置 pending；重复同词不按文字相同自动继承另一处时标。未解决映射不发布。
 */
import type { Cue, Ms, WordSegment, WordTiming, WordTimingIssue, WordPauseMark } from './types';
import { segmentGraphemes } from './grapheme';
import { uid } from './uid';

export interface WordOpResult {
  ok: boolean;
  timing?: WordTiming;
  error?: string;
}

function isWhitespaceGrapheme(g: string): boolean {
  return /\s/u.test(g);
}

function freshId(): string {
  return uid('wseg');
}

/** 把原文按字素边界切为 word/space 词片（空白字素合并为单个空白段）；新词全部未计时。 */
export function tokenizeWords(text: string, cueId: string): WordTiming {
  const graphemes = segmentGraphemes(text);
  const segments: WordSegment[] = [];
  let i = 0;
  while (i < graphemes.length) {
    const start = i;
    const space = isWhitespaceGrapheme(graphemes[i]);
    while (i < graphemes.length && isWhitespaceGrapheme(graphemes[i]) === space) i += 1;
    const piece = graphemes.slice(start, i);
    segments.push({
      id: freshId(),
      kind: space ? 'space' : 'word',
      text: piece.join(''),
      graphemeStart: start,
      graphemeEnd: i,
      startMs: 0,
      endMs: 0,
      // 空白段无需计时即可存在；词必须显式计时后才参与高亮/发布
      timed: space,
    });
  }
  const hasWord = segments.some((s) => s.kind === 'word');
  return {
    cueId,
    segments,
    status: hasWord ? 'pending' : 'resolved',
    pendingRange: hasWord ? { graphemeStart: 0, graphemeEnd: graphemes.length } : undefined,
  };
}

/** 结构校验：字素区间首尾相接、覆盖原文恰好一次（与时间无关）。 */
export function assertTextCoverage(timing: WordTiming, text: string): WordTimingIssue[] {
  const issues: WordTimingIssue[] = [];
  const graphemes = segmentGraphemes(text);
  let cursor = 0;
  for (const seg of timing.segments) {
    if (seg.graphemeStart !== cursor) {
      issues.push({ code: 'coverage', message: `词片「${seg.text}」字素区间不连续（期望起点 ${cursor}，实际 ${seg.graphemeStart}）`, segmentId: seg.id });
      return issues;
    }
    const expected = graphemes.slice(seg.graphemeStart, seg.graphemeEnd).join('');
    if (expected !== seg.text) {
      issues.push({ code: 'coverage', message: `词片「${seg.text}」文本与字素区间切片不一致`, segmentId: seg.id });
      return issues;
    }
    cursor = seg.graphemeEnd;
  }
  if (cursor !== graphemes.length) {
    issues.push({ code: 'coverage', message: `词片只覆盖到字素 ${cursor}/${graphemes.length}，原文未被完整覆盖` });
  }
  const joined = timing.segments.map((s) => s.text).join('');
  if (joined !== text) {
    issues.push({ code: 'coverage', message: '词片拼接结果与原文不一致' });
  }
  return issues;
}

/**
 * 完整校验：结构覆盖 + 整数毫秒 + 父句范围 + 词严格正时长 + 相邻不交叠 + 停顿标记。
 * pending/未计时词片单独报告；未解决前不允许发布。
 */
export function validateWordTiming(timing: WordTiming, parentStart: Ms, parentEnd: Ms): WordTimingIssue[] {
  const issues: WordTimingIssue[] = [];
  if (timing.status === 'pending') {
    issues.push({ code: 'pending', message: '存在待重新分词/计时的区域，全部词片重新计时前不可发布' });
  }
  for (const seg of timing.segments) {
    if (seg.kind === 'word' && !seg.timed) {
      issues.push({ code: 'untimed', message: `词「${seg.text}」尚未计时`, segmentId: seg.id });
      continue;
    }
    if (!Number.isInteger(seg.startMs) || !Number.isInteger(seg.endMs)) {
      issues.push({ code: 'not-integer', message: `词片「${seg.text}」区间必须是整数毫秒`, segmentId: seg.id });
      continue;
    }
    if (seg.startMs < parentStart || seg.endMs > parentEnd) {
      issues.push({
        code: 'out-of-parent',
        message: `词片「${seg.text}」[${seg.startMs},${seg.endMs}) 超出父字幕 [${parentStart},${parentEnd})`,
        segmentId: seg.id,
      });
    }
    if (seg.kind === 'word') {
      if (seg.endMs <= seg.startMs) {
        issues.push({ code: 'word-zero-duration', message: `词「${seg.text}」必须有严格正时长`, segmentId: seg.id });
      }
    } else if (seg.endMs < seg.startMs) {
      issues.push({ code: 'word-zero-duration', message: `空白段「${seg.text}」出点不能早于入点`, segmentId: seg.id });
    }
    for (const p of seg.pauses ?? []) {
      if (!Number.isInteger(p.startMs) || !Number.isInteger(p.endMs) || p.endMs <= p.startMs) {
        issues.push({ code: 'word-zero-duration', message: `词「${seg.text}」内部停顿标记不合法`, segmentId: seg.id });
      } else if (p.startMs < seg.startMs || p.endMs > seg.endMs) {
        issues.push({ code: 'out-of-parent', message: `词「${seg.text}」内部停顿超出词区间`, segmentId: seg.id });
      }
    }
  }
  // 相邻词片按序不交叠（允许静默间隙：prev.end <= next.start）
  for (let i = 1; i < timing.segments.length; i += 1) {
    const prev = timing.segments[i - 1];
    const cur = timing.segments[i];
    if (!prev.timed || !cur.timed) continue;
    if (cur.startMs < prev.endMs) {
      issues.push({
        code: 'overlap',
        message: `词片「${prev.text}」与「${cur.text}」时间交叠（${prev.endMs} > ${cur.startMs}）`,
        segmentId: cur.id,
      });
    }
  }
  return issues;
}

/** 可发布：结构覆盖完整、无 pending/未计时、无任何时间校验问题。 */
export function isWordTimingPublishable(timing: WordTiming, parentStart: Ms, parentEnd: Ms): boolean {
  return validateWordTiming(timing, parentStart, parentEnd).length === 0;
}

/** 媒体时刻命中的词（半开区间 + 停顿标记内不高亮）；空白段、未计时词、静默间隙均返回 null。 */
export function highlightedSegmentAt(timing: WordTiming, tMs: Ms): WordSegment | null {
  for (const seg of timing.segments) {
    if (seg.kind !== 'word' || !seg.timed) continue;
    if (seg.startMs <= tMs && tMs < seg.endMs) {
      for (const p of seg.pauses ?? []) {
        if (p.startMs <= tMs && tMs < p.endMs) return null;
      }
      return seg;
    }
  }
  return null;
}

/** 取出共享边界数组 [B0..Bn]（B0=首片入点，Bi=第 i 片出点）；非连续或未计时时返回 null。 */
export function getBoundaryArray(timing: WordTiming): Ms[] | null {
  if (timing.segments.length === 0) return [];
  const bounds: Ms[] = [timing.segments[0].startMs];
  for (let i = 0; i < timing.segments.length; i += 1) {
    const seg = timing.segments[i];
    if (!seg.timed) return null;
    if (i > 0 && seg.startMs !== timing.segments[i - 1].endMs) return null;
    bounds.push(seg.endMs);
  }
  return bounds;
}

/**
 * 以递增边界数组派生全部词片区间（共享边界表示）。
 * 要求长度 = 词片数 + 1、整数严格递增、整体位于父句内；派生后所有词片连续、
 * 静默由中间的空白段承担（独立身份、无高亮），词不可能零时长。
 */
export function applyBoundaryArray(timing: WordTiming, boundaries: Ms[], parentStart: Ms, parentEnd: Ms): WordOpResult {
  const n = timing.segments.length;
  if (n === 0) return { ok: false, error: '该句没有词片' };
  if (!Array.isArray(boundaries) || boundaries.length !== n + 1) {
    return { ok: false, error: `边界数组长度必须为 ${n + 1}（词片数 ${n} + 1）` };
  }
  if (boundaries.some((b) => !Number.isInteger(b))) return { ok: false, error: '边界必须全部为整数毫秒' };
  for (let i = 1; i < boundaries.length; i += 1) {
    if (!(boundaries[i] > boundaries[i - 1])) return { ok: false, error: '边界数组必须严格递增（不能有零时长词片）' };
  }
  if (boundaries[0] < parentStart || boundaries[n] > parentEnd) {
    return { ok: false, error: `边界必须位于父字幕 [${parentStart},${parentEnd}) 内` };
  }
  const segments = timing.segments.map((seg, i) => ({
    ...seg,
    startMs: boundaries[i],
    endMs: boundaries[i + 1],
    timed: true,
    pauses: undefined,
  }));
  const next: WordTiming = { cueId: timing.cueId, segments, status: 'resolved', pendingRange: undefined };
  const issues = validateWordTiming(next, parentStart, parentEnd);
  if (issues.length > 0) return { ok: false, error: issues[0].message };
  return { ok: true, timing: next };
}

/**
 * 显式编辑单个词片区间（可在词间留静默空档；不联动邻居，因此必须核相邻关系）。
 * 词要求严格正时长且不与已计时邻居交叠；空白段允许零时长。
 */
export function setSegmentRange(
  timing: WordTiming,
  segmentId: string,
  patch: { startMs?: Ms; endMs?: Ms },
  parentStart: Ms,
  parentEnd: Ms,
): WordOpResult {
  const idx = timing.segments.findIndex((s) => s.id === segmentId);
  if (idx < 0) return { ok: false, error: '未找到要编辑的词片' };
  const seg = timing.segments[idx];
  const start = patch.startMs ?? seg.startMs;
  const end = patch.endMs ?? seg.endMs;
  if (!Number.isInteger(start) || !Number.isInteger(end)) return { ok: false, error: '区间必须是整数毫秒' };
  if (start < parentStart || end > parentEnd) {
    return { ok: false, error: `区间必须位于父字幕 [${parentStart},${parentEnd}) 内` };
  }
  if (seg.kind === 'word' && end <= start) return { ok: false, error: '词必须有严格正时长' };
  if (seg.kind === 'space' && end < start) return { ok: false, error: '空白段出点不能早于入点' };
  const prev = timing.segments[idx - 1];
  const next = timing.segments[idx + 1];
  if (prev?.timed && start < prev.endMs) return { ok: false, error: `与前一词片「${prev.text}」交叠（不能早于其出点 ${prev.endMs}ms）` };
  if (next?.timed && next.startMs < end) return { ok: false, error: `与后一词片「${next.text}」交叠（不能晚于其入点 ${next.startMs}ms）` };

  const segments = timing.segments.map((s) =>
    s.id === segmentId ? { ...s, startMs: start, endMs: end, timed: true } : s,
  );
  const nextTiming: WordTiming = {
    ...timing,
    segments,
    status: timing.segments.every((s) => (s.id === segmentId ? true : s.timed)) ? 'resolved' : timing.status,
    pendingRange: timing.segments.every((s) => (s.id === segmentId ? true : s.timed)) ? undefined : timing.pendingRange,
  };
  return { ok: true, timing: nextTiming };
}

/**
 * 拖动共享边界（第 boundaryIndex 条边界，0..segments.length）。
 * 内部边界同时更新左片出点与右片入点，维持连续性；任一侧为词时必须保持其严格正时长。
 * 首尾边界夹紧到父句范围。静默始终由空白段本身承担，绝不伸长相邻词填补。
 */
export function moveSharedBoundary(
  timing: WordTiming,
  boundaryIndex: number,
  newMsRaw: Ms,
  parentStart: Ms,
  parentEnd: Ms,
): WordOpResult {
  const segs = timing.segments;
  const n = segs.length;
  if (n === 0 || !Number.isInteger(boundaryIndex) || boundaryIndex < 0 || boundaryIndex > n) {
    return { ok: false, error: '非法边界索引' };
  }
  if (!Number.isInteger(newMsRaw)) return { ok: false, error: '边界必须是整数毫秒' };
  const newMs = Math.min(Math.max(newMsRaw, parentStart), parentEnd);

  const lower = boundaryIndex === 0 ? parentStart : segs[boundaryIndex - 1].startMs;
  const upper = boundaryIndex === n ? parentEnd : segs[boundaryIndex].endMs;
  // 相邻词片需要严格正时长；空白段允许被压到零长度
  const leftSeg = boundaryIndex > 0 ? segs[boundaryIndex - 1] : undefined;
  const rightSeg = boundaryIndex < n ? segs[boundaryIndex] : undefined;
  let minMs = lower;
  let maxMs = upper;
  if (leftSeg?.kind === 'word') minMs = lower + 1;
  if (rightSeg?.kind === 'word') maxMs = upper - 1;
  if (newMs < minMs) return { ok: false, error: `边界不能早于 ${minMs}ms（相邻词需保持严格正时长）` };
  if (newMs > maxMs) return { ok: false, error: `边界不能晚于 ${maxMs}ms（相邻词需保持严格正时长）` };

  const segments = segs.map((seg, i) => {
    let copy = seg;
    if (i === boundaryIndex - 1) copy = { ...copy, endMs: newMs, timed: true };
    if (i === boundaryIndex) copy = { ...copy, startMs: newMs, timed: true };
    return copy;
  });
  const allTimed = segments.every((s) => s.timed);
  const next: WordTiming = {
    ...timing,
    segments,
    status: allTimed ? 'resolved' : timing.status,
    pendingRange: allTimed ? undefined : timing.pendingRange,
  };
  const issues = validateWordTiming(next, parentStart, parentEnd);
  if (issues.length > 0) return { ok: false, error: issues[0].message };
  return { ok: true, timing: next };
}

/**
 * 拆分一个词：用户必须给出严格内部字素边界与严格内部整数毫秒时刻。
 * 左片保留原 id（稳定身份），右片取新 id；两片在拆分时刻连续、均为已计时词。
 */
export function splitWordSegment(
  timing: WordTiming,
  segmentId: string,
  graphemeOffset: number,
  splitMs: Ms,
  parentStart: Ms,
  parentEnd: Ms,
): WordOpResult {
  const idx = timing.segments.findIndex((s) => s.id === segmentId);
  if (idx < 0) return { ok: false, error: '未找到要拆分的词片' };
  const seg = timing.segments[idx];
  if (seg.kind !== 'word') return { ok: false, error: '只能拆分词，空白段不可拆分' };
  if (!seg.timed) return { ok: false, error: '该词尚未计时，请先给定区间再拆分' };
  const len = seg.graphemeEnd - seg.graphemeStart;
  if (!Number.isInteger(graphemeOffset) || graphemeOffset <= 0 || graphemeOffset >= len) {
    return { ok: false, error: `拆分位置必须是严格内部字素边界（1..${Math.max(0, len - 1)}）` };
  }
  if (!Number.isInteger(splitMs) || !(seg.startMs < splitMs && splitMs < seg.endMs)) {
    return { ok: false, error: `拆分时刻必须严格位于 ${seg.startMs}ms 与 ${seg.endMs}ms 之间` };
  }
  if (splitMs < parentStart || splitMs >= parentEnd) return { ok: false, error: '拆分时刻超出父字幕范围' };
  const allGraphemes = segmentGraphemes(seg.text);
  const leftText = allGraphemes.slice(0, graphemeOffset).join('');
  const rightText = allGraphemes.slice(graphemeOffset).join('');
  const mid = seg.graphemeStart + graphemeOffset;
  const left: WordSegment = { ...seg, text: leftText, graphemeEnd: mid, endMs: splitMs, pauses: undefined };
  const right: WordSegment = {
    id: freshId(),
    kind: 'word',
    text: rightText,
    graphemeStart: mid,
    graphemeEnd: seg.graphemeEnd,
    startMs: splitMs,
    endMs: seg.endMs,
    timed: true,
  };
  const segments = [...timing.segments.slice(0, idx), left, right, ...timing.segments.slice(idx + 1)];
  const next: WordTiming = { ...timing, segments };
  const issues = validateWordTiming(next, parentStart, parentEnd);
  if (issues.length > 0) return { ok: false, error: issues[0].message };
  return { ok: true, timing: next };
}

/**
 * 合并两个相邻词（中间至多隔一个空白段）。
 * 中间空白被吸收进合并词片（空格属于该片）；若两词间存在静默间隙，
 * 记为词内部停顿标记，命中停顿时不高亮，绝不伪造成全程连续高亮。
 * 保留前词 id，后词身份消失。
 */
export function mergeAdjacentWords(timing: WordTiming, firstId: string, secondId: string): WordOpResult {
  const i1 = timing.segments.findIndex((s) => s.id === firstId);
  const i2 = timing.segments.findIndex((s) => s.id === secondId);
  if (i1 < 0 || i2 < 0) return { ok: false, error: '未找到要合并的词片' };
  const lo = Math.min(i1, i2);
  const hi = Math.max(i1, i2);
  const first = timing.segments[lo];
  const second = timing.segments[hi];
  if (first.kind !== 'word' || second.kind !== 'word') return { ok: false, error: '只能合并两个词' };
  const between = timing.segments.slice(lo + 1, hi);
  if (between.length > 1 || (between.length === 1 && between[0].kind !== 'space')) {
    return { ok: false, error: '只能合并相邻词（中间只允许有一个空白段）' };
  }
  if (!first.timed || !second.timed) return { ok: false, error: '两个词都完成计时后才能合并' };

  const pauses: WordPauseMark[] = [...(first.pauses ?? []), ...(second.pauses ?? [])];
  if (first.endMs < second.startMs) {
    // 存在静默：保留为内部停顿标记（含中间空白段所占时间）
    pauses.push({ startMs: first.endMs, endMs: second.startMs });
  } else if (second.startMs < first.endMs) {
    return { ok: false, error: '两个词时间交叠，无法合并' };
  }
  const merged: WordSegment = {
    id: first.id,
    kind: 'word',
    text: first.text + between.map((s) => s.text).join('') + second.text,
    graphemeStart: first.graphemeStart,
    graphemeEnd: second.graphemeEnd,
    startMs: first.startMs,
    endMs: second.endMs,
    timed: true,
    pauses: pauses.length > 0 ? pauses : undefined,
  };
  const segments = [...timing.segments.slice(0, lo), merged, ...timing.segments.slice(hi + 1)];
  const next: WordTiming = { ...timing, segments, status: 'resolved', pendingRange: undefined };
  return { ok: true, timing: next };
}

/**
 * 文字变更后的身份复用：
 * 仅当词片「身份与文本均未变」且仍处在相同的前后缀位置时复用其时标；
 * 中间变化区域重新分词为未计时词片并置 pending。重复同词不会从别处继承时标。
 */
export function retimeForTextChange(timing: WordTiming, newText: string, parentStart: Ms): WordTiming {
  const newGraphemes = segmentGraphemes(newText);
  const oldSegments = timing.segments;

  // 前缀：按顺序逐片比较原文切片
  let prefixSegs = 0;
  let prefixG = 0;
  while (prefixSegs < oldSegments.length) {
    const seg = oldSegments[prefixSegs];
    const slice = newGraphemes.slice(prefixG, prefixG + (seg.graphemeEnd - seg.graphemeStart)).join('');
    if (slice !== seg.text) break;
    prefixG += seg.graphemeEnd - seg.graphemeStart;
    prefixSegs += 1;
  }

  // 后缀：倒序逐片比较，且不得与前缀区域重叠
  let suffixSegs = 0;
  let suffixG = newGraphemes.length;
  while (suffixSegs < oldSegments.length - prefixSegs) {
    const seg = oldSegments[oldSegments.length - 1 - suffixSegs];
    const len = seg.graphemeEnd - seg.graphemeStart;
    if (suffixG - len < prefixG) break;
    const slice = newGraphemes.slice(suffixG - len, suffixG).join('');
    if (slice !== seg.text) break;
    suffixG -= len;
    suffixSegs += 1;
  }

  // 前缀词片：字素坐标未变，原样保留身份与时标
  const kept: WordSegment[] = [];
  for (let i = 0; i < prefixSegs; i += 1) {
    kept.push({ ...oldSegments[i] });
  }
  // 中间变化区域：重新分词，全新身份、未计时
  const middleText = newGraphemes.slice(prefixG, suffixG).join('');
  const middle = tokenizeWords(middleText, timing.cueId);
  let cursor = prefixG;
  const middleSegs: WordSegment[] = middle.segments.map((seg) => {
    const shifted: WordSegment = {
      ...seg,
      graphemeStart: seg.graphemeStart + cursor,
      graphemeEnd: seg.graphemeEnd + cursor,
      startMs: parentStart,
      endMs: parentStart,
    };
    cursor = shifted.graphemeEnd;
    return shifted;
  });
  // 后缀词片：字素索引平移到新文本坐标，身份与时标保留
  const suffixKept: WordSegment[] = [];
  let suffixCursor = suffixG;
  for (let k = 0; k < suffixSegs; k += 1) {
    const seg = oldSegments[oldSegments.length - suffixSegs + k];
    const len = seg.graphemeEnd - seg.graphemeStart;
    suffixKept.push({ ...seg, graphemeStart: suffixCursor, graphemeEnd: suffixCursor + len });
    suffixCursor += len;
  }

  const segments = [...kept, ...middleSegs, ...suffixKept];
  const changed = middleSegs.length > 0;
  const pendingEnd = suffixKept.length > 0 ? suffixKept[0].graphemeStart : newGraphemes.length;
  const next: WordTiming = {
    cueId: timing.cueId,
    segments,
    status: changed ? 'pending' : 'resolved',
    pendingRange: changed ? { graphemeStart: prefixG, graphemeEnd: pendingEnd } : undefined,
  };
  // 防御：覆盖必须完整
  const issues = assertTextCoverage(next, newText);
  if (issues.length > 0) {
    // 理论不可达：退化为整句重新分词
    return tokenizeWords(newText, timing.cueId);
  }
  return next;
}

/** 整句平移（拖动）：词片与停顿标记整体等距偏移，相对关系完全不变。 */
export function shiftWordTiming(timing: WordTiming, deltaMs: Ms): WordTiming {
  if (deltaMs === 0) return timing;
  return {
    ...timing,
    segments: timing.segments.map((seg) => ({
      ...seg,
      startMs: seg.startMs + deltaMs,
      endMs: seg.endMs + deltaMs,
      pauses: seg.pauses?.map((p) => ({ startMs: p.startMs + deltaMs, endMs: p.endMs + deltaMs })),
    })),
  };
}

/**
 * 父句入/出点变化后把词片夹紧到新父句范围：
 * 完全落到范围外的词片变为未计时；被裁剪的词片若失去正时长也变为未计时；
 * 任何裁剪都令整句进入 pending——未解决映射不发布。
 */
export function clampTimingToParent(timing: WordTiming, parentStart: Ms, parentEnd: Ms): WordTiming {
  let degraded = false;
  const segments = timing.segments.map((seg) => {
    if (seg.kind === 'space') {
      const start = Math.min(Math.max(seg.startMs, parentStart), parentEnd);
      const end = Math.min(Math.max(seg.endMs, parentStart), parentEnd);
      return { ...seg, startMs: Math.min(start, end), endMs: Math.max(start, end) };
    }
    if (!seg.timed) return seg;
    if (seg.endMs <= parentStart || seg.startMs >= parentEnd) {
      degraded = true;
      return { ...seg, timed: false, startMs: parentStart, endMs: parentStart, pauses: undefined };
    }
    const start = Math.max(seg.startMs, parentStart);
    const end = Math.min(seg.endMs, parentEnd);
    if (end <= start) {
      degraded = true;
      return { ...seg, timed: false, startMs: parentStart, endMs: parentStart, pauses: undefined };
    }
    const pauses = (seg.pauses ?? [])
      .map((p) => ({ startMs: Math.max(p.startMs, start), endMs: Math.min(p.endMs, end) }))
      .filter((p) => p.endMs > p.startMs);
    if (start !== seg.startMs || end !== seg.endMs) degraded = true;
    return { ...seg, startMs: start, endMs: end, pauses: pauses.length > 0 ? pauses : undefined };
  });
  if (!degraded) return timing;
  const total = segments.reduce((m, s) => Math.max(m, s.graphemeEnd), 0);
  return {
    ...timing,
    segments,
    status: 'pending',
    pendingRange: { graphemeStart: 0, graphemeEnd: total },
  };
}

/**
 * 父句在字素边界 g、时刻 splitMs 拆分时，把逐词计时切成左右两份。
 * 拆分点可能落在某个多字词片内部：该词片按同一字素边界切成两半
 * （左半保留 id，右半取新 id），时间上跨过 splitMs 的一半被裁剪并标记待重新计时。
 */
export function splitTimingForCueSplit(
  timing: WordTiming,
  graphemeIndex: number,
  splitMs: Ms,
  leftCueId: string,
  rightCueId: string,
): { left: WordTiming; right: WordTiming } {
  const leftSegs: WordSegment[] = [];
  const rightSegs: WordSegment[] = [];

  for (const seg of timing.segments) {
    if (seg.graphemeEnd <= graphemeIndex) {
      leftSegs.push({ ...seg });
      continue;
    }
    if (seg.graphemeStart >= graphemeIndex) {
      rightSegs.push({
        ...seg,
        graphemeStart: seg.graphemeStart - graphemeIndex,
        graphemeEnd: seg.graphemeEnd - graphemeIndex,
      });
      continue;
    }
    // 拆分点落在词片内部：按字素切成两半
    const offset = graphemeIndex - seg.graphemeStart;
    const chars = segmentGraphemes(seg.text);
    const leftText = chars.slice(0, offset).join('');
    const rightText = chars.slice(offset).join('');
    const mid = graphemeIndex;
    leftSegs.push({ ...seg, text: leftText, graphemeEnd: mid });
    rightSegs.push({
      ...seg,
      id: freshId(),
      text: rightText,
      graphemeStart: 0,
      graphemeEnd: seg.graphemeEnd - mid,
    });
  }

  const build = (segs: WordSegment[], cueId: string, isLeft: boolean): WordTiming => {
    let pending = false;
    const out = segs.map((seg) => {
      if (seg.kind === 'space') return { ...seg };
      if (!seg.timed) {
        pending = true;
        return { ...seg };
      }
      if (isLeft) {
        if (seg.endMs > splitMs) {
          pending = true;
          if (seg.startMs >= splitMs) return { ...seg, timed: false, startMs: splitMs, endMs: splitMs, pauses: undefined };
          return { ...seg, endMs: splitMs, timed: seg.endMs - splitMs > 0 ? true : false, pauses: undefined };
        }
        return { ...seg };
      }
      if (seg.startMs < splitMs) {
        pending = true;
        if (seg.endMs <= splitMs) return { ...seg, timed: false, startMs: splitMs, endMs: splitMs, pauses: undefined };
        return { ...seg, startMs: splitMs, timed: true, pauses: undefined };
      }
      return { ...seg };
    });
    const total = out.reduce((m, s) => Math.max(m, s.graphemeEnd), 0);
    return {
      cueId,
      segments: out,
      status: pending || timing.status === 'pending' ? 'pending' : 'resolved',
      pendingRange: pending ? { graphemeStart: 0, graphemeEnd: total } : timing.pendingRange,
    };
  };
  return {
    left: build(leftSegs, leftCueId, true),
    right: build(rightSegs, rightCueId, false),
  };
}

/**
 * 两句合并为一句时合并逐词计时：两段词片保留各自身份与绝对时标，
 * 接缝处的硬换行 '\n' 建为带身份的显式空白段（零时长，无高亮）。
 * 任一侧未解决则合并结果仍为 pending。
 */
export function mergeTimingForCueMerge(
  left: WordTiming | undefined,
  right: WordTiming | undefined,
  newlineGraphemeIndex: number,
  mergedCueId: string,
): WordTiming | undefined {
  if (!left && !right) return undefined;
  const leftSegs = (left?.segments ?? []).map((s) => ({ ...s }));
  const rightSegs = (right?.segments ?? []).map((s) => ({
    ...s,
    graphemeStart: s.graphemeStart + newlineGraphemeIndex + 1,
    graphemeEnd: s.graphemeEnd + newlineGraphemeIndex + 1,
  }));
  const newlineSeg: WordSegment = {
    id: freshId(),
    kind: 'space',
    text: '\n',
    graphemeStart: newlineGraphemeIndex,
    graphemeEnd: newlineGraphemeIndex + 1,
    startMs: 0,
    endMs: 0,
    timed: true,
  };
  const segments = [...leftSegs, newlineSeg, ...rightSegs];
  const pending = left?.status === 'pending' || right?.status === 'pending' || segments.some((s) => s.kind === 'word' && !s.timed);
  const total = segments.reduce((m, s) => Math.max(m, s.graphemeEnd), 0);
  return {
    cueId: mergedCueId,
    segments,
    status: pending ? 'pending' : 'resolved',
    pendingRange: pending ? { graphemeStart: 0, graphemeEnd: total } : undefined,
  };
}

/** 导出用：只暴露发布所需字段；调用方应先通过 isWordTimingPublishable 校验。 */
export function wordTimingForExport(timing: WordTiming): {
  status: WordTiming['status'];
  segments: Array<{
    id: string;
    kind: WordSegment['kind'];
    text: string;
    graphemeStart: number;
    graphemeEnd: number;
    startMs: Ms;
    endMs: Ms;
    durationMs: Ms;
    timed: boolean;
    pauses?: WordPauseMark[];
  }>;
} {
  return {
    status: timing.status,
    segments: timing.segments.map((s) => ({
      id: s.id,
      kind: s.kind,
      text: s.text,
      graphemeStart: s.graphemeStart,
      graphemeEnd: s.graphemeEnd,
      startMs: s.startMs,
      endMs: s.endMs,
      durationMs: Math.max(0, s.endMs - s.startMs),
      timed: s.timed,
      ...(s.pauses ? { pauses: s.pauses.map((p) => ({ ...p })) } : {}),
    })),
  };
}

/** 取一条字幕的逐词计时（不存在则 undefined）。 */
export function getCueTiming(cue: Cue): WordTiming | undefined {
  return cue.wordTiming;
}
