import { describe, expect, it } from 'vitest';
import { isZeroVector, vecToBuffer } from '../src/store/vec-utils.js';

describe('vec-utils: vec0 编码约定', () => {
  it('isZeroVector 只对全零向量成立', () => {
    expect(isZeroVector(new Float32Array([0, 0, 0]))).toBe(true);
    expect(isZeroVector(new Float32Array([0, 1e-7, 0]))).toBe(false);
    expect(isZeroVector(new Float32Array([-0, 0]))).toBe(true);
  });

  it('vecToBuffer 是共享内存的 float32 小端视图', () => {
    const vec = new Float32Array([1.5, -2, 0]);
    const buf = vecToBuffer(vec);
    expect(buf.length).toBe(vec.length * 4);
    expect(buf.buffer).toBe(vec.buffer);
    expect(buf.readFloatLE(0)).toBe(1.5);
    expect(buf.readFloatLE(4)).toBe(-2);
  });

  it('vecToBuffer 尊重子视图的 byteOffset，不带上视图外的元素', () => {
    const whole = new Float32Array([9, 1, 2]);
    const sub = whole.subarray(1);
    const buf = vecToBuffer(sub);
    expect(buf.length).toBe(8);
    expect(buf.readFloatLE(0)).toBe(1);
    expect(buf.readFloatLE(4)).toBe(2);
  });
});
