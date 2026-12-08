import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { STORY_PAGES, TUTORIAL_PAGES } from './story';

const ORIGINAL_LETTERS = [
  {
    id: 'prologue-letter-01',
    src: '/assets/narrative/prologue-letter-01.png',
    width: 995,
    height: 644,
    sha256: 'ca0ff34553711237773c7343c1522b2e64eb1f99082f2a3f103be5198307804b',
  },
  {
    id: 'prologue-letter-02',
    src: '/assets/narrative/prologue-letter-02.png',
    width: 997,
    height: 646,
    sha256: '75c31ef9816083bc4acc6cd5f075bf0f5bb681355b66f8cea92cbc818bdd86f1',
  },
  {
    id: 'prologue-letter-03',
    src: '/assets/narrative/prologue-letter-03.png',
    width: 1100,
    height: 712,
    sha256: '9fa29d1a1894dc57032a7e2b087a0278956c794fa9050a6b48ede75180cbebc7',
  },
] as const;

function publicFile(url: string): string {
  return resolve(process.cwd(), 'public', url.replace(/^\//, ''));
}

function pngDimensions(buffer: Buffer): readonly [number, number] {
  expect(buffer.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  return [buffer.readUInt32BE(16), buffer.readUInt32BE(20)];
}

describe('original prologue', () => {
  it('uses the five-page sequence recovered from the Unity controller', () => {
    expect(STORY_PAGES.map((page) => page.id)).toEqual([
      'prologue-monologue',
      'prologue-discovery',
      'prologue-letter-01',
      'prologue-letter-02',
      'prologue-letter-03',
    ]);
    expect(STORY_PAGES.map((page) => page.surface)).toEqual([
      'monologue',
      'monologue',
      'letter',
      'letter',
      'letter',
    ]);
  });

  it('preserves the two editable black-screen texts verbatim', () => {
    expect(STORY_PAGES[0].body).toBe(
      '我，是一名虚空中的旅人。\n\n早已遗忘了自己的姓名，\n\n不知道自己从哪里出发，也不知道将要去向何处。\n\n但常在梦中听见有人呼唤：\n\n莫尔曼……莫尔曼……\n\n或许，这是我的名字？',
    );
    expect(STORY_PAGES[1].body).toBe(
      '茫茫虚空，我来到一颗星球的入口，\n\n发现了此地遗落的残页……',
    );
  });

  it('uses compact WebP letters and preserves the original PNG artwork', () => {
    const imagePages = STORY_PAGES.filter((page) => page.image);
    expect(imagePages).toHaveLength(ORIGINAL_LETTERS.length);
    for (const expected of ORIGINAL_LETTERS) {
      const page = imagePages.find((candidate) => candidate.id === expected.id);
      const webPath = expected.src.replace(/\.png$/, '.webp');
      expect(page?.image).toEqual({
        src: webPath,
        width: expected.width,
        height: expected.height,
      });
      const bytes = readFileSync(resolve('authoring/images', expected.src.slice('/assets/'.length)));
      expect(pngDimensions(bytes)).toEqual([expected.width, expected.height]);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(expected.sha256);
      const web = readFileSync(publicFile(webPath));
      expect(web.toString('ascii', 8, 16)).toBe('WEBPVP8 ');
      expect([web.readUInt16LE(26) & 0x3fff, web.readUInt16LE(28) & 0x3fff]).toEqual([
        expected.width, expected.height,
      ]);
      expect(web.length).toBeLessThan(bytes.length);
    }
    expect(STORY_PAGES.some((page) => /(?:^|\/)letter(?:4)?\.png$/.test(page.image?.src ?? ''))).toBe(false);
  });

  it('keeps the unusual original wording on the final letter', () => {
    expect(STORY_PAGES[4].body).toContain('当逃逸的霍乱被未亡人弥补');
  });
});

describe('remake tutorial wording', () => {
  it('keeps the clarified any-source and cumulative-sink rules after the prologue', () => {
    expect(TUTORIAL_PAGES[0].body).toContain('任意泉眼都可以灌入任意洞口');
    expect(TUTORIAL_PAGES[1].body).toContain('再灌入黄色，黄与蓝同时满足后才会唤醒');
  });
});
