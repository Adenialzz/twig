import {describe,expect,it} from 'vitest';
import {fireEvent,render,within} from '@testing-library/react';
import {Markdown,renderMarkdown} from '../Markdown';
import {library} from '../testFixtures';
import {formatBadgeLabel,parseBibNumber,type CitationItem} from './citations';

describe('citations folding',()=>{
  it('parses bib numbers and compresses consecutive badge ranges',()=>{
    expect(parseBibNumber('https://arxiv.org/html/2610.02140v1#bib.bib9')).toBe('9');
    expect(parseBibNumber('https://arxiv.org/html/2604.13010#bib.bibx12')).toBe('12');
    expect(parseBibNumber('https://arxiv.org/html/2503.14476#S3.E1')).toBeNull();
    expect(formatBadgeLabel(['9','10'])).toBe('[9, 10]');
    expect(formatBadgeLabel(['11','12','13'])).toBe('[11\u201313]');
    expect(formatBadgeLabel(['1','2','3','5','7','8','9','9'])).toBe('[1\u20133, 5, 7\u20139]');
  });

  it('folds parenthetical and standalone bib citations and matches reference entries',()=>{
    const md = [
      '后训练带来了能力跃升（[Guo et al., 2025](https://arxiv.org/html/2610.02140v1#bib.bib9); [Hu et al., 2025](https://arxiv.org/html/2610.02140v1#bib.bib10)），在多领域取得进展 ([Hendrycks et al., 2021](https://arxiv.org/html/2610.02140v1#bib.bib11); [Li et al., 2022](https://arxiv.org/html/2610.02140v1#bib.bib12); [Rein et al., 2024](https://arxiv.org/html/2610.02140v1#bib.bib13))。',
      '',
      '[Chen et al. (2025)](https://arxiv.org/html/2610.02140v1#bib.bib16) 与 [Shenfeld et al. (2025)](https://arxiv.org/html/2610.02140v1#bib.bib1) 讨论了原因（详见 [Chen et al., 2025](https://arxiv.org/html/2610.02140v1#bib.bib16)）。另见 [官网](https://example.com)。',
      '',
      '## 参考文献',
      '',
      '* Chen et al. (2025)',
      '  H. Chen, N. Razin, K. Narasimhan, and D. Chen',
      '  Retaining by doing: the role of on-policy data in mitigating forgetting.',
      '  arXiv preprint arXiv:2510.18874.',
      '  External Links: [Link](https://arxiv.org/abs/2510.18874)',
      '  Cited by: [§1](https://arxiv.org/html/2610.02140v1#S1.p2.1).',
      '* Guo et al. (2025)',
      '  D. Guo et al.',
      '  DeepSeek-R1 technical report.',
    ].join('\n');

    const {html} = renderMarkdown(md,'source/external/sample/translation.zh.md',library,{},'http://localhost');
    const doc = new DOMParser().parseFromString(html,'text/html');
    const badges = [...doc.querySelectorAll<HTMLButtonElement>('button.citation-badge')];
    expect(badges.map(b=>b.textContent)).toEqual(['[9, 10]','[11\u201313]','[16]','[1]','[16]']);

    const firstParagraph = doc.querySelector('p')!;
    expect(firstParagraph.textContent).toBe('后训练带来了能力跃升[9, 10]，在多领域取得进展[11\u201313]。');

    const secondParagraph = doc.querySelectorAll('p')[1]!;
    expect(secondParagraph.textContent).toBe('[16] 与 [1] 讨论了原因（详见 [16]）。另见 官网。');

    const firstItems = JSON.parse(badges[0].dataset.citations!) as CitationItem[];
    expect(firstItems[0].entry).toContain('DeepSeek-R1 technical report.');

    const chenItems = JSON.parse(badges[2].dataset.citations!) as CitationItem[];
    expect(chenItems[0].entry).toContain('Retaining by doing');
    expect(chenItems[0].entry).not.toContain('Cited by:');
    expect(chenItems[0].entry).not.toContain('External Links:');

    // 普通链接保持原样，不被折叠
    expect(doc.querySelector('a[href="https://example.com"]')?.textContent).toBe('官网');
  });

  it('matches numeric reference lists and opens/closes popover on click',()=>{
    const md = [
      'Previous work ([1](https://arxiv.org/html/2503.14476#bib.bib1), [2](https://arxiv.org/html/2503.14476#bib.bib2)) studied scaling.',
      '',
      '## References',
      '',
      '* [1]',
      '',
      '  OpenAI. Learning to reason with llms, 2024.',
      '* [2]',
      '',
      '  Daya Guo et al. Deepseek-r1, 2025.',
    ].join('\n');

    const view = render(<Markdown text={md} path="source/external/dapo/source.md" library={library}/>);
    const badge = view.container.querySelector<HTMLButtonElement>('button.citation-badge')!;
    expect(badge.textContent).toBe('[1, 2]');
    expect(badge.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(badge);
    expect(badge.getAttribute('aria-expanded')).toBe('true');
    const popover = view.getByRole('region',{name:'参考文献'});
    expect(popover.hidden).toBe(false);
    expect(within(popover).getByText(/Learning to reason with llms/)).toBeTruthy();
    expect(within(popover).getByText(/Deepseek-r1/)).toBeTruthy();

    fireEvent.keyDown(document,{key:'Escape'});
    expect(badge.getAttribute('aria-expanded')).toBe('false');
    expect(popover.hidden).toBe(true);
  });
});
