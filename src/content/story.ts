export type GuideSurface = 'monologue' | 'letter' | 'tutorial';

export interface StoryFragment {
  text: string;
  emphasis?: 'medium' | 'strong';
}

export interface StoryLine {
  align?: 'start' | 'center' | 'end';
  fragments: readonly StoryFragment[];
}

export interface StoryImage {
  src: string;
  width: number;
  height: number;
}

export interface StoryPage {
  id: string;
  eyebrow: string;
  title: string;
  body: string;
  surface: GuideSurface;
  lines?: readonly StoryLine[];
  image?: StoryImage;
}

// 正式序章顺序来自旧构建 Scene 2 的 LabelChange.Begins：
// 两页 UILabel 黑幕文字，其后依次为 letter1、letter2、letter3。
// 图集里的完整旧稿 letter 与城市遗书 letter4 没有进入这条播放序列。
export const STORY_PAGES: readonly StoryPage[] = [
  {
    id: 'prologue-monologue',
    eyebrow: '序章 · 梦中的名字',
    title: '我，是一名虚空中的旅人。',
    body: '我，是一名虚空中的旅人。\n\n早已遗忘了自己的姓名，\n\n不知道自己从哪里出发，也不知道将要去向何处。\n\n但常在梦中听见有人呼唤：\n\n莫尔曼……莫尔曼……\n\n或许，这是我的名字？',
    surface: 'monologue',
    lines: [
      { fragments: [{ text: '我，是一名虚空中的旅人。' }] },
      { fragments: [{ text: '早已遗忘了自己的姓名，' }] },
      { fragments: [{ text: '不知道自己从哪里出发，也不知道将要去向何处。' }] },
      { fragments: [{ text: '但常在梦中听见有人呼唤：' }] },
      { fragments: [{ text: '莫尔曼……莫尔曼……', emphasis: 'strong' }] },
      { fragments: [{ text: '或许，这是我的名字？' }] },
    ],
  },
  {
    id: 'prologue-discovery',
    eyebrow: '序章 · 遗落的残页',
    title: '我发现了此地遗落的残页。',
    body: '茫茫虚空，我来到一颗星球的入口，\n\n发现了此地遗落的残页……',
    surface: 'monologue',
    lines: [
      { align: 'center', fragments: [{ text: '茫茫虚空，我来到一颗星球的入口，' }] },
      { align: 'center', fragments: [{ text: '发现了此地遗落的残页……', emphasis: 'medium' }] },
    ],
  },
  {
    id: 'prologue-letter-01',
    eyebrow: '遗落的残页 · 一',
    title: '此地是色彩破碎之地',
    body: '此地是色彩破碎之地，\n\n沉睡的王国在等待彩虹之泉的复原，\n\n破碎重圆，则山河重现。',
    surface: 'letter',
    image: {
      src: '/assets/narrative/prologue-letter-01.webp',
      width: 995,
      height: 644,
    },
  },
  {
    id: 'prologue-letter-02',
    eyebrow: '遗落的残页 · 二',
    title: '彩虹泉的后人',
    body: '彩虹泉的后人，\n\n请铭记能量修复的秘密，\n\n这是唤醒星球的指引。',
    surface: 'letter',
    image: {
      src: '/assets/narrative/prologue-letter-02.webp',
      width: 997,
      height: 646,
    },
  },
  {
    id: 'prologue-letter-03',
    eyebrow: '遗落的残页 · 三',
    title: '破碎的真相',
    body: '当逃逸的霍乱被未亡人弥补，\n\n破碎的真相就藏在河流终结之处。\n\n能量的恢复需要生命的献祭，\n\n这里是前人最后的叮咛……',
    surface: 'letter',
    image: {
      src: '/assets/narrative/prologue-letter-03.webp',
      width: 1100,
      height: 712,
    },
  },
] as const;

export const TUTORIAL_PAGES: readonly StoryPage[] = [
  {
    id: 'tutorial-flow',
    eyebrow: '引流法则 · 01',
    title: '让泉眼与洞口重新相连',
    body: '走到彩色泉眼上开始引流，再沿连续道路行走。任意泉眼都可以灌入任意洞口，同一个洞口也可以接收多股水流。',
    surface: 'tutorial',
  },
  {
    id: 'tutorial-activation',
    eyebrow: '引流法则 · 02',
    title: '连接不等于唤醒',
    body: '水流颜色暂时不足时也能灌入，洞口会保留并累积每股水流的力量。例如先向绿色洞口灌入蓝色，它仍会沉睡；再灌入黄色，黄与蓝同时满足后才会唤醒。',
    surface: 'tutorial',
  },
  {
    id: 'tutorial-path',
    eyebrow: '引流法则 · 03',
    title: '地有缺，则路不前',
    body: '只能沿灰色道路横向或纵向移动。点击同行或同列的远端格会自动走过中间格；中间断路时整次移动都会被拒绝。',
    surface: 'tutorial',
  },
  {
    id: 'tutorial-mixing',
    eyebrow: '引流法则 · 04',
    title: '三原色是万彩之源',
    body: '火岩之红 R、沙石之黄 Y、云山之蓝 B。红黄成橙 O，蓝红成紫 P，黄蓝成绿 G；河道和洞口都不能同时汇入三种原色。',
    surface: 'tutorial',
  },
  {
    id: 'tutorial-confluence',
    eyebrow: '引流法则 · 05',
    title: '河道交汇，洞口累积',
    body: '河道上的混色会从交汇点沿双方下游传播；多股水流灌入同一洞口时，洞口则累积它们最终抵达的颜色。混合色仍保留其中的原色力量。',
    surface: 'tutorial',
  },
] as const;
