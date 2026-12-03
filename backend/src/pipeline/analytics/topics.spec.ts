import { tagTopic } from './topics';

const H = 3_600_000;
const from = 0;
const to = 24 * H;

describe('tagTopic', () => {
  it('emerging: the first headline ever is late in the window', () => {
    const c = [...Array(18).fill(0), 1, 3, 5, 8, 9, 7];
    expect(tagTopic(c, 18 * H, from, to, 1).tag).toBe('emerging');
  });
  it('accelerating: older topic, latest quarter 1.5x the one before', () => {
    const c = [...Array(12).fill(3), 3, 3, 3, 3, 3, 3, 6, 7, 8, 9, 10, 11];
    expect(tagTopic(c, 0, from, to, 1).tag).toBe('accelerating');
  });
  it('fading: peaked earlier, now under half the peak', () => {
    const c = [1, 3, 8, 12, 14, 12, 9, 7, 5, 4, 3, 3, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1];
    expect(tagTopic(c, 0, from, to, 1).tag).toBe('fading');
  });
  it('ended: nothing in the latest quarter', () => {
    const c = [4, 6, 9, 7, 5, 3, 2, ...Array(17).fill(0)];
    expect(tagTopic(c, 0, from, to, 1).tag).toBe('ended');
  });
  it('steady otherwise', () => {
    expect(tagTopic(Array(24).fill(4), 0, from, to, 1).tag).toBe('steady');
  });
  it('does not call a topic fading because the last bucket is barely started', () => {
    const c = [...Array(23).fill(5), 0];
    expect(tagTopic(c, 0, from, to, 0.1).tag).toBe('steady');
  });
});
