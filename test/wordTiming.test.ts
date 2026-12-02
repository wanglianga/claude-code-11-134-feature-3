import { describe, expect, it } from 'vitest';
import {
  applyBoundaryArray,
  assertTextCoverage,
  clampTimingToParent,
  getBoundaryArray,
  highlightedSegmentAt,
  isWordTimingPublishable,
  mergeAdjacentWords,
  mergeTimingForCueMerge,
  moveSharedBoundary,
  retimeForTextChange,
  setSegmentRange,
  shiftWordTiming,
  splitTimingForCueSplit,
  splitWordSegment,
  tokenizeWords,
  validateWordTiming,
  wordTimingForExport,
} from '../src/core/wordTiming';
import { editCueTimes, mergeCues, splitCue } from '../src/core/cues';
import { buildExportPackage } from '../src/core/exportPackage';
import { layoutCue } from '../src/core/layout';
import { createKaraokeSampleDoc, KARAOKE_CUE_ID } from '../src/core/sample';
import type { Cue, WordTiming } from '../src/core/types';

function timingOf(doc: ReturnType<typeof createKaraokeSampleDoc>): WordTiming {
  return doc.cues[0].wordTiming!;
}

describe('分词与覆盖（字素边界、空格成段、原文恰好覆盖一次）', () => {
  it('按字素边界切出 word/space 词片，拼接等于原文，初始为 pending', () => {
    const t = tokenizeWords('A B', 'c1');
    expect(t.segments.map((s) => [s.kind, s.text])).toEqual([
      ['word', 'A'],
      ['space', ' '],
      ['word', 'B'],
    ]);
    expect(t.status).toBe('pending');
    expect(assertTextCoverage(t, 'A B')).toEqual([]);
    expect(t.segments[0].timed).toBe(false);
    expect(t.segments[1].timed).toBe(true); // 空白段无需计时
  });

  it('连续空白合并为单个空白段；硬换行也是空白段', () => {
    const t = tokenizeWords('x  \ny', 'c1');
    expect(t.segments.map((s) => s.kind)).toEqual(['word', 'space', 'word']);
    expect(t.segments[1].text).toBe('  \n');
    expect(assertTextCoverage(t, 'x  \ny')).toEqual([]);
  });

  it('组合字符簇不被拆开：café 分词后 é 整体在一个词片内', () => {
    const t = tokenizeWords('café 世界', 'c1');
    expect(t.segments[0].text).toBe('café');
    expect(t.segments[0].graphemeEnd - t.segments[0].graphemeStart).toBe(4);
    expect(assertTextCoverage(t, 'café 世界')).toEqual([]);
  });

  it('纯空白/空文本的分词结构可发布（无词需计时）', () => {
    const t = tokenizeWords('   ', 'c1');
    expect(t.status).toBe('resolved');
    expect(isWordTimingPublishable(t, 0, 1000)).toBe(true);
  });
});

describe('规范夹具：整句[0,2000) A[0,500) 静默[500,800) B[800,1600)', () => {
  it('示例工程内建词片与区间且可发布', () => {
    const doc = createKaraokeSampleDoc();
    const t = timingOf(doc);
    expect(t.status).toBe('resolved');
    expect(t.segments.map((s) => [s.kind, s.startMs, s.endMs])).toEqual([
      ['word', 0, 500],
      ['space', 500, 800],
      ['word', 800, 1600],
    ]);
    expect(validateWordTiming(t, 0, 2000)).toEqual([]);
    expect(isWordTimingPublishable(t, 0, 2000)).toBe(true);
  });

  it('媒体时刻只高亮命中词：t=500/700 无高亮，t=800 亮 B', () => {
    const t = timingOf(createKaraokeSampleDoc());
    expect(highlightedSegmentAt(t, 499)?.text).toBe('A');
    expect(highlightedSegmentAt(t, 500)).toBeNull(); // A 出点（半开）+ 静默开始
    expect(highlightedSegmentAt(t, 700)).toBeNull(); // 静默间隙不亮任何词
    expect(highlightedSegmentAt(t, 799)).toBeNull();
    expect(highlightedSegmentAt(t, 800)?.text).toBe('B'); // B 入点精确命中
    expect(highlightedSegmentAt(t, 1599)?.text).toBe('B');
    expect(highlightedSegmentAt(t, 1600)).toBeNull(); // 句尾静默
  });

  it('拖动空档右边界到 900：空档=[500,900)，B=[900,1600)（结束保持 1600），仍可发布', () => {
    const t0 = timingOf(createKaraokeSampleDoc());
    const r = moveSharedBoundary(t0, 2, 900, 0, 2000);
    expect(r.ok).toBe(true);
    const t = r.timing!;
    const gap = t.segments[1];
    const b = t.segments[2];
    expect([gap.startMs, gap.endMs]).toEqual([500, 900]); // 空档时长 400
    expect([b.startMs, b.endMs]).toEqual([900, 1600]); // B 结束保持 1600，时长缩为 700
    expect(b.endMs - b.startMs).toBe(700);
    expect(highlightedSegmentAt(t, 700)).toBeNull();
    expect(highlightedSegmentAt(t, 899)).toBeNull();
    expect(highlightedSegmentAt(t, 900)?.text).toBe('B');
    expect(isWordTimingPublishable(t, 0, 2000)).toBe(true);
  });
});

describe('显式区间编辑（可留空档，拖动需核相邻关系）', () => {
  it('合法留空档：词间允许静默，不伸长相邻词', () => {
    const t = timingOf(createKaraokeSampleDoc());
    const r = setSegmentRange(t, t.segments[2].id, { startMs: 900 }, 0, 2000);
    expect(r.ok).toBe(true);
    const next = r.timing!;
    expect(next.segments[1].endMs).toBe(800); // 空档不被自动伸长
    expect(next.segments[2].startMs).toBe(900);
    expect(highlightedSegmentAt(next, 850)).toBeNull();
  });

  it('与相邻词交叠被拒绝', () => {
    const t = timingOf(createKaraokeSampleDoc());
    const r = setSegmentRange(t, t.segments[2].id, { startMs: 400 }, 0, 2000);
    expect(r.ok).toBe(false);
    expect(r.error).toContain('交叠');
  });

  it('超出父句范围、非整数、词零时长均被拒绝；空白段允许零时长', () => {
    const t = timingOf(createKaraokeSampleDoc());
    expect(setSegmentRange(t, t.segments[0].id, { endMs: 2001 }, 0, 2000).ok).toBe(false);
    expect(setSegmentRange(t, t.segments[0].id, { endMs: 0 }, 0, 2000).ok).toBe(false);
    const gap = setSegmentRange(t, t.segments[1].id, { startMs: 600, endMs: 600 }, 0, 2000);
    expect(gap.ok).toBe(true);
    expect(gap.timing!.segments[1].endMs - gap.timing!.segments[1].startMs).toBe(0);
  });

  it('未计时词片不参与高亮且阻止发布', () => {
    const t = tokenizeWords('A B', 'c1');
    expect(highlightedSegmentAt(t, 100)).toBeNull();
    expect(isWordTimingPublishable(t, 0, 2000)).toBe(false);
    expect(validateWordTiming(t, 0, 2000).some((i) => i.code === 'untimed' || i.code === 'pending')).toBe(true);
  });
});

describe('递增边界数组表示', () => {
  it('连续词片可取出边界数组并据此派生区间', () => {
    const t = tokenizeWords('ABC', 'c1'); // 只有一个词片
    const r = applyBoundaryArray(t, [0, 2000], 0, 2000);
    expect(r.ok).toBe(true);
    expect(getBoundaryArray(r.timing!)).toEqual([0, 2000]);
  });

  it('连续词片（含承担静默的空白段）可取出边界数组；显式留空档后返回 null', () => {
    const t = timingOf(createKaraokeSampleDoc());
    // 空白段 [500,800) 本身承担静默：词片在时间上连续，边界数组可用
    expect(getBoundaryArray(t)).toEqual([0, 500, 800, 1600]);
    // 显式把 B 拖到 900：[800,900) 成为无词片承担的空档 → 不可表示为连续边界数组
    const gapped = setSegmentRange(t, t.segments[2].id, { startMs: 900 }, 0, 2000).timing!;
    expect(getBoundaryArray(gapped)).toBeNull();
  });

  it('长度不符、非严格递增、越界、非整数一律拒绝', () => {
    const t = tokenizeWords('A B', 'c1'); // 词/空白/词共 3 片 → 需要 4 个边界
    expect(applyBoundaryArray(t, [0, 1000], 0, 2000).ok).toBe(false);
    expect(applyBoundaryArray(t, [0, 1000, 1000, 2000], 0, 2000).ok).toBe(false); // 零时长
    expect(applyBoundaryArray(t, [0, 1000, 2000, 2001], 0, 2000).ok).toBe(false);
    expect(applyBoundaryArray(t, [0, 1000.5, 1500, 2000], 0, 2000).ok).toBe(false);
    const ok = applyBoundaryArray(t, [0, 600, 1200, 2000], 0, 2000);
    expect(ok.ok).toBe(true);
    expect(ok.timing!.segments.map((s) => [s.startMs, s.endMs])).toEqual([
      [0, 600],
      [600, 1200],
      [1200, 2000],
    ]);
  });
});

describe('共享边界拖动', () => {
  it('内部边界同时更新左片出点与右片入点，词保持严格正时长', () => {
    const t0 = applyBoundaryArray(tokenizeWords('A B', 'c1'), [0, 600, 1200, 2000], 0, 2000).timing!;
    // 拖动空白段/B 之间的边界（索引 2）到 1400
    const r = moveSharedBoundary(t0, 2, 1400, 0, 2000);
    expect(r.ok).toBe(true);
    expect(r.timing!.segments.map((s) => [s.startMs, s.endMs])).toEqual([
      [0, 600],
      [600, 1400],
      [1400, 2000],
    ]);
    // 压到让词零时长 → 拒绝（首词起点边界压到 0；末词入点边界压到其出点）
    expect(moveSharedBoundary(t0, 1, 0, 0, 2000).ok).toBe(false);
    expect(moveSharedBoundary(t0, 2, 2000, 0, 2000).ok).toBe(false);
  });

  it('首尾边界夹紧到父句范围；空白段允许被压到零长度', () => {
    const t0 = applyBoundaryArray(tokenizeWords('A B', 'c1'), [100, 700, 1300, 1900], 0, 2000).timing!;
    const r = moveSharedBoundary(t0, 0, -50, 0, 2000);
    expect(r.ok).toBe(true);
    expect(r.timing!.segments[0].startMs).toBe(0);
    // 空白段（索引 1）两侧边界重合合法
    const r2 = moveSharedBoundary(t0, 1, 1300, 0, 2000);
    expect(r2.ok).toBe(true);
    expect(r2.timing!.segments[1].endMs - r2.timing!.segments[1].startMs).toBe(0);
  });
});

describe('词拆分（用户必须给新的内部时刻 + 字素边界）', () => {
  it('在严格内部时刻与字素边界拆分，左片保留身份', () => {
    const t0 = tokenizeWords('hello', 'c1');
    const r0 = applyBoundaryArray(t0, [0, 1000], 0, 2000);
    const r = splitWordSegment(r0.timing!, r0.timing!.segments[0].id, 2, 400, 0, 2000);
    expect(r.ok).toBe(true);
    const t = r.timing!;
    expect(t.segments.map((s) => s.text)).toEqual(['he', 'llo']);
    expect(t.segments.map((s) => [s.startMs, s.endMs])).toEqual([
      [0, 400],
      [400, 1000],
    ]);
    expect(t.segments[0].id).toBe(r0.timing!.segments[0].id); // 稳定身份
    expect(assertTextCoverage(t, 'hello')).toEqual([]);
  });

  it('拒绝非严格内部时刻或非内部字素边界', () => {
    const t0 = applyBoundaryArray(tokenizeWords('hello', 'c1'), [0, 1000], 0, 2000).timing!;
    const id = t0.segments[0].id;
    expect(splitWordSegment(t0, id, 2, 0, 0, 2000).ok).toBe(false);
    expect(splitWordSegment(t0, id, 2, 1000, 0, 2000).ok).toBe(false);
    expect(splitWordSegment(t0, id, 0, 400, 0, 2000).ok).toBe(false);
    expect(splitWordSegment(t0, id, 5, 400, 0, 2000).ok).toBe(false);
  });

  it('空白段不可拆分；未计时词不可拆分', () => {
    const t = timingOf(createKaraokeSampleDoc());
    expect(splitWordSegment(t, t.segments[1].id, 1, 600, 0, 2000).ok).toBe(false);
    const raw = tokenizeWords('hello', 'c1');
    expect(splitWordSegment(raw, raw.segments[0].id, 2, 400, 0, 2000).ok).toBe(false);
  });
});

describe('词合并（静默保留为内部停顿标记，不伪造连续高亮）', () => {
  it('相邻词（中间隔空白段且有静默）合并：停顿标记保留，停顿时不高亮', () => {
    const t = timingOf(createKaraokeSampleDoc());
    const r = mergeAdjacentWords(t, t.segments[0].id, t.segments[2].id);
    expect(r.ok).toBe(true);
    const merged = r.timing!.segments[0];
    expect(merged.text).toBe('A B');
    expect([merged.startMs, merged.endMs]).toEqual([0, 1600]);
    expect(merged.pauses).toEqual([{ startMs: 500, endMs: 800 }]);
    expect(highlightedSegmentAt(r.timing!, 200)?.id).toBe(merged.id);
    expect(highlightedSegmentAt(r.timing!, 500)).toBeNull();
    expect(highlightedSegmentAt(r.timing!, 700)).toBeNull();
    expect(highlightedSegmentAt(r.timing!, 800)?.id).toBe(merged.id);
    expect(isWordTimingPublishable(r.timing!, 0, 2000)).toBe(true);
  });

  it('时间交叠的词不能合并；不相邻（中间有其他词）不能合并', () => {
    const t0 = applyBoundaryArray(tokenizeWords('A B C', 'c1'), [0, 300, 600, 900, 1200, 1500], 0, 2000).timing!;
    // 首词与末词之间隔了多个词片 → 拒绝
    expect(mergeAdjacentWords(t0, t0.segments[0].id, t0.segments[4].id).ok).toBe(false);
    // 末词入点拖到与前一空白段交叠 → 拒绝
    expect(setSegmentRange(t0, t0.segments[4].id, { startMs: 900 }, 0, 2000).ok).toBe(false);
  });
});

describe('文字变更后的身份复用', () => {
  it('只复用身份与文本均未变且位置一致的词片；变化区域重新分词、置 pending', () => {
    const t = timingOf(createKaraokeSampleDoc()); // A[0,500) ' ' B[800,1600)
    const next = retimeForTextChange(t, 'A C', 0);
    const a = next.segments.find((s) => s.text === 'A')!;
    const c = next.segments.find((s) => s.text === 'C')!;
    expect(a.id).toBe(t.segments[0].id);
    expect([a.startMs, a.endMs]).toEqual([0, 500]); // 时标复用
    expect(c.id).not.toBe(t.segments[2].id); // 新身份
    expect(c.timed).toBe(false); // 待重新计时
    expect(next.status).toBe('pending');
    expect(assertTextCoverage(next, 'A C')).toEqual([]);
  });

  it('后缀词片身份与时标保留，字素索引平移到新坐标', () => {
    const t = timingOf(createKaraokeSampleDoc());
    const next = retimeForTextChange(t, 'XY B', 0);
    const b = next.segments.find((s) => s.text === 'B')!;
    expect(b.id).toBe(t.segments[2].id);
    expect([b.startMs, b.endMs]).toEqual([800, 1600]);
    expect([b.graphemeStart, b.graphemeEnd]).toEqual([3, 4]);
    expect(assertTextCoverage(next, 'XY B')).toEqual([]);
  });

  it('重复同词不按文字相同自动继承另一处时标', () => {
    const t = timingOf(createKaraokeSampleDoc()); // 词 B 在位置 2
    const next = retimeForTextChange(t, 'B X', 0); // 新句首虽为 'B'，但是另一处
    const first = next.segments[0];
    expect(first.text).toBe('B');
    expect(first.id).not.toBe(t.segments[2].id);
    expect(first.timed).toBe(false);
  });

  it('文本完全不变：全部词片原样保留且仍 resolved', () => {
    const t = timingOf(createKaraokeSampleDoc());
    const next = retimeForTextChange(t, 'A B', 0);
    expect(next.segments.map((s) => s.id)).toEqual(t.segments.map((s) => s.id));
    expect(next.status).toBe('resolved');
  });
});

describe('父句缩短、拆分/合并、整句平移的一致性', () => {
  it('父句缩短：部分越界词片被裁剪且整句 pending；完全越界词片变为未计时（未解决不发布）', () => {
    const t = timingOf(createKaraokeSampleDoc());
    // 缩到 [0,1000)：B[800,1600) 被裁剪为 [800,1000)，仍正时长但整句进入 pending
    const clipped = clampTimingToParent(t, 0, 1000);
    expect(clipped.status).toBe('pending');
    expect(clipped.segments[2].timed).toBe(true);
    expect([clipped.segments[2].startMs, clipped.segments[2].endMs]).toEqual([800, 1000]);
    expect(isWordTimingPublishable(clipped, 0, 1000)).toBe(false);
    // 缩到 [0,800)：B 整体落到范围外 → 未计时
    const outside = clampTimingToParent(t, 0, 800);
    expect(outside.status).toBe('pending');
    expect(outside.segments[2].timed).toBe(false);
    expect(isWordTimingPublishable(outside, 0, 800)).toBe(false);
  });

  it('editCueTimes 缩短父句后词时标同步夹紧并阻止发布', () => {
    const doc = createKaraokeSampleDoc();
    const r = editCueTimes(doc.cues, KARAOKE_CUE_ID, { endMs: 1000 }, 5000);
    expect(r.ok).toBe(true);
    const cue = r.cues![0];
    expect(cue.wordTiming!.status).toBe('pending');
    expect(isWordTimingPublishable(cue.wordTiming!, 0, 1000)).toBe(false);
  });

  it('splitCue 沿同一字素边界/时刻切开词时标，跨边界词进入待计时', () => {
    const doc = createKaraokeSampleDoc();
    const r = splitCue(doc.cues, { cueId: KARAOKE_CUE_ID, splitMs: 400, graphemeIndex: 1 });
    expect(r.ok).toBe(true);
    const [left, right] = r.children!;
    expect(left.wordTiming).toBeDefined();
    expect(right.wordTiming).toBeDefined();
    expect(left.wordTiming!.segments[0].endMs).toBe(400);
    expect(assertTextCoverage(left.wordTiming!, left.text)).toEqual([]);
    expect(assertTextCoverage(right.wordTiming!, right.text)).toEqual([]);
    // 左子句的词 A 被裁剪 → pending
    expect(left.wordTiming!.status).toBe('pending');
  });

  it('拆分点落在多字词片内部：该词按字素切成两半，两侧覆盖均完整', () => {
    const t0 = applyBoundaryArray(tokenizeWords('hello', 'c1'), [0, 1000], 0, 2000).timing!;
    const pair = splitTimingForCueSplit(t0, 2, 400, 'L', 'R');
    expect(pair.left.segments.map((s) => s.text)).toEqual(['he']);
    expect(pair.right.segments.map((s) => s.text)).toEqual(['llo']);
    expect(pair.left.segments[0].id).toBe(t0.segments[0].id); // 左半保留身份
    expect(pair.right.segments[0].id).not.toBe(t0.segments[0].id); // 右半新身份
    expect(assertTextCoverage(pair.left, 'he')).toEqual([]);
    expect(assertTextCoverage(pair.right, 'llo')).toEqual([]);
    // 右半跨拆分时刻被裁剪并进入待重新计时
    expect(pair.right.status).toBe('pending');
    expect([pair.right.segments[0].startMs, pair.right.segments[0].endMs]).toEqual([400, 1000]);
  });

  it('mergeCues 保留两段词片身份，接缝换行建成显式空白段', () => {
    const doc = createKaraokeSampleDoc();
    const split = splitCue(doc.cues, { cueId: KARAOKE_CUE_ID, splitMs: 1000, graphemeIndex: 1 });
    const [l, rr] = split.children!;
    const r = mergeCues(split.cues!, l.id, rr.id);
    expect(r.ok).toBe(true);
    const merged = r.cues![0];
    expect(merged.wordTiming).toBeDefined();
    const newline = merged.wordTiming!.segments.find((s) => s.text === '\n');
    expect(newline?.kind).toBe('space');
    expect(assertTextCoverage(merged.wordTiming!, merged.text)).toEqual([]);
  });

  it('整句平移：词片与停顿标记等距偏移，相对关系不变', () => {
    const merged = mergeAdjacentWords(timingOf(createKaraokeSampleDoc()), 'wseg-k-a', 'wseg-k-b').timing!;
    const shifted = shiftWordTiming(merged, 2500);
    expect([shifted.segments[0].startMs, shifted.segments[0].endMs]).toEqual([2500, 4100]);
    expect(shifted.segments[0].pauses).toEqual([{ startMs: 3000, endMs: 3300 }]);
  });

  it('splitTimingForCueSplit / mergeTimingForCueMerge 往返覆盖合并句原文（含接缝换行）', () => {
    const t = timingOf(createKaraokeSampleDoc());
    const pair = splitTimingForCueSplit(t, 1, 1000, 'L', 'R');
    expect(pair.left.segments.every((s) => s.graphemeEnd <= 1)).toBe(true);
    expect(pair.right.segments[0].graphemeStart).toBe(0); // 右句内重新从 0 编号
    const leftLen = pair.left.segments.reduce((m, s) => Math.max(m, s.graphemeEnd), 0);
    const back = mergeTimingForCueMerge(pair.left, pair.right, leftLen, 'M');
    expect(back).toBeTruthy();
    // 与 mergeCues 一致：两段原文以 '\n' 连接（'A' + '\n' + ' B'）
    const mergedText = 'A\n B';
    expect(assertTextCoverage(back!, mergedText)).toEqual([]);
    expect(back!.segments.map((s) => s.text).join('')).toBe(mergedText);
  });
});

describe('导出一致性：未解决映射不发布，词时标进入导出包', () => {
  function layoutsFor(doc: ReturnType<typeof createKaraokeSampleDoc>) {
    const measurer = { measure: (t: string) => t.length * 12 };
    const out: Record<string, ReturnType<typeof layoutCue>> = {};
    for (const cue of doc.cues) out[cue.id] = layoutCue(cue.id, cue.text, doc.settings, 1920, measurer, true);
    return out;
  }

  it('resolved 词时标随包导出且 publishable=true', () => {
    const doc = createKaraokeSampleDoc();
    const pkg = buildExportPackage({ doc, layouts: layoutsFor(doc), fontReady: true });
    expect(pkg.validation.publishable).toBe(true);
    expect(pkg.validation.wordTimingIssueCueIds).toEqual([]);
    const exported = pkg.cues[0].wordTiming!;
    expect(exported.status).toBe('resolved');
    expect(exported.segments.map((s) => [s.kind, s.startMs, s.endMs])).toEqual([
      ['word', 0, 500],
      ['space', 500, 800],
      ['word', 800, 1600],
    ]);
    expect(pkg.wordTimingRule.gapsNeverHighlight).toBe(true);
    expect(pkg.wordTimingRule.speechRecognition).toBe('none');
  });

  it('pending/未计时词片使 publishable=false 并列入 wordTimingIssueCueIds', () => {
    const doc = createKaraokeSampleDoc();
    const cue: Cue = { ...doc.cues[0], wordTiming: tokenizeWords('A B', KARAOKE_CUE_ID) };
    const bad = { ...doc, cues: [cue] };
    const pkg = buildExportPackage({ doc: bad, layouts: layoutsFor(bad), fontReady: true });
    expect(pkg.validation.publishable).toBe(false);
    expect(pkg.validation.wordTimingIssueCueIds).toEqual([KARAOKE_CUE_ID]);
  });

  it('导出结构可 JSON 序列化且含 durationMs/timed/pauses 字段', () => {
    const doc = createKaraokeSampleDoc();
    const merged = mergeAdjacentWords(doc.cues[0].wordTiming!, 'wseg-k-a', 'wseg-k-b').timing!;
    const cue: Cue = { ...doc.cues[0], wordTiming: merged };
    const d2 = { ...doc, cues: [cue] };
    const pkg = buildExportPackage({ doc: d2, layouts: layoutsFor(d2), fontReady: true });
    const reparsed = JSON.parse(JSON.stringify(pkg));
    expect(reparsed.cues[0].wordTiming.segments[0].pauses).toEqual([{ startMs: 500, endMs: 800 }]);
    expect(reparsed.cues[0].wordTiming.segments[0].durationMs).toBe(1600);
    expect(wordTimingForExport(merged).segments[0].timed).toBe(true);
  });
});
