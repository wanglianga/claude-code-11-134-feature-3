/**
 * 字幕工作台核心领域类型。
 * 所有时间一律使用「整数毫秒」；媒体时间来源固定为
 * Math.floor(HTMLMediaElement.currentTime * 1000)。
 */

export type Ms = number;

/** 画幅（字幕 Canvas 的逻辑坐标系比例） */
export type AspectRatioId = '16:9' | '9:16' | '1:1' | '4:3' | '21:9';

export interface FrameSize {
  width: number;
  height: number;
}

export const FRAME_SIZES: Record<AspectRatioId, FrameSize> = {
  '16:9': { width: 1920, height: 1080 },
  '9:16': { width: 1080, height: 1920 },
  '1:1': { width: 1080, height: 1080 },
  '4:3': { width: 1440, height: 1080 },
  '21:9': { width: 2520, height: 1080 },
};

export type BoxAlign = 'bottom' | 'top' | 'middle';

/** 字幕框 / 文字显示参数（全部由用户给定，随工程与导出包保存） */
export interface BoxStyle {
  /** 字幕框左右边距占画幅宽度的比例（0..0.45） */
  marginXRatio: number;
  /** 底部对齐时，框底边距占画幅高度的比例 */
  bottomRatio: number;
  /** 顶部对齐时，框顶边距占画幅高度的比例 */
  topRatio: number;
  align: BoxAlign;
  /** 框内左右内边距（逻辑像素） */
  paddingX: number;
  /** 框内上下内边距（逻辑像素） */
  paddingY: number;
  /** 框背景颜色（hex） */
  background: string;
  /** 框背景不透明度 0..1 */
  bgOpacity: number;
  /** 框圆角（逻辑像素） */
  radius: number;
  /** 文字颜色 */
  color: string;
  /** 是否启用文字阴影（提升可读性） */
  shadow: boolean;
}

export interface DisplaySettings {
  aspect: AspectRatioId;
  /** 对应 FONT_OPTIONS 的 id */
  fontFamilyId: string;
  /** 字号（逻辑像素，坐标系见 FRAME_SIZES） */
  fontSize: number;
  /** 最大显示行数；超过即报超限并阻止发布 */
  maxLines: number;
  /** 行高相对字号的倍数 */
  lineHeightRatio: number;
  box: BoxStyle;
}

/** 字幕来源关系：拆分出的子句保留 parent/root；合并记录两个原文句 */
export type CueSource =
  | { kind: 'original' }
  | {
      kind: 'split';
      parentId: string;
      rootId: string;
      /** 拆分时刻（严格内部整数毫秒） */
      splitTimeMs: Ms;
      /** 拆分所在的字素边界索引（左段字素个数） */
      graphemeIndex: number;
    }
  | { kind: 'merge'; childIds: string[] };

/**
 * 逐词计时（卡拉OK）。
 * 一条字幕的原文按完整字素边界被切成有序词片序列：词（word）可高亮，
 * 空白段（space，含空格/制表/换行）永不高亮；所有词片拼接恰好等于原文一次。
 * 时间一律为绝对整数毫秒，与父字幕 startMs/endMs 同一坐标系。
 */
export type WordSegmentKind = 'word' | 'space';

/** 词内部静默停顿（由带静默的相邻词合并保留）；命中停顿区间时该词不高亮。 */
export interface WordPauseMark {
  startMs: Ms;
  endMs: Ms;
}

export interface WordSegment {
  id: string;
  kind: WordSegmentKind;
  /** 该片对应的原文子串（非空；与字素区间切片一致） */
  text: string;
  /** 在父字幕字素数组中的起始字素索引（含） */
  graphemeStart: number;
  /** 在父字幕字素数组中的结束字素索引（不含） */
  graphemeEnd: number;
  /** 入点（含），整数毫秒；timed=false 时占位为父句入点、不参与高亮与发布 */
  startMs: Ms;
  /** 出点（不含）；空白段允许 startMs===endMs（零长度显式空白），词必须严格正时长 */
  endMs: Ms;
  /** false = 文本变更/父句缩短后等待重新计时的词片，未解决前阻止发布 */
  timed: boolean;
  /** 词内部静默停顿（合并相邻词且中间有静默时保留，绝不伪造成连续高亮） */
  pauses?: WordPauseMark[];
}

export interface WordTimingIssue {
  code:
    | 'untimed'
    | 'not-integer'
    | 'out-of-parent'
    | 'word-zero-duration'
    | 'overlap'
    | 'coverage'
    | 'pending';
  message: string;
  segmentId?: string;
}

/** 一句字幕的逐词计时文档；segments 按字素顺序排列并恰好覆盖原文一次。 */
export interface WordTiming {
  cueId: string;
  segments: WordSegment[];
  /** resolved = 全部词片已计时且校验通过；pending = 存在待重新分词/计时区域 */
  status: 'resolved' | 'pending';
  /** 待处理区域（字素区间，供 UI 高亮提示） */
  pendingRange?: { graphemeStart: number; graphemeEnd: number };
}

export interface Cue {
  id: string;
  /** 入点（含），整数毫秒，>= 0 */
  startMs: Ms;
  /** 出点（不含），整数毫秒，> startMs */
  endMs: Ms;
  /** 原文；合并句以 '\n' 连接两段原文，绝不丢弃字符 */
  text: string;
  source: CueSource;
  /** 逐词计时（卡拉OK）；未初始化分词时为 undefined */
  wordTiming?: WordTiming;
}

export type MediaKind = 'generated-pattern' | 'imported' | 'sample';

export interface MediaInfo {
  name: string;
  /** 媒体实际时长（毫秒，来自 loadedmetadata）；未知为 0 */
  durationMs: Ms;
  kind: MediaKind;
  /** IndexedDB media store 中的 blob key */
  blobKey?: string;
  mime?: string;
  width?: number;
  height?: number;
}

/** 一个已恢复/编辑中的工程文档；revision 每完成一次原子提交 +1 */
export interface ProjectDoc {
  id: string;
  name: string;
  media: MediaInfo | null;
  settings: DisplaySettings;
  /** 单条字幕轨；始终按 startMs 升序，区间互不重叠，相邻端点允许 */
  cues: Cue[];
  revision: number;
  updatedAt: number;
}

/** 断行后的一行（文本为字素拼接结果，宽度为实际测量值） */
export interface LayoutLine {
  text: string;
  width: number;
}

/** 排版后实际落位的单个字素（全局字素索引，供逐词卡拉OK着色） */
export interface PlacedGlyph {
  /** 在整句字素数组中的全局索引 */
  graphemeIndex: number;
  grapheme: string;
  /** 该行内的实测宽度 */
  width: number;
  isSpace: boolean;
}

/** 带逐字素落位信息的行（行首丢弃/行尾裁掉的空白不在 glyphs 内） */
export interface DetailedLine extends LayoutLine {
  glyphs: PlacedGlyph[];
}

export interface CueLayout {
  cueId: string;
  /** 字素数组（Intl.Segmenter grapheme） */
  graphemes: string[];
  lines: LayoutLine[];
  /** 排版可用文本宽度（逻辑像素） */
  contentWidth: number;
  /** 最宽行宽度 */
  maxLineWidth: number;
  lineHeight: number;
  lineCount: number;
  /** lineCount > maxLines */
  overflow: boolean;
  /** 测量时字体是否已就绪（false 表示用回退字体的临时测量） */
  fontReady: boolean;
  /** 实际用于测量的 canvas font 字符串 */
  fontString: string;
  /** 逐字素落位（与 lines 同源；卡拉OK高亮按全局字素索引取色） */
  detailedLines: DetailedLine[];
}

export const DEFAULT_SETTINGS: DisplaySettings = {
  aspect: '16:9',
  fontFamilyId: 'noto-sans-sc',
  fontSize: 46,
  maxLines: 2,
  lineHeightRatio: 1.4,
  box: {
    marginXRatio: 0.06,
    bottomRatio: 0.06,
    topRatio: 0.08,
    align: 'bottom',
    paddingX: 28,
    paddingY: 14,
    background: '#000000',
    bgOpacity: 0.55,
    radius: 16,
    color: '#ffffff',
    shadow: true,
  },
};

export interface FontOption {
  id: string;
  label: string;
  /** CSS/canvas font-family 栈 */
  stack: string;
  /** 首选家族名（用于 document.fonts.load 触发加载） */
  primaryFamily: string;
  /** 是否由本工程内置字体提供（@fontsource） */
  bundled: boolean;
}

export const FONT_OPTIONS: FontOption[] = [
  {
    id: 'noto-sans-sc',
    label: '思源黑体 Noto Sans SC（内置）',
    primaryFamily: '"Noto Sans SC"',
    stack:
      '"Noto Sans SC", "Noto Sans CJK SC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
    bundled: true,
  },
  {
    id: 'system-sans',
    label: '系统黑体（无衬线）',
    primaryFamily: 'system-ui',
    stack: 'system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif',
    bundled: false,
  },
  {
    id: 'system-serif',
    label: '系统宋体（衬线）',
    primaryFamily: '"Noto Serif CJK SC"',
    stack: '"Noto Serif CJK SC", "Source Han Serif SC", "Songti SC", "SimSun", "Times New Roman", serif',
    bundled: false,
  },
  {
    id: 'mono',
    label: '等宽字体',
    primaryFamily: 'Consolas',
    stack: '"JetBrains Mono", "SFMono-Regular", Consolas, "Liberation Mono", "Noto Sans Mono CJK SC", monospace',
    bundled: false,
  },
];

export function getFontOption(id: string): FontOption {
  return FONT_OPTIONS.find((f) => f.id === id) ?? FONT_OPTIONS[0];
}

/** 生成 canvas/CSS 共用的 font  shorthand（坐标系统逻辑像素） */
export function buildFontString(settings: DisplaySettings, weight = 500): string {
  const font = getFontOption(settings.fontFamilyId);
  return `${weight} ${settings.fontSize}px ${font.stack}`;
}
