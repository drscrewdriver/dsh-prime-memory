import { describe, expect, it } from 'vitest';
import { scoreSkeleton } from '../src/prompts/examples.js';

describe('scoreSkeleton language-aware structure', () => {
  it('keeps the legacy Chinese keyword score unchanged by default', () => {
    const content = '结论：X。依据：实测Y。适用范围：仅Z场景。';
    expect(scoreSkeleton('work_fact', content)).toEqual(scoreSkeleton('work_fact', content, 'zh'));
    expect(scoreSkeleton('work_fact', content).齐备).toBe(true);
  });

  it('uses non-empty ## sections for non-zh records', () => {
    expect(scoreSkeleton('work_fact', '## Finding\nSomething true.\n\n## Evidence\nMeasured today.', 'en').齐备).toBe(true);
    expect(scoreSkeleton('work_fact', '## Finding\nSomething true.', 'en').齐备).toBe(false);
    expect(scoreSkeleton('work_fact', '## Finding\n\n## Evidence\nMeasured.', 'en').齐备).toBe(false);
    expect(scoreSkeleton('work_fact', '## Finding\n- \n## Evidence\nMeasured.', 'en').齐备).toBe(false);
    expect(scoreSkeleton('work_fact', 'No headings at all.', 'en').齐备).toBe(false);
  });
});
